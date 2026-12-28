import fs from "fs-extra";
import os from "node:os";
import path from "node:path";
import { getProjectDir, getPublishDir, APP_ROOT, DATA_DIR, STATIC_CORE_ASSETS_DIR } from "../config.js";
import { isWithinDirectory } from "../utils/pathSecurity.js";
import { withoutServerPaths } from "@widgetizer/render-engine";
import { createKeyedSerializer } from "../utils/serializeByKey.js";
import { getProjectFolderName } from "../utils/projectHelpers.js";
import { handleProjectResolutionError } from "../utils/projectErrors.js";
import { streamZipToResponse } from "../utils/zipResponse.js";
import { buildRenderDeps } from "../services/renderingService.js";
import { generateSite } from "../services/generateSite.js";
import { createCollectionReader } from "../services/collectionService.js";
import * as projectRepo from "../db/repositories/projectRepository.js";
import { validateHtml, generateIssuesReport } from "../utils/htmlProcessor.js";
import { buildAssetVersionToken } from "@widgetizer/core/assetUrl";
import { siteUrlPathname } from "@widgetizer/core/internalHref";

function structuredDataIssueMessage(warning) {
  if (warning.code === "emptyArticleFields") {
    return `Article structured data is missing ${warning.fields.join(", ")}: the fields the collection maps are empty on this item.`;
  }
  if (warning.code === "ambiguousListingPage") {
    return "Several pages list this collection and none is set as its main page (listing anchor), so this item's breadcrumb trail is Home → item. Turn on \"Main page\" on one of those listing widgets.";
  }
  return "No page lists this collection, so this item's breadcrumb trail is Home → item. Add a listing widget for the collection to a page.";
}
import * as exportRepo from "../db/repositories/exportRepository.js";

const PACKAGE_JSON_PATH = path.join(APP_ROOT, "package.json");
let cachedAppVersion = null;


async function getAppVersion() {
  if (cachedAppVersion) {
    return cachedAppVersion;
  }

  try {
    const packageJson = await fs.readJson(PACKAGE_JSON_PATH);
    cachedAppVersion = packageJson?.version || "unknown";
  } catch (error) {
    console.warn("Could not read package.json version:", error.message);
    cachedAppVersion = "unknown";
  }

  return cachedAppVersion;
}

// Resolve a stored outputDir to an absolute path within the publish directory.
function resolveOutputDir(outputDir) {
  if (!outputDir) return null;
  return path.join(getPublishDir(), path.basename(outputDir));
}

// Recursively sum the byte size of every file under a directory. Cheap for the
// small static sites this targets; used to surface an export's total size.
async function getDirectorySize(dirPath) {
  let total = 0;
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += await getDirectorySize(full);
    } else if (entry.isFile()) {
      total += (await fs.stat(full)).size;
    }
  }
  return total;
}

// Export operations (export, delete, cleanup) allocate version numbers and
// touch the shared per-project output dirs across long await spans, so
// overlapping operations on one project interfere (duplicate versions, shared
// dirs, deleting an in-flight export's output). Serialize them per project.
const serializeExportOps = createKeyedSerializer();

/**
 * An export refused by a check that runs before anything is written. It is the
 * user's to fix, not a failed export, so it records no history row: a row would
 * take a version number and the next real export would skip it.
 */
function exportRefusal(message, errorTitle) {
  const err = new Error(message);
  err.statusCode = 400;
  err.errorTitle = errorTitle;
  err.refusedBeforeWrite = true;
  return err;
}

/**
 * Where a tracked media path's file is, when it lies inside the project's
 * `uploads/<folder>`; null otherwise. The media library can arrive from a backup
 * made elsewhere, and a path such as `/uploads/images/../../../etc/passwd` would
 * otherwise copy a file from outside the project into the published site.
 */
function uploadSourcePath(projectDir, mediaPath, folder) {
  if (typeof mediaPath !== "string") return null;
  const resolved = path.resolve(projectDir, mediaPath.replace(/^\//, ""));
  return isWithinDirectory(resolved, path.resolve(projectDir, "uploads", folder)) ? resolved : null;
}

// An export is built in `<folder>-v<N>.partial` and renamed to `<folder>-v<N>`
// once it is complete, so a folder under the final name is always a whole
// export. The suffix also keeps a half-built one out of the viewer and the
// download, which accept `<folder>-v<digits>` and the bare folder name only.
const PARTIAL_SUFFIX = ".partial";

async function removeLogged(dir) {
  try {
    await fs.remove(dir);
    return true;
  } catch (error) {
    console.warn(`Failed to remove export directory: ${dir}. Error: ${error.message}`);
    return false;
  }
}

/**
 * Remove a project's unfinished export folders: what a crash mid-export left,
 * or a failed export whose own removal failed. No history row points at them,
 * so retention never would. Must run under the per-project export lock, where
 * no export of this project is in flight and every such folder is a leftover.
 * @param {string} projectFolderName
 * @returns {Promise<{removed: string[], failed: string[]}>} The folders removed, and those that could not be
 */
async function removePartialExports(projectFolderName) {
  const publishDir = getPublishDir();
  let names;
  try {
    names = await fs.readdir(publishDir);
  } catch (error) {
    if (error.code === "ENOENT") return { removed: [], failed: [] };
    throw error;
  }
  const prefix = `${projectFolderName}-v`;
  const removed = [];
  const failed = [];
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith(PARTIAL_SUFFIX)) continue;
    // Digits only between the two: "site-v2-v1.partial" belongs to the project "site-v2".
    if (!/^\d+$/.test(name.slice(prefix.length, -PARTIAL_SUFFIX.length))) continue;
    const dir = path.join(publishDir, name);
    ((await removeLogged(dir)) ? removed : failed).push(dir);
  }
  return { removed, failed };
}

/**
 * Run fn under the per-project export lock, serialized with every export
 * operation (export, delete, cleanup). For callers outside this module whose
 * work must not interleave with exports — project deletion holds it across
 * export cleanup AND the project-row removal, so an export can't slip into the
 * gap and complete against a half-deleted project. NOT reentrant: calling it
 * (or any serialized export operation) again for the same project from inside
 * fn deadlocks — use the withinLock escape hatch on cleanupProjectExports.
 * @param {string} projectId
 * @param {() => Promise<any>} fn
 */
export function withExportOpLock(projectId, fn) {
  return serializeExportOps(projectId, fn);
}

// Helper function to record an export and trim old versions
async function recordExport(projectId, version, outputDir, status = "success") {
  const exportRecord = exportRepo.recordExport(projectId, version, outputDir, status);

  // Get the max exports setting from app settings
  let maxExports = 10; // default
  try {
    const { getSetting } = await import("./appSettingsController.js");
    const maxVersionsSetting = await getSetting("export.maxVersionsToKeep");
    maxExports = parseInt(maxVersionsSetting || "10", 10) || 10;
  } catch (error) {
    console.warn("Could not load app settings for export limit, using default of 10. Error:", error.message);
  }

  // Trim old exports beyond the limit. The export's own row is written by now,
  // so a failure here must not turn a finished export into a failed one.
  let trimmed = [];
  try {
    trimmed = exportRepo.trimExports(projectId, maxExports);
  } catch (error) {
    console.warn(`Could not trim old exports for project ${projectId}: ${error.message}`);
  }
  for (const old of trimmed) {
    const dir = resolveOutputDir(old.outputDir);
    if (dir && (await fs.pathExists(dir))) {
      try {
        await fs.remove(dir);
        console.log(`Cleaned up old export: ${dir}`);
      } catch (error) {
        console.warn(`Failed to delete old export directory: ${dir}. Error: ${error.message}`);
      }
    }
  }

  return exportRecord;
}

/**
 * Cleans up all export directories and history for a deleted project.
 * @param {string} projectId - The project UUID
 * @returns {Promise<{deletedDirs: number, deletedHistory: boolean}>} Cleanup results
 * @throws {Error} If cleanup fails
 */
export async function cleanupProjectExports(projectId, { withinLock = false } = {}) {
  try {
    const folderName = await getProjectFolderName(projectId);
    console.log(`Cleaning up exports for deleted project: ${projectId}`);

    // Serialized with the other export operations so an in-flight export can't
    // add a row+dir mid-cleanup. Pass withinLock: true ONLY from inside a
    // withExportOpLock section for the same project — the lock is not
    // reentrant, so taking it twice deadlocks.
    if (withinLock) {
      return await cleanupProjectExportsLocked(projectId, folderName);
    }
    return await serializeExportOps(projectId, () => cleanupProjectExportsLocked(projectId, folderName));
  } catch (error) {
    console.error(`Error cleaning up exports for project ${projectId}:`, error);
    throw error;
  }
}

// The cleanup body; must run under the per-project export lock. Directories
// first, rows second: if the process dies mid-removal, the surviving rows
// still point at the leftover dirs, so a retried cleanup can finish the job —
// deleting the rows first would leave untracked dirs nothing can find again.
// Under the lock the record list cannot diverge from what an in-flight export
// writes, so reading it before the removals is safe.
//
// Removal-failure policy: cleanup still deletes ALL rows and the caller's
// project deletion proceeds. Keeping rows for a retry would be futile — the
// only caller is project deletion, whose project-row cascade wipes the rows
// regardless — and aborting the deletion would make a project undeletable
// over one stuck directory. The cost is an orphaned directory, so orphans are
// warned loudly with their paths and reported in the return value.
async function cleanupProjectExportsLocked(projectId, folderName) {
  // Before the early return: a project whose only export crashed has an
  // unfinished folder and no history.
  const partials = await removePartialExports(folderName);

  const records = exportRepo.getExports(projectId);

  if (records.length === 0) {
    console.log(`No export history found for project ${projectId}`);
    return { deletedDirs: partials.removed.length, deletedHistory: false, orphanedDirs: partials.failed };
  }

  const deletedDirs = [...partials.removed];
  const orphanedDirs = [...partials.failed];
  for (const record of records) {
    const dir = resolveOutputDir(record.outputDir);
    if (dir && (await fs.pathExists(dir))) {
      try {
        await fs.remove(dir);
        deletedDirs.push(dir);
        console.log(`Deleted export directory: ${dir}`);
      } catch (error) {
        orphanedDirs.push(dir);
        console.warn(`Failed to delete export directory: ${dir}`, error);
      }
    }
  }

  exportRepo.deleteAllExports(projectId);

  if (orphanedDirs.length > 0) {
    console.warn(
      `[cleanupProjectExports] ${orphanedDirs.length} export director${orphanedDirs.length === 1 ? "y" : "ies"} could not be removed and ${orphanedDirs.length === 1 ? "is" : "are"} now untracked — remove manually: ${orphanedDirs.join(", ")}`,
    );
  }
  console.log(
    `Cleaned up ${deletedDirs.length} export directories and removed export history for project ${projectId}`,
  );
  return { deletedDirs: deletedDirs.length, deletedHistory: true, orphanedDirs };
}

/** The export's own words for each reason a site can't be generated. */
/**
 * At most two named, then a count: a long list in a message goes unread. The
 * whole list goes to the server log.
 * @param {string[]} items
 * @param {string} separator
 */
function firstTwo(items, separator) {
  if (items.length <= 2) return items.join(separator);
  console.warn("Export failed on %d:\n%s", items.length, items.join("\n"));
  return `${items.slice(0, 2).join(separator)}${separator}and ${items.length - 2} more`;
}

function refusalFor(code, details) {
  switch (code) {
    case "NO_HOMEPAGE":
      return exportRefusal(
        'Your project must have a page with the slug "index" to serve as the homepage. Please create or rename a page to have the slug "index" before exporting.',
        "Export failed: No homepage found",
      );
    case "TWO_HOMEPAGES": {
      const { folder } = details;
      return exportRefusal(
        `The ${folder ? `"${folder}" ` : ""}pages include both "index" and "home". Both are published as the homepage (${folder ? `${folder}/` : ""}index.html), so one would replace the other. Rename one of them and export again.`,
        "Export failed: two homepages",
      );
    }
    case "INVALID_COLLECTION_ITEMS": {
      const err = exportRefusal(
        `Export blocked: ${details.items.length} collection item(s) have validation errors. Fix them before exporting.`,
        "Export failed: invalid collection items",
      );
      err.validationErrors = details.items;
      return err;
    }
    case "MISSING_COLLECTION_TEMPLATE":
      return exportRefusal(
        `Export blocked: collection(s) ${details.types.join(", ")} have hasItemPages: true with renderable items but no template.liquid. Add the template before exporting.`,
        "Export failed: missing collection template",
      );
    case "HOMEPAGE_PAGES_CLASH": {
      const { folder, pageDir, collection } = details;
      const homepage = folder ? `Your "${folder}" homepage` : "Your homepage";
      return exportRefusal(
        `${homepage} is split into pages, published at ${pageDir}2.html, ${pageDir}3.html and so on. The "${collection.displayNamePlural || collection.type}" collection publishes its items in the same ${pageDir} folder. Turn off "Split into pages" on that homepage.`,
        "Export failed: homepage pages clash with a collection",
      );
    }
    case "COLLECTION_LANGUAGE_CLASH": {
      const { code: language, collection } = details;
      return exportRefusal(
        `The "${collection.displayNamePlural || collection.type}" collection publishes its items in the ${language}/ folder, where your "${language}" pages are published, so they could overwrite each other. Your theme sets that folder name, so exporting this site needs a theme version that publishes the collection elsewhere.`,
        "Export failed: a collection clashes with a language",
      );
    }
    case "INVALID_FORMS":
      details.error.refusedBeforeWrite = true;
      return details.error;
    case "UNREADABLE_CONTENT": {
      const { files } = details;
      return exportRefusal(
        `${files.length === 1 ? "This file" : "These files"} can't be read, so the site would be published without ${files.length === 1 ? "it" : "them"}: ${firstTwo(files, ", ")}. Restore ${files.length === 1 ? "it" : "them"} from a backup or delete ${files.length === 1 ? "it" : "them"} from the project, then export again.`,
        "Export failed: unreadable content",
      );
    }
    case "MISSING_LAYOUT":
      return exportRefusal(
        "The theme's layout.liquid is missing from this project, so no page can be built. Update or reinstall the theme, then export again.",
        "Export failed: the theme's layout is missing",
      );
    case "RENDER_FAILED": {
      const describe = ({ path: pagePath, name, errors }) => {
        const parts = errors.map((problem) => {
          if (problem.kind === "layout") return `the theme's layout failed (${problem.message})`;
          if (problem.kind === "item") return `the "${problem.type}" item template failed (${problem.message})`;
          // A widget saved without a type has no name to give.
          return `${problem.type ? `the "${problem.type}" widget` : "a widget with no type"} failed (${problem.message})`;
        });
        return `${name ? `"${name}" (${pagePath})` : pagePath}: ${firstTwo(parts, "; ")}`;
      };
      const { pages } = details;
      const problems =
        pages.length === 1
          ? describe(pages[0]).replace(/: /, " could not be built: ")
          : `${pages.length} pages could not be built. ${firstTwo(pages.map(describe), ". ")}`;
      const err = exportRefusal(
        `${problems}. Fix or remove what failed, then export again.`,
        pages.length === 1 ? "Export failed: a page could not be built" : "Export failed: pages could not be built",
      );
      // Pages before this one were already written: a failed export, not a refusal.
      err.refusedBeforeWrite = false;
      return err;
    }
    case "SITE_ICON_FAILED": {
      const err = exportRefusal(
        `The site icon could not be made from the image chosen in Site settings (${details.message}). Choose another image, then export again.`,
        "Export failed: the site icon could not be made",
      );
      err.refusedBeforeWrite = false;
      return err;
    }
    default:
      return exportRefusal(`Export blocked (${code}).`, "Export failed");
  }
}

/**
 * Exports a project to a directory of static HTML files with assets, sitemap, and robots.txt.
 * This is the core export logic used by the export endpoint.
 * Callers MUST hold the per-project export lock (withExportOpLock): this
 * function allocates the version at the start and records it only at the end,
 * so an unserialized caller reintroduces the duplicate-version/shared-dir race.
 * @param {string} projectId - Project UUID
 * @param {object} [options] - Export options
 * @param {boolean} [options.exportMarkdown=false] - Also export pages as markdown
 * @returns {Promise<{outputDir: string, version: number, exportDirName: string, exportRecord: object}>}
 */
export async function exportProjectToDir(projectId, options = {}, collectionDeps = null) {
  const { exportMarkdown = false } = options;

  if (!projectId) {
    throw new Error("Project ID is required");
  }

  // Look up the project by UUID to get folderName (slug) for filesystem paths
  const projectData = projectRepo.getProjectById(projectId);

  if (!projectData) {
    throw new Error(`Project with ID "${projectId}" not found`);
  }

  const projectFolderName = projectData.folderName;
  const projectDir = getProjectDir(projectFolderName);

  const version = exportRepo.getNextVersion(projectId);
  const appVersion = await getAppVersion();
  // One token for the whole export, stamped on every CSS/JS URL as ?v=…. The
  // export number restarts at 1 on a different machine (the counter lives in the
  // local DB), so the token carries a build timestamp to stay collision-free for
  // users who move a project between computers. The same instant is recorded as
  // manifest.exportedAt so the page's token and the manifest agree to the second.
  const exportedAt = new Date();
  const assetVersion = buildAssetVersionToken({ exportNumber: version, appVersion, date: exportedAt });
  const outputBaseDir = getPublishDir();
  const exportDirName = `${projectFolderName}-v${version}`;
  const outputDir = path.join(outputBaseDir, exportDirName);
  const buildDir = `${outputDir}${PARTIAL_SUFFIX}`;
    const outputAssetsDir = path.join(buildDir, "assets");
    const outputImagesDir = path.join(outputAssetsDir, "images");

    // The scope-aware collection capability (storage adapter + scope) supplied by
    // the export route; absent callers get no collection enumeration.
    const collectionStorage = collectionDeps?.storage || null;
    const collectionScope = collectionDeps?.scope || null;
    const collectionsEnabled = !!(collectionStorage && collectionScope);
    // One read per collection for the whole export, so every consumer sees the same items.
    const collectionSnapshot = new Map();
    const collectionReader = collectionsEnabled
      ? createCollectionReader({
          storage: collectionStorage,
          scope: collectionScope,
          snapshot: collectionSnapshot,
          defaultLanguage: projectData.defaultLanguage,
        })
      : null;
    const renderCollectionDeps = collectionsEnabled ? { ...collectionDeps, snapshot: collectionSnapshot } : collectionDeps;
    const rawDeps = await buildRenderDeps(projectId, renderCollectionDeps);
    // One media snapshot for the entire export (rendering plus selective image
    // and file copying), including any read failure: if rendering fell back to
    // original filenames on a read error, copying must see that same failure
    // and run its copy-all fallback rather than shipping only `-large` variants.
    let exportMediaResult = null;
    const readExportMedia = async () => {
      if (!exportMediaResult) {
        try {
          exportMediaResult = { ok: true, data: await rawDeps.getMediaFiles() };
        } catch (error) {
          exportMediaResult = { ok: false, error };
        }
      }
      if (!exportMediaResult.ok) throw exportMediaResult.error;
      return exportMediaResult.data;
    };
    const deps = { ...rawDeps, getMediaFiles: readExportMedia };

    // Developer mode adds the issues report and formats each page's HTML (the
    // report quotes its lines). Formatting takes about as long as building the
    // pages and blocks the server, so a normal export goes without it.
    let devModeEnabled = false;
    try {
      const { getSetting } = await import("./appSettingsController.js");
      devModeEnabled = Boolean(await getSetting("developer.enabled"));
    } catch (error) {
      console.warn("Could not check developer mode setting:", error.message);
    }
    // Every file that could not be copied into the export. A site missing its
    // styles or an image is not a finished export, so any entry here fails it.
    const copyFailures = [];
    const failOnCopyFailures = () => {
      if (copyFailures.length === 0) return;
      throw new Error(
        `${copyFailures.length === 1 ? "A file" : `${copyFailures.length} files`} could not be copied into the export: ${firstTwo(copyFailures, "; ")}`,
      );
    };
    // HTML validation issues across all pages (only when developer mode is on).
    const validationIssues = [];
    const report = {};

    async function prepareOutputDir() {
      // Also clears a leftover at this export's own build path. One that stays
      // fails the export: its files would end up in this one.
      const { failed } = await removePartialExports(projectFolderName);
      if (failed.includes(buildDir)) {
        throw new Error(`Could not remove ${exportDirName}${PARTIAL_SUFFIX}, left by an unfinished export`);
      }
      await fs.ensureDir(outputAssetsDir);
      await fs.ensureDir(outputImagesDir);
    }

    async function collectValidationIssues(html, { page, filename }) {
      if (!devModeEnabled) return;
      const validation = await validateHtml(html, page);
      if (validation.issues.length > 0) validationIssues.push({ page, filename, issues: validation.issues });
    }

    // After the pages and items, so their issues are in the report.
    async function writeReportAndCopyAssets() {
    const { structuredData } = report;
    if (devModeEnabled) {
      const missing = structuredData.readiness.filter((entry) => !entry.ok).map((entry) => entry.item);
      if (missing.length) {
        validationIssues.push({
          page: "structured-data",
          filename: "Structured data (whole site)",
          issues: [
            {
              severity: "warning",
              message: `Search engines cannot read: ${missing.join(", ")}. Fill these in under Project details.`,
              ruleId: "structured-data/readiness",
            },
          ],
        });
      }
      const issuesByPath = new Map();
      for (const warning of structuredData.warnings) {
        if (!issuesByPath.has(warning.path)) issuesByPath.set(warning.path, []);
        issuesByPath.get(warning.path).push({
          severity: "warning",
          message: structuredDataIssueMessage(warning),
          ruleId: `structured-data/${warning.code}`,
        });
      }
      for (const [itemPath, issues] of issuesByPath) {
        validationIssues.push({ page: itemPath, filename: itemPath, issues });
      }
    }

    // Generate validation issues report if any (only when developer mode is enabled)
    if (devModeEnabled) {
      if (validationIssues.length > 0) {
        const totalIssues = validationIssues.reduce((sum, page) => sum + page.issues.length, 0);
        const issuesHtml = generateIssuesReport(validationIssues);
        await fs.outputFile(path.join(buildDir, "__export__issues.html"), issuesHtml);
        console.log(`HTML validation: ${totalIssues} issue(s) found. See __export__issues.html`);
      } else {
        console.log("HTML validation: No issues found.");
      }
    }

    // --- Copy Assets ---
    const projectAssetsDir = path.join(projectDir, "assets");
    try {
      if (await fs.pathExists(projectAssetsDir)) {
        // Skip dot entries and OS/system metadata (.DS_Store, __MACOSX, …) so
        // they never land in the export directory or the packaged ZIP.
        const exportable = exportableUnder(projectAssetsDir, "assets");
        // icons.json is a render-time source: the icon snippet inlines its SVGs
        // into the HTML, so no published page ever fetches it. Keep the ~1MB
        // file out of exports.
        const iconsJson = path.join(projectAssetsDir, "icons.json");
        await fs.copy(projectAssetsDir, outputAssetsDir, { filter: (src) => src !== iconsJson && exportable(src) });
      } else {
        console.warn(`Project assets directory not found: ${projectAssetsDir}`);
      }
    } catch (copyError) {
      copyFailures.push(`the theme's assets (${copyError.message})`);
    }

    // --- Copy Core Assets (placeholder images) ---
    try {
      const coreAssetsDir = STATIC_CORE_ASSETS_DIR;
      const placeholderFiles = [
        "placeholder.svg", // landscape (default)
        "placeholder-portrait.svg", // portrait
        "placeholder-square.svg", // square
      ];
      for (const file of placeholderFiles) {
        const src = path.join(coreAssetsDir, file);
        if (await fs.pathExists(src)) {
          await fs.copy(src, path.join(outputAssetsDir, file));
        }
      }
    } catch (coreAssetError) {
      copyFailures.push(`the placeholder images (${coreAssetError.message})`);
    }
    }

    // Media is each app's own: this export copies only what the site uses.
    async function copyMediaAndWriteManifest() {
    // --- Copy Only Used Images ---
    try {
      const mediaData = await readExportMedia();

      if (mediaData && mediaData.files) {
        const usedImages = mediaData.files.filter(
          (file) => file.usedIn && file.usedIn.length > 0 && file.path.startsWith("/uploads/images/"),
        );

        let copiedCount = 0;
        let skippedCount = 0;

        for (const imageFile of usedImages) {
          const sourceImagePath = uploadSourcePath(projectDir, imageFile.path, "images");
          // Export images under the public assets/images/ directory.
          const targetImagePath = path.join(buildDir, "assets", "images", path.basename(imageFile.path));
          const hasLargeVariant = Boolean(imageFile.sizes?.large?.path);
          const isSvg = imageFile.type === "image/svg+xml" || imageFile.filename?.toLowerCase().endsWith(".svg");

          // Keep originals internal when a public large raster variant exists.
          const shouldCopyOriginal = isSvg || !hasLargeVariant;

          if (shouldCopyOriginal) {
            try {
              if (sourceImagePath && (await fs.pathExists(sourceImagePath))) {
                await fs.ensureDir(path.dirname(targetImagePath));
                await fs.copy(sourceImagePath, targetImagePath);
                copiedCount++;
              }
            } catch (copyError) {
              copyFailures.push(`${imageFile.filename} (${copyError.message})`);
            }
          }

          // Copy all generated sizes for this image
          if (imageFile.sizes) {
            for (const [sizeName, sizeInfo] of Object.entries(imageFile.sizes)) {
              // Skip thumb variants — only used for the media library UI
              if (sizeName === "thumb") continue;
              const sourceSizePath = uploadSourcePath(projectDir, sizeInfo?.path, "images");
              if (!sourceSizePath) {
                console.warn(`Skipped the ${sizeName} size of ${imageFile.filename}: its path is outside the project's images.`);
                continue;
              }
              // Export generated image sizes under the public assets/images/ directory.
              const targetSizePath = path.join(buildDir, "assets", "images", path.basename(sizeInfo.path));

              try {
                if (await fs.pathExists(sourceSizePath)) {
                  await fs.ensureDir(path.dirname(targetSizePath));
                  await fs.copy(sourceSizePath, targetSizePath);
                }
              } catch (sizeError) {
                copyFailures.push(`the ${sizeName} size of ${imageFile.filename} (${sizeError.message})`);
              }
            }
          }
        }

        // Count unused images for reporting
        const allImages = mediaData.files.filter((file) => file.path.startsWith("/uploads/images/"));
        skippedCount = allImages.length - usedImages.length;

        console.log(
          `Export optimization: Copied ${copiedCount} used images to assets/images/, skipped ${skippedCount} unused images`,
        );
      } else {
        console.log("No media data found or no images to process");
      }
    } catch (mediaError) {
      console.error("Error reading media data for selective export:", mediaError);
      // Fallback to copying all images if media tracking fails
      const projectImagesDir = path.join(projectDir, "uploads", "images");
      try {
        if (await fs.pathExists(projectImagesDir)) {
          await fs.copy(projectImagesDir, outputImagesDir, { filter: exportableUnder(projectImagesDir, "assets/images") });
          console.log("Fallback: Copied all images due to media tracking error");
        }
      } catch (fallbackError) {
        copyFailures.push(`the project's images (${fallbackError.message})`);
      }
    }
    // --- End Image Copy ---

    // --- Copy Used File Assets (PDFs, etc.) ---
    try {
      const mediaDataForFiles = await readExportMedia();

      if (mediaDataForFiles && mediaDataForFiles.files) {
        const usedFiles = mediaDataForFiles.files.filter(
          (file) => file.usedIn && file.usedIn.length > 0 && file.path.startsWith("/uploads/files/"),
        );

        let fileCopiedCount = 0;

        for (const fileAsset of usedFiles) {
          const sourceFilePath = uploadSourcePath(projectDir, fileAsset.path, "files");
          const targetFilePath = path.join(buildDir, "assets", "files", path.basename(fileAsset.path));

          try {
            if (sourceFilePath && (await fs.pathExists(sourceFilePath))) {
              await fs.ensureDir(path.dirname(targetFilePath));
              await fs.copy(sourceFilePath, targetFilePath);
              fileCopiedCount++;
            }
          } catch (copyError) {
            copyFailures.push(`${fileAsset.filename} (${copyError.message})`);
          }
        }

        if (fileCopiedCount > 0) {
          console.log(`Export: Copied ${fileCopiedCount} used file asset(s) to assets/files/`);
        }
      }
    } catch (fileMediaError) {
      console.error("Error copying file assets for export:", fileMediaError);
      // Fallback to copying all files if tracking fails
      const projectFilesDir = path.join(projectDir, "uploads", "files");
      try {
        if (await fs.pathExists(projectFilesDir)) {
          const outputFilesDir = path.join(buildDir, "assets", "files");
          await fs.copy(projectFilesDir, outputFilesDir, { filter: exportableUnder(projectFilesDir, "assets/files") });
          console.log("Fallback: Copied all file assets due to tracking error");
        }
      } catch (fallbackError) {
        copyFailures.push(`the project's files (${fallbackError.message})`);
      }
    }
    // --- End File Asset Copy ---

    // Write manifest.json with export metadata
    const manifest = {
      generator: "widgetizer",
      widgetizerVersion: appVersion,
      themeId: projectData.theme,
      themeVersion: projectData.themeVersion || null,
      exportVersion: version,
      // The ?v= token on this export's CSS/JS URLs, for tracing a live page back here.
      assetVersion,
      exportedAt: exportedAt.toISOString(),
      projectName: projectData.name,
      // The folder the Site URL puts the site in ("/" or "/repo/"); the export viewer serves from it.
      sitePath: siteUrlPathname(projectData.siteUrl || ""),
      collections: report.collections,
    };
    await fs.writeFile(path.join(buildDir, "manifest.json"), JSON.stringify(manifest, null, 2));
    }

    try {
      const stream = generateSite(deps, {
        projectData,
        appVersion,
        assetVersion,
        refuse: refusalFor,
        collections: collectionsEnabled ? { storage: collectionStorage, scope: collectionScope, reader: collectionReader } : null,
        scope: collectionScope,
        limits: collectionDeps?.limits,
        exportMarkdown,
        formatPages: devModeEnabled,
        // A widgets folder that can't be read would ship every page without its widgets' CSS and JS.
        failOnAssetScanError: true,
        iconOutputDir: buildDir,
        beforeFirstFile: prepareOutputDir,
        inspectHtml: collectValidationIssues,
        afterPages: writeReportAndCopyAssets,
        report,
      });
      for await (const entry of stream) {
        const target = path.join(buildDir, entry.path);
        // An entry's softFailure is for an app that can carry on without the
        // file. This one can't: a site with no sitemap or a widget's CSS missing
        // would be recorded as a finished export.
        try {
          if (entry.source) await fs.copy(entry.source, target, { overwrite: true });
          else await fs.outputFile(target, entry.content);
        } catch (error) {
          // A disk error ("no space left on device, write") need not say which file.
          throw new Error(`${entry.path} could not be written (${error.message})`, { cause: error });
        }
      }
      if (report.formsCount) console.log(`Wrote widgetizer.forms.json with ${report.formsCount} form(s)`);
      await copyMediaAndWriteManifest();
      failOnCopyFailures();

      // A crash between this rename and the history row, or a version number
      // freed by a failed delete, can leave a folder under the final name. No
      // row points at it and its files must not survive into this export.
      await fs.remove(outputDir);
      await fs.rename(buildDir, outputDir);
    } catch (error) {
      // No history row will point at this folder, so nothing else would remove it.
      await removeLogged(buildDir);
      // A refusal's message is complete; any other error loses its paths below, so the log keeps them.
      if (!error.statusCode) console.error("Export of %s v%d failed:", projectFolderName, version, error);
      // The message is shown to the site's owner.
      error.message = withoutServerPaths(error.message, [projectDir, buildDir, outputDir, STATIC_CORE_ASSETS_DIR, DATA_DIR, APP_ROOT, os.tmpdir()]);
      throw error;
    }

    // Record this export in history (store relative dir name, not absolute path)
    let exportRecord;
    try {
      exportRecord = await recordExport(projectId, version, exportDirName, "success");
    } catch (error) {
      // Without its row the finished folder is as untracked as an unfinished one.
      // The version is still free only when the row was not written.
      if (exportRepo.getNextVersion(projectId) === version) await removeLogged(outputDir);
      throw error;
    }

    // A language left out of the export is named in the result, not only in a
    // server log: a partially published site is far too easy to miss otherwise.
    const warnings = report.languagesSkipped.map((language) => ({ code: "LANGUAGE_SKIPPED", language }));
    return { outputDir, version, exportDirName, exportRecord, structuredData: report.structuredData, warnings };
}

/**
 * Express handler: Exports a project to static HTML files.
 * Thin wrapper around exportProjectToDir().
 * @param {import('express').Request} req - Express request object with projectId in params
 * @param {import('express').Response} res - Express response object
 * @returns {Promise<void>}
 */
export async function exportProject(req, res) {
  const { projectId } = req.scope;

  try {

    if (!projectId) {
      return res.status(400).json({ error: "Project ID is required" });
    }

    // Pass the scope-aware collection capability so `| collection` filters in
    // exported pages read items through the same storage adapter as the API path,
    // plus the limits adapter for export-time ceilings (forms per site).
    // Kept separate from `req.body` options so a client can't inject it.
    const collectionDeps =
      req.adapters?.storage && req.scope
        ? { storage: req.adapters.storage, scope: req.scope, limits: req.adapters.limits }
        : null;

    // Serialized per project: version allocation happens at the start of the
    // export but the history row lands only at the end, so an overlapping
    // export of the same project would claim the same version and output dir.
    // Failure recording stays INSIDE the serialized section — releasing the
    // chain before the failure row is written would let the next export race
    // the failure row's own version allocation.
    const result = await serializeExportOps(projectId, async () => {
      try {
        return await exportProjectToDir(projectId, req.body || {}, collectionDeps);
      } catch (error) {
        // A refusal wrote nothing and is no export; only a real failure is recorded.
        if (error.refusedBeforeWrite) throw error;
        try {
          const version = exportRepo.getNextVersion(projectId);
          await recordExport(projectId, version, null, "failed");
        } catch (recordError) {
          console.error("Failed to record export failure:", recordError);
        }
        throw error;
      }
    });

    res.json({
      success: true,
      message: `Project exported successfully as version ${result.version}`,
      outputDir: result.outputDir,
      version: result.version,
      exportRecord: result.exportRecord,
      structuredData: result.structuredData,
      warnings: result.warnings || [],
    });
  } catch (error) {
    // Every message here is shown to the site's owner.
    const message = withoutServerPaths(error.message, [DATA_DIR, APP_ROOT, os.tmpdir()]);
    // Handle errors with explicit status codes (e.g., no index page)
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        error: error.errorTitle || "Export failed",
        message,
        // Which items stopped the export, so the screen can list and link them.
        ...(error.validationErrors ? { invalidItems: error.validationErrors } : {}),
      });
    }
    // Send specific error if theme read failed
    if (error.message.includes("Theme settings file not found")) {
      return res.status(404).json({
        error: "Failed to export: Theme settings not found",
        message,
      });
    }
    // Add specific handling for page listing errors if the helper throws them
    if (error.message.includes("Failed to list pages data")) {
      return res.status(500).json({
        error: "Failed to export: Could not read project pages",
        message,
      });
    }
    // General error
    res.status(500).json({
      error: "Failed to export project",
      message,
      stack: process.env.NODE_ENV !== "production" ? error.stack : undefined,
    });
  }
}

// Helper function to recursively find files matching regex patterns
// Get files in an export directory to find the best entry point
async function findEntryFile(exportDir) {
  try {
    const files = await fs.readdir(exportDir);
    const htmlFiles = files.filter((file) => file.endsWith(".html"));

    // Prefer index.html, then home.html, then the first HTML file
    if (htmlFiles.includes("index.html")) {
      return "index.html";
    }
    if (htmlFiles.includes("home.html")) {
      return "home.html";
    }
    if (htmlFiles.length > 0) {
      return htmlFiles[0];
    }

    return "index.html"; // fallback
  } catch (error) {
    console.warn("Error finding entry file in export directory:", error.message);
    return "index.html"; // fallback on error
  }
}

// An export dir belongs to the actor only when it is the active project's own
// bundle. Reject any separator / parent-segment token first (a
// "<folder>-v1/../<otherTenant>-v1" would otherwise pass a bare prefix check and
// path.join would normalize it back INTO the publish dir, inside isWithinDirectory's
// bound), then anchor to `<folderName>-v<digits>` (the exportProject naming).
function exportDirBelongsToScope(req, exportDir) {
  const folderName = req.scope?.folderName;
  if (!folderName || typeof exportDir !== "string") return false;
  if (exportDir.includes("/") || exportDir.includes("\\") || exportDir.includes("..")) return false;
  if (exportDir === folderName) return true;
  const prefix = `${folderName}-v`;
  return exportDir.startsWith(prefix) && /^\d+$/.test(exportDir.slice(prefix.length));
}

/**
 * Retrieves information about an export directory, including the entry file.
 * @param {import('express').Request} req - Express request object with exportDir in params
 * @param {import('express').Response} res - Express response object
 * @returns {Promise<void>}
 */
export async function getExportFiles(req, res) {
  try {
    const { exportDir } = req.params;

    if (!exportDir) {
      return res.status(400).json({ error: "Export directory is required" });
    }
    // Bind to the owner-resolved scope (see exportDirBelongsToScope).
    if (!exportDirBelongsToScope(req, exportDir)) {
      return res.status(404).json({ error: "Export directory not found" });
    }

    const userPublishDir = getPublishDir();
    const fullPath = path.join(userPublishDir, exportDir);

    // Security check
    const resolvedPath = path.resolve(fullPath);
    const publishPath = path.resolve(userPublishDir);

    if (!isWithinDirectory(resolvedPath, publishPath)) {
      return res.status(403).json({ error: "Access denied" });
    }

    if (!(await fs.pathExists(fullPath))) {
      return res.status(404).json({ error: "Export directory not found" });
    }

    const entryFile = await findEntryFile(fullPath);

    res.json({
      success: true,
      entryFile: entryFile,
    });
  } catch (error) {
    console.error("Error getting export files:", error);
    res.status(500).json({
      error: "Failed to get export files",
      message: error.message,
    });
  }
}

// OS/system metadata that must never ship in an export. The dot rule in
// isExportableEntry covers the dot-named ones; they stay listed for the names
// that have no dot.
const SYSTEM_JUNK_FILENAMES = new Set([
  ".DS_Store",
  "Thumbs.db",
  "ehthumbs.db",
  "Desktop.ini",
  ".Spotlight-V100",
  ".Trashes",
]);

/**
 * Whether an entry belongs in an export, in its folder and in its ZIP. Left out:
 * every file and folder whose name starts with a dot, OS/system metadata, and
 * __MACOSX trees. A dot entry in a project's assets is never something to
 * publish: a hidden note, a credentials file, a `.git/` folder. Nothing the
 * export writes has such a name, so none is lost.
 *
 * The one exception is `.well-known/` at the export root, the only place a host
 * reads it from. Anything inside it follows the rule again.
 * @param {string} relPath - Path of the entry, relative to the export root
 * @returns {boolean}
 */
export function isExportableEntry(relPath) {
  // A backslash too: on macOS and Linux it can be part of a file's name, and the
  // ZIP turns it into a folder separator, so `public\.env` would unpack as a
  // hidden file.
  const segments = relPath.split(/[\\/]/);
  if (segments.includes("__MACOSX")) return false;
  if (SYSTEM_JUNK_FILENAMES.has(segments[segments.length - 1])) return false;
  return segments.every((segment, index) => !segment.startsWith(".") || (index === 0 && segment === ".well-known"));
}

/**
 * An fs-extra copy filter for a folder copied whole into an export: `sourceDir`
 * lands at `exportRelDir` (`assets`, `assets/images`), and each entry is judged
 * by the path it would have in the export. fs-extra hands the filter absolute
 * paths, backslash-separated on Windows.
 */
function exportableUnder(sourceDir, exportRelDir) {
  return (src) => {
    const rel = path.relative(sourceDir, src).split(path.sep).join("/");
    return rel === "" || isExportableEntry(`${exportRelDir}/${rel}`);
  };
}

/**
 * The ZIP entries for an export folder: every folder (empty ones too) and file
 * under `root`, minus what {@link isExportableEntry} leaves out (dot entries and
 * system junk; an export made before that rule can still hold some). Files are
 * opened only when the ZIP reaches them (see streamZipToResponse).
 *
 * A symbolic link is stored as a link, with its target relative to its folder,
 * and never followed: following one would put a linked folder's files in twice,
 * loop on a link to a parent, or reach files outside the export folder.
 * @param {string} root - Absolute path of the export folder
 */
async function* exportFolderEntries(root) {
  async function* walk(dir) {
    for (const dirent of await fs.readdir(dir, { withFileTypes: true })) {
      const absolute = path.join(dir, dirent.name);
      const relative = path.relative(root, absolute).split(path.sep).join("/");
      if (!isExportableEntry(relative)) continue;
      const stats = await fs.lstat(absolute);
      if (stats.isSymbolicLink()) {
        const target = path.resolve(dir, await fs.readlink(absolute));
        yield { name: relative, symlink: path.relative(dir, target), mode: stats.mode & 0o7777 };
      } else if (stats.isDirectory()) {
        yield { name: `${relative}/`, directory: true, stats };
        yield* walk(absolute);
      } else if (stats.isFile()) {
        yield { name: relative, stats, open: () => fs.createReadStream(absolute) };
      }
    }
  }
  yield* walk(root);
}

/**
 * Downloads an export directory as a ZIP archive.
 * @param {import('express').Request} req - Express request object with exportDir in params
 * @param {import('express').Response} res - Express response object (streams ZIP)
 * @returns {Promise<void>}
 */
export async function downloadExport(req, res) {
  try {
    const { exportDir } = req.params;

    if (!exportDir) {
      return res.status(400).json({ error: "Export directory is required" });
    }
    // Bind to the owner-resolved scope (see exportDirBelongsToScope).
    if (!exportDirBelongsToScope(req, exportDir)) {
      return res.status(404).json({ error: "Export directory not found" });
    }

    const userPublishDir = getPublishDir();
    const fullPath = path.join(userPublishDir, exportDir);

    // Security check
    const resolvedPath = path.resolve(fullPath);
    const publishPath = path.resolve(userPublishDir);

    if (!isWithinDirectory(resolvedPath, publishPath)) {
      return res.status(403).json({ error: "Access denied" });
    }

    if (!(await fs.pathExists(fullPath))) {
      return res.status(404).json({ error: "Export directory not found" });
    }

    // Set response headers for ZIP download
    const zipName = `${exportDir}.zip`;
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${zipName}"`);

    await streamZipToResponse(res, exportFolderEntries(fullPath));
  } catch (error) {
    console.error("Error downloading export:", error);
    if (!res.headersSent && !res.destroyed) {
      res.status(500).json({
        error: "Failed to download export",
        message: error.message,
      });
    }
  }
}

/**
 * Retrieves the export history for a project including all past export records.
 * @param {import('express').Request} req - Express request object with projectId in params
 * @param {import('express').Response} res - Express response object
 * @returns {Promise<void>}
 */
export async function getExportHistory(req, res) {
  try {

    const { projectId } = req.scope;

    if (!projectId) {
      return res.status(400).json({ error: "Project ID is required" });
    }

    // Validate project belongs to this user
    await getProjectFolderName(projectId);

    const exports = exportRepo.getExports(projectId);

    // Attach the on-disk total size per export (null when the directory is gone, e.g. a
    // failed export or one cleaned up by retention). Computed on read — no stored column.
    const exportsWithSize = await Promise.all(
      exports.map(async (record) => {
        const dir = resolveOutputDir(record.outputDir);
        let sizeBytes = null;
        // Whether this export carries an HTML-validation report. The report is
        // only written when developer mode was on AND issues were found, so its
        // presence reliably means "issues found"; its absence means clean OR
        // not validated (we can't tell which without a stored column).
        let hasIssuesReport = false;
        if (dir && (await fs.pathExists(dir))) {
          try {
            sizeBytes = await getDirectorySize(dir);
          } catch (err) {
            console.warn(`Could not compute size for export ${record.outputDir}:`, err.message);
          }
          hasIssuesReport = await fs.pathExists(path.join(dir, "__export__issues.html"));
        }
        return { ...record, sizeBytes, hasIssuesReport };
      }),
    );

    // Get the configured limit for exports to show + whether developer mode is on
    // (the latter gates the Issues column in the history UI).
    let maxExports = 10; // default fallback
    let developerMode = false;
    try {
      const { getSetting } = await import("./appSettingsController.js");
      const maxVersionsSetting = await getSetting("export.maxVersionsToKeep");
      maxExports = parseInt(maxVersionsSetting || "10", 10) || 10;
      developerMode = Boolean(await getSetting("developer.enabled"));
    } catch (error) {
      console.warn("Could not load app settings for export display limit, using default of 10. Error:", error.message);
    }

    res.json({
      success: true,
      exports: exportsWithSize,
      totalExports: exportsWithSize.length,
      maxVersionsToKeep: maxExports,
      developerMode,
    });
  } catch (error) {
    if (handleProjectResolutionError(res, error)) return;
    console.error("Error getting export history:", error);
    res.status(500).json({
      error: "Failed to get export history",
      message: error.message,
    });
  }
}

/**
 * Deletes a specific export version and its directory from a project.
 * @param {import('express').Request} req - Express request object with projectId and version in params
 * @param {import('express').Response} res - Express response object
 * @returns {Promise<void>}
 */
export async function deleteExport(req, res) {
  try {

    const { version } = req.params;
    const { projectId } = req.scope;

    if (!projectId || !version) {
      return res.status(400).json({ error: "Project ID and version are required" });
    }

    // Validate project belongs to this user
    await getProjectFolderName(projectId);

    // Serialized with the other export operations: deleting the highest
    // version frees its number for MAX(version)+1, so a concurrent export
    // could otherwise reuse the version/dir while this removal is mid-flight.
    const status = await serializeExportOps(projectId, async () => {
      const exports = exportRepo.getExports(projectId);

      if (exports.length === 0) {
        return { notFound: "No exports found for this project" };
      }

      const record = exports.find((e) => e.version === parseInt(version));
      if (!record) {
        return { notFound: "Export version not found" };
      }

      // Directory first, row second: if the removal fails, the row survives
      // and keeps the version number reserved — deleting the row first would
      // hand the version to the next export while the old files still exist.
      const dir = resolveOutputDir(record.outputDir);
      if (dir && (await fs.pathExists(dir))) {
        await fs.remove(dir);
      }

      exportRepo.deleteExportRecord(projectId, parseInt(version));

      return {};
    });

    if (status.notFound) {
      return res.status(404).json({ error: status.notFound });
    }

    res.json({
      success: true,
      message: `Export version ${version} deleted successfully`,
    });
  } catch (error) {
    if (handleProjectResolutionError(res, error)) return;
    console.error("Error deleting export:", error);
    res.status(500).json({
      error: "Failed to delete export",
      message: error.message,
    });
  }
}
