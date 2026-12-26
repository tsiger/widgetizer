import fs from "fs-extra";
import { contentJson } from "../utils/contentJson.js";
import { isSafePathSegment } from "../utils/pathSecurity.js";
import { DuplicateZipEntryError, extractZipSafely, openZip, readZipEntry, refuseLongName, UnsafeZipError } from "../utils/zipSafety.js";
import { mediaLibraryProblem, contentFilesProblem } from "../utils/backupContentChecks.js";
import path from "node:path";
import * as themeController from "./themeController.js";
import { streamZipToResponse } from "../utils/zipResponse.js";
import {
  DATA_DIR,
  APP_ROOT,
  getProjectDir,
  getProjectImagesDir,
  getProjectThemeJsonPath,
} from "../config.js";
import { randomUUID } from "node:crypto";
import { ZIP_MIME_TYPES } from "../utils/mimeTypes.js";
import { hasAvailableUpdate } from "../utils/updateStatus.js";
import * as projectRepo from "../db/repositories/projectRepository.js";
import { resolveSiteString } from "@widgetizer/core";
import { forgetProjectRenderCaches } from "@widgetizer/render-engine";
import { loadSiteStrings, readerFor } from "../services/siteStringsService.js";
import { requestLanguage } from "../utils/contentLanguage.js";
import * as mediaRepo from "../db/repositories/mediaRepository.js";
import { stripHtmlToText } from "../services/sanitizationService.js";
import { readSiteIdentity } from "../services/siteIdentityInput.js";
import { registerPresetMedia } from "../services/presetMedia.js";
import { isReservedItemSlug } from "@widgetizer/core/contentAddress";
import { themeDisplayName } from "@widgetizer/core/themeManifest";
import { dropNonText } from "@widgetizer/core/themeText";
import { isValidSiteUrl, siteUrlHasQueryOrFragment } from "@widgetizer/core/urlSafety";
import {
  DEFAULT_LANGUAGE,
  hasNumericRegion,
  isRtlLanguage,
  isValidLanguageCode,
  normalizeLanguageCode,
} from "@widgetizer/core/languages";
import {
  refreshMediaUsageAfterStructuralChange,
  updateSiteIdentityMediaUsage,
  extractMediaPathsFromSiteIdentity,
} from "../services/mediaUsageService.js";
import { withContentWriteLock, assertIntroducedMediaExists } from "../services/contentCoordination.js";
import { generateUniqueSlug, sanitizeSlug } from "../utils/slugHelpers.js";

import { generateCopyName } from "../utils/namingHelpers.js";
import {
  remapDuplicatedProjectUuids,
  remapCollectionItemMenuRefs,
  remapCollectionItemLinkRefs,
  enrichSeededRichtextLinks,
} from "../utils/linkEnrichment.js";
import { scaffoldProjectContent } from "../utils/projectScaffold.js";

import multer from "multer";
import { readAppSettingsFile } from "./appSettingsController.js";
import { handleProjectResolutionError } from "../utils/projectErrors.js";

// Make sure the projects directory exists
async function ensureDirectories() {
  await fs.ensureDir(path.join(DATA_DIR, "projects"));
}

function isOptionalBoolean(value) {
  return value === undefined || typeof value === "boolean";
}

function isOptionalString(value) {
  return value === undefined || value === null || typeof value === "string";
}

function sanitizeOptionalText(value) {
  if (value === undefined) return undefined;
  return value && value.trim() !== "" ? stripHtmlToText(value.trim()) : "";
}

/**
 * Message for a rejected Site URL. A query or fragment gets its own wording
 * because the address is otherwise fine and the fix is to delete a piece of it —
 * the generic "enter a valid URL" sends the user hunting for the wrong problem.
 * Mirrors the project form's inline validation.
 */
function siteUrlRejection(value) {
  return siteUrlHasQueryOrFragment(value)
    ? "Invalid Site Address. Remove the ? query or # part — this is the address your site lives at, and page paths are added onto it (e.g., https://mysite.com or https://mysite.com/blog/)."
    : "Invalid Site Address. Please enter a valid URL (e.g., https://mysite.com).";
}


function siteIdentityRejection(errors) {
  return { error: "Invalid business details.", fields: errors };
}

function languageRejection(raw) {
  const code = normalizeLanguageCode(raw);
  if (isRtlLanguage(code)) {
    return `Right-to-left languages are not supported yet, so "${code}" cannot be used.`;
  }
  if (hasNumericRegion(code)) {
    return `"${code}" names its country as a number. Use a country code instead, such as "pt-br".`;
  }
  const shown = typeof raw === "string" ? raw.trim() : JSON.stringify(raw);
  return `${shown} is not a valid language code. Use a code like "en" or "pt-br".`;
}

/**
 * Read and check the site's languages. `languages` holds only the ADDITIONAL
 * codes, so an empty array means single-language. Pass `current` on update: the
 * default language is editable only while the site has one language, because
 * changing it later moves every page and rewrites every public URL — which a
 * static export cannot redirect.
 * `seeded` is for content that already exists — an import carries its language
 * folders in the zip — and so may name a set the API would otherwise refuse to
 * change here.
 * @returns {{value?: {defaultLanguage?: string, languages?: string[]}, error?: string}}
 */
function readLanguages(updates, current = null, { seeded = false } = {}) {
  let defaultLanguage;
  if (updates.defaultLanguage !== undefined) {
    defaultLanguage = normalizeLanguageCode(updates.defaultLanguage);
    if (!defaultLanguage) return { error: "A default language is required." };
    if (!isValidLanguageCode(defaultLanguage)) return { error: languageRejection(updates.defaultLanguage) };
  }

  let languages;
  if (updates.languages !== undefined) {
    if (!Array.isArray(updates.languages)) return { error: "languages must be an array of language codes." };
    const codes = new Set();
    for (const raw of updates.languages) {
      const code = normalizeLanguageCode(raw);
      if (!isValidLanguageCode(code)) return { error: languageRejection(raw) };
      codes.add(code);
    }
    languages = [...codes];
    // Adding or removing a language copies or deletes content, which needs the
    // project's scope — these routes are actor-scoped. Resending the current
    // list is fine, so saving the form never trips on it.
    const before = [...(current?.languages ?? [])].sort().join();
    if (!seeded && before !== [...languages].sort().join()) {
      return {
        error: current
          ? "Languages are added and removed one at a time, so the site's content can be seeded or cleaned up. Use the site languages endpoint."
          : "A new project starts with one language. Add the others once it exists.",
      };
    }
  }

  const nextDefault = defaultLanguage ?? current?.defaultLanguage ?? DEFAULT_LANGUAGE;
  const nextLanguages = languages ?? current?.languages ?? [];

  if (nextLanguages.includes(nextDefault)) {
    return { error: `"${nextDefault}" is already the site's default language.` };
  }

  // Read against the CURRENT state, not the resulting one: while a project is
  // single-language, one call may set a new default and add languages at once.
  if (current && defaultLanguage && defaultLanguage !== current.defaultLanguage && (current.languages?.length ?? 0) > 0) {
    return {
      error: "The default language can only be changed while the site has one language. Remove the other languages first.",
    };
  }

  return { value: { defaultLanguage, languages } };
}

/**
 * Seed preset collection ITEM data into a freshly created project. Each item gets
 * a fresh uuid + created/updated timestamps. Items whose type is not defined by
 * the (theme-owned) collection-types schemas are skipped with a warning — preset
 * collection-type SCHEMAS are never honored; the schemas
 * come from the theme via copyThemeToProject. fs-based against the project dir
 * (mirrors projectScaffold), so it stays adapter-agnostic.
 *
 * @param {string} folderName - project folder name
 * @param {string} presetCollectionsDir - absolute path to the preset's collections/
 */
export async function seedPresetCollections(folderName, presetCollectionsDir) {
  // Known collection types = the theme's collection-types/ dirs that ship a
  // schema.json (copied into the project on create). Never the preset's.
  const projectDir = getProjectDir(folderName);
  const collectionTypesDir = path.join(projectDir, "collection-types");
  const knownTypes = new Set();
  try {
    const typeDirs = await fs.readdir(collectionTypesDir, { withFileTypes: true });
    for (const dirent of typeDirs) {
      if (dirent.isDirectory() && (await fs.pathExists(path.join(collectionTypesDir, dirent.name, "schema.json")))) {
        knownTypes.add(dirent.name);
      }
    }
  } catch {
    // No collection-types in the theme — nothing to seed against.
  }

  // Source preset uuid -> freshly seeded uuid, so preset menu/link refs remap (#11).
  const oldToNewItemUuid = new Map();
  const typeEntries = await fs.readdir(presetCollectionsDir, { withFileTypes: true });

  for (const typeEntry of typeEntries) {
    if (!typeEntry.isDirectory()) continue;
    const type = typeEntry.name;
    if (!knownTypes.has(type)) {
      console.warn(
        `[ProjectController] Skipping preset collection "${type}": the theme defines no such collection type.`,
      );
      continue;
    }

    const srcTypeDir = path.join(presetCollectionsDir, type);
    const destTypeDir = path.join(projectDir, "collections", type);
    await fs.ensureDir(destTypeDir);
    const names = (await fs.readdir(srcTypeDir)).filter((n) => n.endsWith(".json") && n !== "_order.json");

    for (const name of names) {
      const slug = name.replace(/\.json$/, "");
      // The same gate the item API applies on create: a preset must not seed
      // an item slug the API would refuse (an `index` item is reachable as the
      // collection directory itself, so it can never own one address). Its
      // uuid never enters oldToNewItemUuid, so preset menu/link refs to it
      // resolve like refs to a deleted item (the link clears at render).
      if (isReservedItemSlug(slug)) {
        console.warn(
          `[ProjectController] Skipping preset collection item "${type}/${name}": "${slug}" is a reserved item slug.`,
        );
        continue;
      }
      const raw = await fs.readJSON(path.join(srcTypeDir, name));
      const now = new Date().toISOString();
      const newUuid = randomUUID();
      if (raw.uuid) oldToNewItemUuid.set(raw.uuid, newUuid);
      const seeded = { ...raw, id: slug, slug, uuid: newUuid, created: now, updated: now };
      await fs.outputFile(path.join(destTypeDir, `${slug}.json`), contentJson(seeded));
    }

    // Carry over a manual order file if the preset shipped one, minus any slug
    // skipped above (the order rewriter prunes stale slugs on its next write
    // anyway; this keeps the seeded project clean from the start).
    const orderSrc = path.join(srcTypeDir, "_order.json");
    if (await fs.pathExists(orderSrc)) {
      const orderData = await fs.readJSON(orderSrc);
      if (Array.isArray(orderData?.order)) {
        orderData.order = orderData.order.filter((s) => !isReservedItemSlug(s));
      }
      await fs.outputFile(path.join(destTypeDir, "_order.json"), contentJson(orderData));
    }
  }

  // Preset menus + widget/item `link` settings may ship stable collection-item
  // references against the preset's source uuids; remap them to the freshly
  // seeded uuids so the links resolve (#11).
  await remapCollectionItemMenuRefs(folderName, oldToNewItemUuid);
  await remapCollectionItemLinkRefs(folderName, oldToNewItemUuid);

  // Richtext stable links: presets ship richtext with the uuid attrs
  // stripped, and the seeded item uuids only exist now — so stamp data-page-uuid /
  // data-collection-item-uuid on all richtext (pages, globals, items) from their hrefs.
  await enrichSeededRichtextLinks(folderName);
}

/**
 * Seed preset starter media into a freshly created project. A preset may ship
 * starter images under `presets/<id>/media/`: `images/` holds the binaries
 * (originals + pre-generated variants) and `manifest.json` describes them. The
 * binaries are copied into the project's uploads/images/ verbatim (their
 * /uploads/images/... paths are identical across projects, so image-field values
 * shipped in preset templates/collections resolve as-is); each manifest entry is
 * registered in the media DB with a fresh, project-scoped UUID.
 *
 * @param {string} folderName - project folder name (filesystem)
 * @param {string} projectId  - project UUID (DB key for media_files.project_id)
 * @param {string} presetMediaDir - absolute path to the preset's media/ dir
 */
export async function seedPresetMedia(folderName, projectId, presetMediaDir) {
  const srcImagesDir = path.join(presetMediaDir, "images");
  if (await fs.pathExists(srcImagesDir)) {
    await fs.copy(srcImagesDir, getProjectImagesDir(folderName));
  }

  const manifestPath = path.join(presetMediaDir, "manifest.json");
  if (!(await fs.pathExists(manifestPath))) return;

  registerPresetMedia(projectId, await fs.readJSON(manifestPath));
}

/**
 * Resolve a desired project name and folder against existing projects, returning
 * collision-free values. Used by both create and import to share identical
 * disambiguation behavior:
 *   - If the name doesn't collide (case-insensitive), it's kept as-is.
 *   - Otherwise we append "(Copy)" / "(Copy N)" using the same scheme as duplicate.
 *   - The folder is always passed through generateUniqueSlug, which sanitizes
 *     the input and appends -1, -2, ... until both the DB and filesystem are clear.
 *
 * @param {string} desiredName - The user-typed or imported project name
 * @param {string} [desiredFolder] - Optional folder slug; if absent, derived from name
 * @returns {Promise<{ name: string, folder: string }>}
 */
/**
 * Undo a project that was only partly made. Both halves are best-effort: the
 * caller is already failing, and a leftover row or directory must not replace
 * the reason it failed.
 */
async function discardHalfMadeProject(projectId, projectDir) {
  if (projectId) {
    try {
      projectRepo.deleteProject(projectId);
    } catch (error) {
      console.warn(`[ProjectController] Could not remove the half-made project row: ${error.message}`);
    }
  }
  if (projectDir) {
    try {
      await fs.remove(projectDir);
    } catch (error) {
      console.warn(`[ProjectController] Could not remove the half-made project directory: ${error.message}`);
    }
  }
}

/**
 * Take a project folder name by creating its folder. Of two requests reaching for one
 * name only one gets it, which a check that it is free cannot promise: the name can go
 * between the check and the first file. Whoever claimed a folder may remove it again.
 * A folder left behind by a deletion that could not remove it counts as taken.
 *
 * @param {string} folderName
 * @returns {Promise<boolean>} false when the name is taken
 */
async function claimProjectFolder(folderName) {
  if (projectRepo.projectFolderExists(folderName)) return false;
  const projectDir = getProjectDir(folderName);
  await fs.ensureDir(path.dirname(projectDir));
  try {
    await fs.mkdir(projectDir);
    return true;
  } catch (error) {
    if (error.code === "EEXIST") return false;
    throw error;
  }
}

/** Copy a project's folder into a claimed one, which gets its permissions too: the copy sets those only on folders it makes. */
async function copyIntoClaimedFolder(sourceDir, claimedDir) {
  await fs.copy(sourceDir, claimedDir);
  await fs.chmod(claimedDir, (await fs.stat(sourceDir)).mode);
}

/** The first free name for `seed`, already claimed: its empty folder is the caller's. */
function claimUniqueProjectFolder(seed) {
  return generateUniqueSlug(seed, async (slug) => !(await claimProjectFolder(slug)), { fallback: "project" });
}

/** A free name, and a folder already claimed for it: the caller fills it or removes it. */
async function resolveProjectIdentity(desiredName, desiredFolder) {
  const existingNames = projectRepo.getAllProjects().map((p) => p.name);
  const collides = existingNames.some((existing) => existing.toLowerCase() === desiredName.toLowerCase());
  const resolvedName = collides
    ? generateCopyName(desiredName, existingNames, { caseInsensitive: true })
    : desiredName;

  const folderSeed = desiredFolder && desiredFolder.trim() ? desiredFolder : resolvedName;
  const resolvedFolder = await claimUniqueProjectFolder(folderSeed);

  return { name: resolvedName, folder: resolvedFolder };
}

/**
 * Retrieves all projects with enriched metadata including theme update status.
 * @param {import('express').Request} _ - Express request object (unused)
 * @param {import('express').Response} res - Express response object
 * @returns {Promise<void>}
 */
export async function getAllProjects(req, res) {
  try {
    await ensureDirectories();
    const projects = projectRepo.getAllProjects();
    const themeMetadataById = new Map();

    const getThemeMetadata = (themeId) => {
      if (!themeMetadataById.has(themeId)) {
        themeMetadataById.set(themeId, themeController.readThemeSourceMetadata(themeId));
      }

      return themeMetadataById.get(themeId);
    };

    // Enrich projects with hasThemeUpdate flag and theme display name. The name
    // comes from the project's own copy of the theme, which may be the only one:
    // a project can be here without its theme being installed.
    const enrichedProjects = await Promise.all(
      projects.map(async (project) => {
        let hasThemeUpdate = false;
        const projectTheme = await fs.readJson(getProjectThemeJsonPath(project.folderName)).catch(() => null);
        const themeName = themeDisplayName(projectTheme, project.theme);

        // Only flag updates if the project has opted in via receiveThemeUpdates
        if (project.theme && project.receiveThemeUpdates) {
          try {
            const { theme: installedTheme } = await getThemeMetadata(project.theme);
            hasThemeUpdate = hasAvailableUpdate(project.themeVersion, installedTheme.version);
          } catch {
            // The theme isn't installed here, so there is nothing to update from.
          }
        }

        return {
          ...project,
          themeName,
          hasThemeUpdate,
        };
      }),
    );

    res.json(enrichedProjects);
  } catch (error) {
    console.error("Error getting projects:", error);
    res.status(500).json({ error: "Failed to get projects" });
  }
}

/**
 * Retrieves the currently active project.
 * @param {import('express').Request} _ - Express request object (unused)
 * @param {import('express').Response} res - Express response object
 * @returns {Promise<void>}
 */
export async function getActiveProject(req, res) {
  try {
    const activeProjectId = projectRepo.getActiveProjectId();
    let activeProject = activeProjectId ? projectRepo.getProjectById(activeProjectId) : null;

    // Fallback: if no active project but user has projects, auto-activate the first one.
    // This handles edge cases like deleted active projects, missing DB records, or migrated data.
    if (!activeProject) {
      const projects = projectRepo.getAllProjects();
      if (projects.length > 0) {
        projectRepo.setActiveProjectId(projects[0].id);
        activeProject = projects[0];
      }
    }

    res.json(activeProject || null);
  } catch (error) {
    console.error("Error getting active project:", error);
    res.status(500).json({ error: "Failed to get active project" });
  }
}

/**
 * Creates a new project with the specified theme and configuration.
 * Copies theme assets and initializes project structure including pages and menus.
 * @param {import('express').Request} req - Express request object with project data in body
 * @param {import('express').Response} res - Express response object
 * @returns {Promise<void>}
 */
export async function createProject(req, res) {
  try {
    const { name, folderName: providedFolderName, description, theme, siteTitle, siteUrl, cleanUrls, receiveThemeUpdates, preset } = req.body;

    // Defensive check: ensure name is not empty after sanitization
    if (!name || typeof name !== "string" || name.trim() === "") {
      return res.status(400).json({ error: "Project name is required." });
    }

    for (const [field, value] of Object.entries({ description, siteTitle, siteUrl })) {
      if (!isOptionalString(value)) return res.status(400).json({ error: `${field} must be a string.` });
    }

    if (!isValidSiteUrl(siteUrl)) {
      return res.status(400).json({ error: siteUrlRejection(siteUrl) });
    }

    const { value: siteIdentity, errors: siteIdentityErrors } = readSiteIdentity(req.body.siteIdentity);
    if (siteIdentityErrors.length) {
      return res.status(400).json(siteIdentityRejection(siteIdentityErrors));
    }

    if (!isOptionalBoolean(receiveThemeUpdates)) {
      return res.status(400).json({ error: "receiveThemeUpdates must be a boolean." });
    }

    if (!isOptionalBoolean(cleanUrls)) {
      return res.status(400).json({ error: "cleanUrls must be a boolean." });
    }

    // Both name a folder the new project is built from, under the themes folder
    // and the theme's presets folder, so neither may step outside it.
    if (!isSafePathSegment(theme)) {
      return res.status(400).json({ error: "This theme is not installed." });
    }
    if (preset && !isSafePathSegment(preset)) {
      return res.status(400).json({ error: "This theme has no such preset." });
    }

    const { value: languageFields, error: languageError } = readLanguages(req.body);
    if (languageError) return res.status(400).json({ error: languageError });

    // If a folder name is explicitly provided, validate its format. Collisions on
    // either name or folder are no longer hard errors — resolveProjectIdentity
    // disambiguates them with suffixes, matching the import flow.
    if (providedFolderName && providedFolderName.trim()) {
      const folderNamePattern = /^[a-z0-9-]+$/;
      if (!folderNamePattern.test(providedFolderName.trim())) {
        return res.status(400).json({ error: "Folder Name can only contain lowercase letters, numbers, and hyphens" });
      }
    }

    if (!theme) {
      throw new Error("Theme is required");
    }

    const { name: resolvedName, folder: folderName } = await resolveProjectIdentity(
      name.trim(),
      providedFolderName,
    );

    // Use the permanent folderName for directory creation, then scaffold the
    // project content (theme copy + templates → pages + link enrichment). The
    // dir-explicit scaffold lives in utils/projectScaffold so other shells can
    // reuse it against a per-user dir.
    const projectDir = getProjectDir(folderName);
    // It removes the claimed folder itself when it fails. Removing it here again could
    // remove another project's, created under the freed name in between.
    const themeVersion = await scaffoldProjectContent({ projectDir, theme, preset });

    // Seed preset collection ITEM data + starter media (schemas always come from
    // the theme via copyThemeToProject — never the preset).
    // Collection items are fs-only so they seed before the DB row; media files
    // register against the project_id, so that runs after createProject below.
    let presetCollectionsDir;
    let presetMediaDir;
    try {
      ({ collectionsDir: presetCollectionsDir, mediaDir: presetMediaDir } = await themeController.resolvePresetPaths(
        theme,
        preset,
      ));
    } catch (error) {
      await discardHalfMadeProject(null, projectDir);
      console.error(`[ProjectController] Reading the preset failed: ${error.message}`);
      throw new Error("The project could not be created from this preset, so nothing was created.", { cause: error });
    }
    // A preset the user picked and did not get is a failed creation, not a
    // warning: the project would claim that preset while missing its content,
    // and nothing afterwards would say so. An absent component is fine — the
    // guard above is what distinguishes "this preset has no collections" from
    // "this preset's collections could not be applied".
    if (presetCollectionsDir) {
      try {
        await seedPresetCollections(folderName, presetCollectionsDir);
      } catch (error) {
        await discardHalfMadeProject(null, projectDir);
        console.error(`[ProjectController] Seeding preset collections failed: ${error.message}`);
        throw new Error("The project could not be created from this preset, so nothing was created.", { cause: error });
      }
    }

    const newProject = {
      id: randomUUID(), // ✅ Generate stable UUID
      folderName, // Folder identifier
      name: resolvedName,
      description,
      siteTitle: siteTitle && siteTitle.trim() !== "" ? stripHtmlToText(siteTitle.trim()) : "",
      theme,
      themeVersion, // Version that was installed
      preset: preset || null, // Track which preset was used
      receiveThemeUpdates: receiveThemeUpdates ?? false, // Opt-in flag (default: off)
      siteUrl: siteUrl && siteUrl.trim() !== "" ? stripHtmlToText(siteUrl.trim()) : "",
      cleanUrls: cleanUrls ?? false, // internal links + SEO URLs without .html (extensionless hosts)
      siteIdentity,
      defaultLanguage: languageFields.defaultLanguage ?? DEFAULT_LANGUAGE,
      languages: languageFields.languages ?? [],
      created: new Date().toISOString(),
      updated: new Date().toISOString(),
    };

    // Track if we're setting this as active (only happens if no active project exists)
    const currentActiveId = projectRepo.getActiveProjectId();
    const wasFirstProject = !currentActiveId;

    projectRepo.createProject(newProject);

    // Seed preset starter media (binaries + DB records) now that the project row
    // exists for the media_files foreign key — before the usage rescan below so
    // the seeded files are picked up.
    if (presetMediaDir) {
      try {
        await seedPresetMedia(folderName, newProject.id, presetMediaDir);
      } catch (error) {
        // The row exists by now, so both halves have to go.
        await discardHalfMadeProject(newProject.id, projectDir);
        console.error(`[ProjectController] Seeding preset media failed: ${error.message}`);
        throw new Error("The project could not be created from this preset, so nothing was created.", { cause: error });
      }
    }

    await refreshMediaUsageAfterStructuralChange(newProject.id, "project creation");
    if (!currentActiveId) {
      projectRepo.setActiveProjectId(newProject.id);
    }

    res.status(201).json({
      ...newProject,
      wasSetAsActive: wasFirstProject,
    });
  } catch (error) {
    console.error("Project creation error:", error);
    res.status(500).json({ error: error.message || "Failed to create project" });
  }
}

/**
 * Sets a project as the active project.
 * @param {import('express').Request} req - Express request object with project ID in params
 * @param {import('express').Response} res - Express response object
 * @returns {Promise<void>}
 */
export async function setActiveProject(req, res) {
  try {
    const { id } = req.params;
    const project = projectRepo.getProjectById(id);

    if (!project) {
      return res.status(404).json({ error: "Project not found" });
    }

    projectRepo.setActiveProjectId(id);

    // Clear the rendering service's icons cache so the new project
    // loads its own icons.json on next render
    if (global.iconsCache) {
      global.iconsCache.delete(id);
    }

    res.json({ success: true });
  } catch (error) {
    console.error("Error setting active project:", error);
    res.status(500).json({ error: "Failed to set active project" });
  }
}

function folderTakenMessage(folderName) {
  return `A project with folder name "${folderName}" already exists. Please choose a different folder name.`;
}

/**
 * Updates an existing project's metadata and optionally renames its folder.
 * @param {import('express').Request} req - Express request object with project ID in params and updates in body
 * @param {import('express').Response} res - Express response object
 * @returns {Promise<void>}
 */
export async function updateProject(req, res) {
  try {
    const { id } = req.params;
    const updates = req.body;

    // Defensive check: ensure name is not empty after sanitization
    if (!updates.name || typeof updates.name !== "string" || updates.name.trim() === "") {
      return res.status(400).json({ error: "Project name is required." });
    }

    const currentProject = projectRepo.getProjectById(id);
    if (!currentProject) {
      return res.status(404).json({ error: "Project not found" });
    }

    const currentFolderName = currentProject.folderName;

    // Check for duplicate project names (excluding current project)
    if (updates.name && updates.name.trim() !== currentProject.name) {
      if (projectRepo.projectNameExists(updates.name.trim(), id)) {
        return res
          .status(400)
          .json({ error: `A project named "${updates.name}" already exists. Please choose a different name.` });
      }
    }

    for (const field of ["description", "siteTitle", "siteUrl"]) {
      if (!isOptionalString(updates[field])) return res.status(400).json({ error: `${field} must be a string.` });
    }

    if (updates.siteUrl !== undefined && !isValidSiteUrl(updates.siteUrl)) {
      return res.status(400).json({ error: siteUrlRejection(updates.siteUrl) });
    }

    let siteIdentity;
    if (updates.siteIdentity !== undefined) {
      const { value, errors } = readSiteIdentity(updates.siteIdentity);
      if (errors.length) return res.status(400).json(siteIdentityRejection(errors));
      siteIdentity = value;
    }

    if (!isOptionalBoolean(updates.receiveThemeUpdates)) {
      return res.status(400).json({ error: "receiveThemeUpdates must be a boolean." });
    }

    if (!isOptionalBoolean(updates.cleanUrls)) {
      return res.status(400).json({ error: "cleanUrls must be a boolean." });
    }

    // Checked here to refuse early, and again inside the write section below.
    const { error: languageError } = readLanguages(updates, currentProject);
    if (languageError) return res.status(400).json({ error: languageError });

    const sanitizedSiteTitle = sanitizeOptionalText(updates.siteTitle);
    const sanitizedSiteUrl = sanitizeOptionalText(updates.siteUrl);

    // Only VALIDATED here; the move itself happens inside the media section below,
    // after every check that can refuse this request. Moving first is what stranded
    // a project whose logo was then rejected: directory renamed, row still naming
    // the old folder.
    let requestedFolderName = null;
    if (updates.folderName && updates.folderName.trim() !== currentFolderName) {
      const newFolderName = updates.folderName.trim();

      // Validate folderName format (must match create validation)
      const folderNamePattern = /^[a-z0-9-]+$/;
      if (!folderNamePattern.test(newFolderName)) {
        return res.status(400).json({ error: "Folder Name can only contain lowercase letters, numbers, and hyphens" });
      }

      // Checked here to refuse early; the section below takes the name for real.
      if (projectRepo.projectFolderExists(newFolderName, id) || (await fs.pathExists(getProjectDir(newFolderName)))) {
        return res.status(400).json({ error: folderTakenMessage(newFolderName) });
      }

      requestedFolderName = newFolderName;
    }

    // The logo is a media reference like any other, so the row write and its usage
    // sync are one media section. This route is actor-scoped (it edits a project by
    // id, not the resolved one), so the scope for the asset check is built here.
    //
    // The folder rename happens INSIDE this section and AFTER the media check, not
    // before it: a rejected logo used to leave the directory already moved while the
    // row still named the old one, which strands the project. Everything that can
    // refuse this request now refuses before anything on disk has moved.
    const { updatedProject, usageStale, refusal, folderLeftBehind } = await withContentWriteLock(id, async () => {
      // Checked again against the row as it is NOW. Adding a language takes this
      // section and records the code at its end, so the copy loaded before it can
      // still show a single-language site: changing the default then would leave
      // the new code as both the default and an additional language — a row no
      // save, removal or default change can get out of again.
      const current = projectRepo.getProjectById(id);
      const languageCheck = readLanguages(updates, current);
      if (languageCheck.error) return { refusal: languageCheck.error };
      const languageFields = languageCheck.value;

      // The folder as it is now too: a rename that went first has moved it, and
      // saving the name loaded before would point the project at a folder that is gone.
      const currentFolderName = current.folderName;
      const folderRename =
        requestedFolderName && requestedFolderName !== currentFolderName
          ? { from: currentFolderName, to: requestedFolderName }
          : null;

      if (siteIdentity !== undefined) {
        // Re-read the row HERE rather than comparing against the copy loaded before
        // the lock. A baseline read earlier can still show a logo that another save
        // has since removed and a delete has since acted on, which classifies the
        // path as "already present" and skips the check — the same race that was
        // fixed for pages and collection items.
        const baseline = projectRepo.getProjectById(id);
        // Checked against the folder the assets are STILL in — the rename below
        // has not run yet.
        await assertIntroducedMediaExists({
          assetStorage: req.adapters.assetStorage,
          scope: { projectId: id, folderName: currentFolderName },
          previousPaths: extractMediaPathsFromSiteIdentity(baseline?.siteIdentity),
          nextPaths: extractMediaPathsFromSiteIdentity(siteIdentity),
        });
      }

      // A folder rename is copy, then repoint the row, then remove the old folder
      // (copy + remove rather than rename, for Windows). Until the row names the
      // new folder, the old one is the project and the copy is disposable: this
      // request created the copy's folder, or it is refused before copying. Once
      // the row names the copy, the copy is the project and must never be removed;
      // an old folder that cannot be fully removed (a locked file) is reported,
      // like a deletion's leftover.
      const oldDir = folderRename ? getProjectDir(folderRename.from) : null;
      const newDir = folderRename ? getProjectDir(folderRename.to) : null;
      const discardCopy = async () => {
        try {
          await fs.remove(newDir);
        } catch (cleanupError) {
          console.warn(`[ProjectController] Failed to remove the unused copy ${newDir}: ${cleanupError.message}`);
        }
      };

      if (folderRename) {
        if (!(await claimProjectFolder(folderRename.to))) return { refusal: folderTakenMessage(folderRename.to) };
        try {
          await copyIntoClaimedFolder(oldDir, newDir);
        } catch (copyError) {
          await discardCopy();
          throw new Error(`Failed to rename project directory: ${copyError.message}`, { cause: copyError });
        }
      }

      let saved;
      try {
        saved = projectRepo.updateProject(id, {
          folderName: folderRename ? folderRename.to : currentFolderName,
          name: updates.name,
          description: updates.description,
          siteTitle: sanitizedSiteTitle,
          siteUrl: sanitizedSiteUrl,
          cleanUrls: updates.cleanUrls,
          siteIdentity,
          defaultLanguage: languageFields.defaultLanguage,
          languages: languageFields.languages,
          receiveThemeUpdates: updates.receiveThemeUpdates,
        });
      } catch (rowError) {
        if (folderRename) await discardCopy();
        throw rowError;
      }

      let folderLeftBehind = null;
      if (folderRename) {
        // The old folder may be given to another project, and this one may have
        // rendered from the new one before (renamed away and back).
        forgetProjectRenderCaches(oldDir);
        forgetProjectRenderCaches(newDir);
        // Windows can still hold handles from the copy for a moment.
        await new Promise((resolve) => setTimeout(resolve, 100));
        try {
          await fs.remove(oldDir);
        } catch (removeError) {
          console.warn(`[ProjectController] Could not fully remove the old folder ${oldDir}: ${removeError.message}`);
          folderLeftBehind = oldDir;
        }
      }

      if (siteIdentity === undefined) return { updatedProject: saved, usageStale: false, folderLeftBehind };

      try {
        await updateSiteIdentityMediaUsage(id, saved.siteIdentity);
        return { updatedProject: saved, usageStale: false, folderLeftBehind };
      } catch (error) {
        // The details ARE saved; only the derived usage rows are behind.
        console.warn(`[ProjectController] Failed to update business details media usage: ${error.message}`);
        return { updatedProject: saved, usageStale: true, folderLeftBehind };
      }
    });

    if (refusal) return res.status(400).json({ error: refusal });

    res.json({
      ...updatedProject,
      ...(usageStale && { warnings: [{ code: "MEDIA_USAGE_STALE", path: "site-identity" }] }),
      ...(folderLeftBehind && { folderLeftBehind }),
    });
  } catch (error) {
    if (error?.code === "MEDIA_REFERENCE_MISSING") {
      return res.status(error.statusCode).json({ error: "Missing media", message: error.message, code: error.code });
    }
    if (handleProjectResolutionError(res, error)) return;
    console.error("Error updating project:", error);
    res.status(500).json({ error: error.message || "Failed to update project" });
  }
}

/**
 * Deletes a project and its associated files including exports. A project
 * folder that cannot be fully removed is reported as `folderLeftBehind` rather
 * than failing the deletion, which has already happened.
 * @param {import('express').Request} req - Express request object with project ID in params
 * @param {import('express').Response} res - Express response object
 * @returns {Promise<void>}
 */
export async function deleteProject(req, res) {
  try {
    const { id } = req.params;
    const project = projectRepo.getProjectById(id);

    if (!project) {
      return res.status(404).json({ error: "Project not found" });
    }

    const { deleteProjectById } = await import("../services/projectService.js");
    const result = await deleteProjectById(id);
    if (!result) return res.status(404).json({ error: "Project not found" });

    res.json({
      success: true,
      message: result.folderLeftBehind
        ? `Project "${result.projectName}" was deleted, but some of its files could not be removed from ${result.folderLeftBehind}`
        : `Project "${result.projectName}" and all associated files have been deleted successfully`,
      activeProjectId: result.newActiveProjectId,
      folderLeftBehind: result.folderLeftBehind,
    });
  } catch (error) {
    if (handleProjectResolutionError(res, error)) return;
    console.error("Error deleting project:", error);
    res.status(500).json({ error: "Failed to delete project" });
  }
}

/**
 * Creates a duplicate of an existing project with a new unique name and folder.
 * @param {import('express').Request} req - Express request object with project ID in params
 * @param {import('express').Response} res - Express response object
 * @returns {Promise<void>}
 */
export async function duplicateProject(req, res) {
  try {
    const originalProjectId = req.params.id;

    if (!projectRepo.getProjectById(originalProjectId)) {
      return res.status(404).json({ error: "Project not found" });
    }

    // Copied in the original's content-write section, so the copy holds no half-made
    // save, and the original is read there: a rename that went first has moved its
    // folder, and the old folder name may belong to another project by now.
    const { newProject, newDir, media } = await withContentWriteLock(originalProjectId, async () => {
      const originalProject = projectRepo.getProjectById(originalProjectId);
      const newName = generateCopyName(originalProject.name, projectRepo.getAllProjects().map((p) => p.name));
      const newFolderName = await claimUniqueProjectFolder(newName);
      const newDir = getProjectDir(newFolderName);

      try {
        await copyIntoClaimedFolder(getProjectDir(originalProject.folderName), newDir);
        return {
          newDir,
          media: mediaRepo.getMediaFiles(originalProjectId),
          newProject: {
            ...originalProject,
            id: randomUUID(),
            folderName: newFolderName,
            slug: undefined,
            name: newName,
            receiveThemeUpdates: originalProject.receiveThemeUpdates || false,
            created: new Date().toISOString(),
            updated: new Date().toISOString(),
          },
        };
      } catch (copyError) {
        await discardHalfMadeProject(null, newDir);
        console.error(`[ProjectController] Duplication failed: ${copyError.message}`);
        throw new Error("The project could not be duplicated, so no copy was made.", { cause: copyError });
      }
    });

    try {
      // Not a warning. The copy regenerates every page, item and menu identity
      // and then re-points the links, menus, parents and translation groups that
      // named the old ones; a failure between those two halves leaves a project
      // whose references all name the ORIGINAL project's content, which renders
      // as a site that has lost its internal links. Nothing of the user's is
      // lost by removing a copy that was made seconds ago, so the copy goes and
      // they can try again.
      await remapDuplicatedProjectUuids(newProject.folderName);

      projectRepo.createProject(newProject);

      // The library is part of the project: a copy that silently has none would
      // show an empty Media page beside pages that still display the images.
      if (media.files?.length > 0) {
        // Regenerate media file IDs to avoid UNIQUE constraint conflicts
        for (const file of media.files) file.id = randomUUID();
        mediaRepo.writeMediaData(newProject.id, media);
      }
    } catch (error) {
      await discardHalfMadeProject(newProject.id, newDir);
      console.error(`[ProjectController] Duplication failed: ${error.message}`);
      throw new Error("The project could not be duplicated, so no copy was made.", { cause: error });
    }

    await refreshMediaUsageAfterStructuralChange(newProject.id, "project duplication");

    res.status(201).json(newProject);
  } catch (error) {
    if (error?.code === "PROJECT_NOT_FOUND") {
      return res.status(404).json({ error: "This project was deleted, so no copy was made." });
    }
    console.error("Error duplicating project:", error);
    res.status(500).json({ error: error.message || "Failed to duplicate project" });
  }
}

/**
 * Retrieves all available widget schemas for a project, including core and theme widgets.
 * @param {import('express').Request} req - Express request object with project ID in params
 * @param {import('express').Response} res - Express response object
 * @returns {Promise<void>}
 */
/**
 * Fill in every `defaultKey` with the theme's word for it, in the language the
 * editor is showing. Nothing is stored: this is a default like any other, and
 * an owner's own value still overrides it.
 */
async function withResolvedDefaults(schemas, req, res) {
  const names = (list) => Array.isArray(list) && list.some((setting) => setting?.defaultKey);
  const startingBlocksName = (list) => Array.isArray(list) && list.some((block) => block?.defaultKeys);
  const wanted = schemas.some(
    (s) =>
      names(s?.settings) ||
      (Array.isArray(s?.blocks) && s.blocks.some((b) => names(b?.settings))) ||
      startingBlocksName(s?.defaultBlocks),
  );
  if (!wanted) return schemas;

  const lang = requestLanguage(req, res);
  if (!lang) return null;

  const { defaultLanguage, languages } = lang;
  // Through the same adapter the schemas above came from, so both describe the
  // same project whatever root that adapter is rooted at.
  const strings = await loadSiteStrings(readerFor(req.adapters.storage, req.scope), [defaultLanguage, ...languages]);

  // As `resolvedDefault`, NOT as `default`: a `default` is copied into a new
  // widget's settings and saved, which would freeze one language's wording into
  // content and follow a page into its translations. The editor shows this and
  // stores nothing until the owner types.
  const fill = (list) =>
    !Array.isArray(list)
      ? list
      : list.map((setting) => {
          if (!setting?.defaultKey) return setting;
          const found = resolveSiteString(strings, setting.defaultKey, lang.language, defaultLanguage);
          return found === undefined ? setting : { ...setting, resolvedDefault: found };
        });

  // A starting block names its words itself, one key per setting, because the
  // blocks a widget opens with can differ while sharing one block schema.
  const fillStartingBlock = (block) => {
    if (!block?.defaultKeys) return block;
    const resolvedDefaults = {};
    for (const [settingId, key] of Object.entries(block.defaultKeys)) {
      const found = resolveSiteString(strings, key, lang.language, defaultLanguage);
      if (found !== undefined) resolvedDefaults[settingId] = found;
    }
    return Object.keys(resolvedDefaults).length ? { ...block, resolvedDefaults } : block;
  };

  return schemas.map((schema) => ({
    ...schema,
    settings: fill(schema.settings),
    ...(Array.isArray(schema.blocks)
      ? { blocks: schema.blocks.map((block) => ({ ...block, settings: fill(block?.settings) })) }
      : {}),
    ...(Array.isArray(schema.defaultBlocks) ? { defaultBlocks: schema.defaultBlocks.map(fillStartingBlock) } : {}),
  }));
}

export async function getProjectWidgets(req, res) {
  try {
    const { scope } = req;
    const { storage } = req.adapters;

    // Import core widgets controller
    const { getCoreWidgets } = await import("./coreWidgetsController.js");

    // Check if the theme opts out of core widgets. Read theme.json through the
    // storage adapter so this resolves the right project dir under any backend
    // (the OSS global dir, or hosted's per-user dir) — not a global DATA_DIR path.
    let includeCoreWidgets = true;
    try {
      const themeBuf = await storage.read(scope, "theme.json");
      if (themeBuf != null) {
        const themeJson = JSON.parse(themeBuf.toString("utf8"));
        if (themeJson.useCoreWidgets === false) {
          includeCoreWidgets = false;
        }
      }
    } catch (error) {
      console.warn(
        `[ProjectController] Failed to read theme.json, defaulting to core widgets=true. Error: ${error.message}`,
      );
      // If there's an error reading theme.json, default to including core widgets
    }

    // The storage adapter lists plain names (files, dirs, dotfiles alike) with
    // no type info, so probe each candidate for its schema.json before treating
    // it as a widget folder — mirroring listCollectionSchemas. This skips stray
    // entries (e.g. a macOS .DS_Store, which on some platforms throws ENOTDIR on
    // read) instead of letting processWidgetFolder log a spurious "Failed to
    // parse schema" warning, keeping that warning honest: it now fires only on a
    // genuinely malformed schema.json.
    async function widgetFoldersWithSchema(folderRelPaths) {
      const present = await Promise.all(
        folderRelPaths.map((relPath) => storage.exists(scope, `${relPath}/schema.json`)),
      );
      return folderRelPaths.filter((_, idx) => present[idx]);
    }

    // Helper: read one widget folder's schema.json (flagging a sibling
    // preview.png) via the storage adapter. Only ever called on entries that
    // passed the schema.json existence probe above, so a thrown error here means
    // a real malformed schema.json.
    async function processWidgetFolder(folderRelPath) {
      try {
        const buf = await storage.read(scope, `${folderRelPath}/schema.json`);
        if (buf == null) return null;
        const schema = dropNonText("widget", JSON.parse(buf.toString("utf8")));
        if (await storage.exists(scope, `${folderRelPath}/preview.png`)) {
          schema.hasPreview = true;
        }
        return schema;
      } catch (error) {
        console.warn(`[ProjectController] Failed to parse schema for widget at ${folderRelPath}: ${error.message}`);
        // Silently handle widget schema parsing errors
      }
      return null;
    }

    let allSchemas = [];

    // First, get core widgets if not opted out
    if (includeCoreWidgets) {
      try {
        const coreWidgets = await getCoreWidgets();
        allSchemas = allSchemas.concat(coreWidgets);
      } catch (error) {
        console.warn(`[ProjectController] Failed to load core widgets: ${error.message}`);
        // Silently handle core widgets loading errors
      }
    }

    // Theme widget folders (new structure: widgets/<name>/schema.json),
    // excluding the global/ subdir which is handled separately below.
    const widgetEntries = await storage.list(scope, "widgets");
    const widgetFolders = await widgetFoldersWithSchema(
      widgetEntries.filter((name) => name !== "global").map((name) => `widgets/${name}`),
    );
    allSchemas = allSchemas.concat(await Promise.all(widgetFolders.map(processWidgetFolder)));

    // Global widget folders (widgets/global/<name>/schema.json)
    const globalEntries = await storage.list(scope, "widgets/global");
    const globalFolders = await widgetFoldersWithSchema(
      globalEntries.map((name) => `widgets/global/${name}`),
    );
    allSchemas = allSchemas.concat(await Promise.all(globalFolders.map(processWidgetFolder)));

    // Filter out nulls (files without schemas or errors)
    const validSchemas = allSchemas.filter((schema) => schema !== null);

    // A `defaultKey` names one of the theme's own words, which only the render
    // knows how to read. The editor shows settings, not pages, so the value is
    // resolved here in the language being edited — otherwise a field whose
    // default comes from the theme looks empty while the canvas shows its text.
    const resolved = await withResolvedDefaults(validSchemas, req, res);
    // `requestLanguage` has already answered a bad language code.
    if (resolved === null) return;
    res.json(resolved);
  } catch (error) {
    // Broader catch for unexpected errors
    res.status(500).json({ error: `Failed to get project widgets: ${error.message}` });
  }
}

/**
 * Retrieves the icon set available for a project from its theme.
 * @param {import('express').Request} req - Express request object with project ID in params
 * @param {import('express').Response} res - Express response object
 * @returns {Promise<void>}
 */
export async function getProjectIcons(req, res) {
  try {
    const { scope } = req;
    const { storage } = req.adapters;

    // Read the icon set through the storage adapter so the project directory is
    // resolved scope-aware: OSS reads DATA_DIR/projects/<folder>/assets/icons.json
    // (unchanged), while hosted reads the per-user project dir. The previous
    // getProjectDir() built the OSS global path, which doesn't exist under
    // hosted's per-user storage — so the icon picker came up empty there.
    const content = await storage.read(scope, "assets/icons.json");
    if (content == null) {
      // No icon set for this project — return the empty structure.
      return res.json({ icons: {} });
    }
    // Full icons object (prefix + icons map).
    res.json(JSON.parse(content.toString("utf8")));
  } catch (error) {
    console.error("Error getting project icons:", error);
    res.status(500).json({ error: "Failed to get project icons" });
  }
}

/**
 * Exports a project as a downloadable ZIP archive including all files and metadata.
 * @param {import('express').Request} req - Express request object with project ID in params
 * @param {import('express').Response} res - Express response object (streams ZIP)
 * @returns {Promise<void>}
 */
export async function exportProject(req, res) {
  try {
    const { projectId } = req.params;
    const project = projectRepo.getProjectById(projectId);

    if (!project) {
      return res.status(404).json({ error: "Project not found" });
    }

    const projectFolderName = project.folderName;
    const projectDir = getProjectDir(projectFolderName);

    if (!(await fs.pathExists(projectDir))) {
      return res.status(404).json({ error: "Project directory not found" });
    }

    // Get app version for manifest
    const PACKAGE_JSON_PATH = path.join(APP_ROOT, "package.json");
    let appVersion = "unknown";
    try {
      const packageJson = await fs.readJson(PACKAGE_JSON_PATH);
      appVersion = packageJson?.version || "unknown";
    } catch (error) {
      console.warn("Could not read package.json version:", error.message);
    }

    // Create export manifest
    const manifest = {
      formatVersion: BACKUP_FORMAT_VERSION,
      exportedAt: new Date().toISOString(),
      widgetizerVersion: appVersion,
      project: {
        name: project.name,
        description: project.description || "",
        siteTitle: project.siteTitle || "",
        theme: project.theme,
        themeVersion: project.themeVersion || null,
        receiveThemeUpdates: project.receiveThemeUpdates || false,
        preset: project.preset || null,
        siteUrl: project.siteUrl || "",
        cleanUrls: project.cleanUrls || false,
        siteIdentity: project.siteIdentity || {},
        defaultLanguage: project.defaultLanguage || DEFAULT_LANGUAGE,
        languages: project.languages || [],
        // Optional provenance: when the theme was last updated, and to what.
        // A backup written before these were carried simply has neither, and
        // imports without them.
        lastThemeUpdateAt: project.lastThemeUpdateAt || null,
        lastThemeUpdateVersion: project.lastThemeUpdateVersion || null,
        created: project.created,
        updated: project.updated,
      },
    };

    // Media metadata is read BEFORE the response starts streaming. It is part of
    // the backup, not a nicety, so a read failure has to be answerable with a
    // status code — once the ZIP starts streaming, a failure can only cut the
    // download off.
    let mediaData;
    try {
      mediaData = mediaRepo.getMediaFiles(project.id);
    } catch (mediaError) {
      return res.status(500).json({
        error: `Could not read the media library for this project, so the backup would be incomplete: ${mediaError.message}`,
      });
    }

    // Generate filename. sanitizeSlug transliterates non-Latin names (e.g. Greek) instead of
    // rewriting every character to a dash the way a raw [^a-z0-9] strip would.
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, -5);
    const safeName = sanitizeSlug(project.name, "site");
    const zipFilename = `${safeName}-export-${timestamp}.zip`;

    // Set response headers
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${zipFilename}"`);

    // Add all project files recursively
    // Exclude system files and directories
    const excludePatterns = [/^\./, /node_modules/, /\.git/];
    // `uploads/media.json` is never taken from disk. Metadata lives in SQLite
    // and is appended below under this exact name; archiving the file too would
    // put two entries with one name in the ZIP, and an extractor keeps the
    // first — so a leftover file (a project older than the move to SQLite, or a
    // restore that failed and left its copy behind) would silently become the
    // restored library. Excluded even when the live library is empty, so
    // "this project has no media" restores as no media.
    const MEDIA_METADATA_ENTRY = "uploads/media.json";
    // The manifest too: a theme made from an unpacked backup can carry one, and
    // copies it into every project created from it. In any letter case, as an
    // import refuses two names that differ only in that.
    const MANIFEST_ENTRY = "project-export.json";
    const shouldExclude = (filePath) => {
      const relativePath = path.relative(projectDir, filePath);
      const entryName = relativePath.split(path.sep).join("/").toLowerCase();
      if (entryName === MEDIA_METADATA_ENTRY || entryName === MANIFEST_ENTRY) return true;
      return excludePatterns.some((pattern) => pattern.test(relativePath));
    };

    async function* projectFiles(dir) {
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        if (shouldExclude(fullPath)) continue;

        if (entry.isDirectory()) {
          yield* projectFiles(fullPath);
        } else if (entry.isFile()) {
          yield {
            name: path.relative(projectDir, fullPath),
            stats: await fs.stat(fullPath),
            open: () => fs.createReadStream(fullPath),
          };
        }
      }
    }

    async function* backupEntries() {
      yield { name: MANIFEST_ENTRY, content: JSON.stringify(manifest, null, 2) };
      yield* projectFiles(projectDir);
      // Serialize media metadata from SQLite into the ZIP. Written even when the
      // library is empty: the entry's presence is what tells a restore that this
      // backup describes the library, rather than leaving it to guess.
      yield { name: MEDIA_METADATA_ENTRY, content: JSON.stringify({ files: mediaData.files || [] }, null, 2) };
    }

    await streamZipToResponse(res, backupEntries());
  } catch (error) {
    console.error("Error exporting project:", error);
    if (!res.headersSent && !res.destroyed) {
      res.status(500).json({ error: error.message || "Failed to export project" });
    }
  }
}

function isZipFile(file) {
  return ZIP_MIME_TYPES.includes(file.mimetype) || file.originalname.endsWith(".zip");
}

const UPLOAD_TEMP_DIR = path.join(DATA_DIR, "temp");

/**
 * Read the max upload size from app settings (shared by project import + theme upload).
 * Falls back to 500 MB when the setting is unavailable.
 * @returns {Promise<number>} size limit in megabytes
 */
export async function getMaxUploadSizeMB() {
  try {
    const settings = await readAppSettingsFile();
    return settings.export?.maxImportSizeMB || 500;
  } catch {
    return 500;
  }
}

/**
 * Express middleware that configures multer for project ZIP import,
 * reading the max size from app settings. Files are written to disk
 * (data/temp/) instead of buffered in memory.
 */
export async function handleImportUpload(req, res, next) {
  try {
    const maxSizeMB = await getMaxUploadSizeMB();
    await fs.ensureDir(UPLOAD_TEMP_DIR);

    const upload = multer({
      dest: UPLOAD_TEMP_DIR,
      limits: { fileSize: maxSizeMB * 1024 * 1024 },
      fileFilter: (_req, file, cb) => {
        if (isZipFile(file)) {
          cb(null, true);
        } else {
          cb(new Error("Only ZIP files are allowed"), false);
        }
      },
    });

    upload.single("projectZip")(req, res, async (err) => {
      if (!err) return next();

      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(400).json({
          error: `File size exceeds the maximum allowed size of ${maxSizeMB}MB. Please reduce the project size or increase the limit in Settings.`,
        });
      }
      return res.status(400).json({ error: err.message || "File upload error" });
    });
  } catch {
    return res.status(500).json({ error: "Failed to configure file upload" });
  }
}

/** A backup refused for what it contains, after it was unpacked. */
class BackupRefusedError extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 400;
  }
}

const BACKUP_FORMAT_VERSION = "1.1";

/**
 * Why this version cannot read a backup's format, or null. A newer format is
 * refused even for a minor step: what it added would be dropped without a word.
 * Backups from before the field existed carry none and import as always.
 * @returns {string|null} the whole user-facing error
 */
function backupFormatProblem(manifest) {
  const version = manifest?.formatVersion;
  if (version === undefined) return null;
  const match = typeof version === "string" ? /^(\d+)\.(\d+)$/.exec(version) : null;
  if (!match) return refusedBackupMessage(`its format version ${JSON.stringify(version)} is not a version number.`);
  const [major, minor] = BACKUP_FORMAT_VERSION.split(".").map(Number);
  const [theirMajor, theirMinor] = [Number(match[1]), Number(match[2])];
  if (theirMajor < major || (theirMajor === major && theirMinor <= minor)) return null;
  const maker = manifest.widgetizerVersion;
  const madeBy = typeof maker === "string" && /^\d+\.\d+\.\d+$/.test(maker) ? ` (${maker})` : "";
  return `This backup was made by a newer version of Widgetizer${madeBy} and uses a backup format this version cannot read. The project was not imported, so nothing has changed and your backup file is untouched. Update Widgetizer to import it.`;
}

function refusedBackupMessage(problem) {
  return `This backup cannot be imported: ${problem} A backup made by Widgetizer never contains this, so the file may have been changed. The project was not imported.`;
}

/**
 * A yes/no setting from a backup: a boolean, or the 0/1 a database column holds
 * when a writer passes it through unconverted. Null for anything else.
 */
function importedFlag(value) {
  if (typeof value === "boolean") return value;
  if (value === 0 || value === 1) return value === 1;
  return null;
}

/**
 * Why a backup's project details cannot be imported, or null.
 * @param {object} project - `manifest.project`
 * @returns {string|null}
 */
function importManifestProblem(project) {
  if (!isSafePathSegment(project.theme)) return `its theme name ${JSON.stringify(project.theme)} is not a valid theme folder name.`;
  if (project.preset != null && project.preset !== "" && !isSafePathSegment(project.preset)) {
    return `its preset name ${JSON.stringify(project.preset)} is not a valid preset folder name.`;
  }
  if (typeof project.name !== "string") return "its project name is not text.";
  for (const field of ["description", "siteTitle", "siteUrl"]) {
    if (!isOptionalString(project[field])) return `its ${field} is not text.`;
  }
  // An unusable Site Address is not refused: projects saved before the address
  // was checked can still hold one, and every use of it already ignores a value
  // it cannot parse (no full URLs, no sitemap) while export warns about it.
  for (const field of ["receiveThemeUpdates", "cleanUrls"]) {
    if (project[field] != null && importedFlag(project[field]) === null) return `its ${field} setting is not true or false.`;
  }
  return null;
}

/**
 * Why an unpacked backup's content cannot be imported, or null: its media
 * library's paths and translation languages, readable content JSON, and item slugs.
 * @param {string} dir - the unpacked backup
 * @param {string[]} languages - the project's languages other than the default
 */
async function backupContentProblem(dir, languages) {
  const mediaJsonPath = path.join(dir, "uploads", "media.json");
  if (await fs.pathExists(mediaJsonPath)) {
    let mediaData = null;
    try {
      mediaData = await fs.readJson(mediaJsonPath);
    } catch {
      // An unreadable library is refused further on, with its own message.
    }
    const problem = mediaLibraryProblem(mediaData, languages);
    if (problem) return problem;
  }
  return contentFilesProblem(dir);
}

/**
 * Imports a project from an uploaded ZIP archive.
 * Validates the archive structure and content before import. The theme need not
 * be installed: the backup holds the project's own copy, and only theme updates
 * need the installed one.
 * @param {import('express').Request} req - Express request object with ZIP file in req.file
 * @param {import('express').Response} res - Express response object
 * @returns {Promise<void>}
 */
export async function importProject(req, res) {
  const uploadedFilePath = req.file?.path;
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No ZIP file uploaded" });
    }

    // Check file size against app settings (backup check)
    const maxSizeMB = await getMaxUploadSizeMB();
    const maxSizeBytes = maxSizeMB * 1024 * 1024;

    if (req.file.size > maxSizeBytes) {
      return res.status(400).json({
        error: `File size (${(req.file.size / 1024 / 1024).toFixed(2)}MB) exceeds the maximum allowed size of ${maxSizeMB}MB. Please reduce the project size or increase the limit in Settings.`,
      });
    }

    let zip;
    try {
      zip = await openZip(uploadedFilePath, { projectBackup: true });
    } catch (error) {
      // A backup made before media metadata became SQLite-only can carry two
      // entries named `uploads/media.json`: the file that was on disk and the
      // serialized library. They describe different libraries and nothing says
      // which is current, so the import refuses rather than picking one. (Which
      // name repeats isn't known reliably, so the message covers that case.)
      if (error instanceof DuplicateZipEntryError) {
        return res.status(400).json({
          error:
            "This backup holds more than one file under the same name, so there is no way to tell which one is current. Backups made by older versions can carry two media libraries (two copies of uploads/media.json). Re-export the project with this version and import that backup instead.",
        });
      }
      return res.status(400).json({ error: error.message });
    }
    // The unpacking budget is measured against the file as it is on disk.
    const zipSize = (await fs.stat(uploadedFilePath)).size;

    // Safety: validate ZIP paths (prevent path traversal)
    for (const entry of zip.getEntries()) {
      const normalized = path.normalize(entry.entryName);
      if (normalized.startsWith("..") || path.isAbsolute(normalized)) {
        return res.status(400).json({ error: `ZIP contains unsafe path: ${entry.entryName}` });
      }
    }

    const zipEntries = zip.getEntries();

    if (zipEntries.length === 0) {
      return res.status(400).json({ error: "Uploaded ZIP file is empty" });
    }

    // Find and validate manifest
    const manifestEntry = zipEntries.find((entry) => entry.entryName === "project-export.json");
    if (!manifestEntry) {
      return res.status(400).json({ error: "Invalid project export: missing project-export.json manifest" });
    }

    let manifest;
    try {
      const manifestContent = (await readZipEntry(manifestEntry, zipSize)).toString("utf8");
      manifest = JSON.parse(manifestContent);
    } catch (error) {
      if (error instanceof UnsafeZipError) return res.status(400).json({ error: error.message });
      return res.status(400).json({ error: "Invalid project export: corrupted manifest file" });
    }

    const formatProblem = backupFormatProblem(manifest);
    if (formatProblem) return res.status(400).json({ error: formatProblem });

    // Validate manifest structure
    if (!manifest.project || !manifest.project.name || !manifest.project.theme) {
      return res.status(400).json({ error: "Invalid project export: incomplete manifest" });
    }

    // Language metadata is validated before a name, a folder or a row exists.
    // A backup whose languages this version cannot read describes a site it
    // cannot hold: importing it anyway would put the project's other-language
    // pages, menus and items on disk with nothing listing them, which reads as
    // a successful restore of a site that has quietly lost part of itself.
    // A backup with no language fields at all is a single-language project from
    // before languages existed, and imports on the ordinary defaults.
    const languageCheck = readLanguages(manifest.project, null, { seeded: true });
    if (languageCheck.error) {
      return res.status(400).json({
        error: `This backup uses a language this version of Widgetizer cannot work with: ${languageCheck.error} The project was not imported, so nothing has changed and your backup file is untouched. Open it with a newer version of Widgetizer.`,
      });
    }

    // The project details a backup carries are held to what the app itself
    // writes. The theme and preset name folders; the rest becomes the project row.
    const manifestProblem = importManifestProblem(manifest.project);
    if (manifestProblem) return res.status(400).json({ error: refusedBackupMessage(manifestProblem) });

    // Resolve a unique name + folder pair using the same scheme as createProject.
    // If a project with the same name already exists, the imported one becomes
    // "X (Copy)" / "X (Copy N)" so the project switcher stays unambiguous.
    // Stripped of markup as the create form's name is.
    const importedName = stripHtmlToText(manifest.project.name.trim());
    if (!importedName) return res.status(400).json({ error: refusedBackupMessage("its project name is empty.") });
    const { name: resolvedName, folder: folderName } = await resolveProjectIdentity(importedName);
    const projectDir = getProjectDir(folderName);

    // Temporary extraction directory, this import's own
    const tempDir = path.join(DATA_DIR, "temp", `import-${randomUUID()}`);

    let newProject = null;
    try {
      await fs.ensureDir(tempDir);

      // Extract ZIP to temporary directory. Top-level dot entries are working
      // files (a theme update's `.theme-update-backup`, its staging folder) that
      // a backup never contains — export leaves every one of them out — and a
      // planted one would be acted on by the next theme update.
      await extractZipSafely(zip, zipSize, tempDir, {
        skip: (entryName) => entryName.split("/")[0].startsWith("."),
        projectBackup: true,
      });

      // Validate extracted structure
      const extractedManifestPath = path.join(tempDir, "project-export.json");
      if (!(await fs.pathExists(extractedManifestPath))) {
        throw new Error("Manifest not found in extracted files");
      }

      // Determine themeVersion: prefer manifest, fallback to project's theme.json
      let themeVersion = manifest.project.themeVersion || null;
      if (!themeVersion) {
        // Fallback for older exports: read from project's theme.json
        const projectThemeJsonPath = path.join(tempDir, "theme.json");
        try {
          if (await fs.pathExists(projectThemeJsonPath)) {
            const projectThemeJson = await fs.readJson(projectThemeJsonPath);
            themeVersion = projectThemeJson.version || null;
          }
        } catch (err) {
          console.warn("Could not read theme.json for version fallback:", err.message);
        }
      }

      const importedLanguages = languageCheck.value ?? {};

      // Create new project object (DB insert happens later, after directory setup)
      newProject = {
        id: randomUUID(),
        folderName,
        name: resolvedName,
        description: sanitizeOptionalText(manifest.project.description) || "",
        siteTitle: sanitizeOptionalText(manifest.project.siteTitle) || "",
        theme: manifest.project.theme,
        themeVersion,
        receiveThemeUpdates: importedFlag(manifest.project.receiveThemeUpdates) ?? false,
        preset: manifest.project.preset || null,
        siteUrl: manifest.project.siteUrl || "",
        cleanUrls: importedFlag(manifest.project.cleanUrls) ?? false,
        siteIdentity: readSiteIdentity(manifest.project.siteIdentity).value,
        // An export from another install can carry anything; fall back to a
        // single-language project rather than importing an unusable code.
        defaultLanguage: importedLanguages.defaultLanguage ?? DEFAULT_LANGUAGE,
        languages: importedLanguages.languages ?? [],
        lastThemeUpdateAt: manifest.project.lastThemeUpdateAt || null,
        lastThemeUpdateVersion: manifest.project.lastThemeUpdateVersion || null,
        created: new Date().toISOString(),
        updated: new Date().toISOString(),
      };

      // What the backup names inside its files, checked before any of it is
      // copied into the new project.
      const contentProblem = await backupContentProblem(tempDir, importedLanguages.languages ?? []);
      if (contentProblem) throw new BackupRefusedError(refusedBackupMessage(contentProblem));

      // Copy all files from temp directory to project directory (excluding manifest)
      const entries = await fs.readdir(tempDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name === "project-export.json") continue; // Skip manifest

        const sourcePath = path.join(tempDir, entry.name);
        const targetPath = path.join(projectDir, entry.name);

        // The project's folder can have a longer name than the one just unpacked into.
        await fs.copy(sourcePath, targetPath).catch(refuseLongName);
      }

      // Verify that files were actually copied
      const copiedEntries = await fs.readdir(projectDir);
      if (copiedEntries.length === 0) {
        throw new Error("No files were copied to project directory");
      }

      // Only add project to DB AFTER successful file copy
      projectRepo.createProject(newProject);

      // Restore media metadata from the exported media.json into SQLite
      // The media library is part of the project, so a restore that cannot read
      // or write it fails the import rather than reporting a success that has
      // quietly lost the library. The outer handler removes the row and the
      // directory, so a refusal leaves nothing behind to clean up by hand.
      const mediaJsonPath = path.join(projectDir, "uploads", "media.json");
      if (await fs.pathExists(mediaJsonPath)) {
        let mediaData;
        try {
          mediaData = await fs.readJson(mediaJsonPath);
        } catch (mediaError) {
          throw new Error(`This backup's media library could not be read (uploads/media.json): ${mediaError.message}`, { cause: mediaError });
        }
        // A library with no files is a project that has none, and restores as
        // none. A file that parses but is not a library at all — `{}`, or a
        // `files` that is not a list — is not that: reading it as empty would
        // report a restored project whose media the backup may well have held.
        if (!mediaData || typeof mediaData !== "object" || !Array.isArray(mediaData.files)) {
          throw new Error(
            "This backup's media library is not in a form this version can read (uploads/media.json has no list of files). The project was not imported.",
          );
        }
        try {
          if (mediaData.files.length > 0) {
            // Regenerate media file IDs to avoid UNIQUE constraint conflicts
            // (the original project may still exist in the database)
            for (const file of mediaData.files) {
              file.id = randomUUID();
            }
            mediaRepo.writeMediaData(newProject.id, mediaData);
          }
        } catch (mediaError) {
          throw new Error(`This backup's media library could not be restored: ${mediaError.message}`, { cause: mediaError });
        }
        // Only now: the file is the restore's input, and deleting it after a
        // failure would turn a recoverable one into a silent loss.
        await fs.remove(mediaJsonPath);
      }

      await refreshMediaUsageAfterStructuralChange(newProject.id, "project import");

      // Clean up the extraction directory; the uploaded ZIP is removed in the
      // `finally` below, which every exit passes through.
      await fs.remove(tempDir);

      res.status(201).json({
        ...newProject,
        importedFrom: manifest.exportedAt,
        widgetizerVersion: manifest.widgetizerVersion,
      });
    } catch (error) {
      // Clean up on error - remove project from DB if it was added
      if (newProject) {
        try {
          projectRepo.deleteProject(newProject.id);
        } catch (cleanupError) {
          console.warn("Failed to remove project from DB after error:", cleanupError);
        }
      }

      // Clean up directories
      try {
        if (await fs.pathExists(tempDir)) {
          await fs.remove(tempDir);
        }
        if (projectDir && (await fs.pathExists(projectDir))) {
          await fs.remove(projectDir);
        }
      } catch (cleanupError) {
        console.warn("Failed to clean up directories after import error:", cleanupError);
      }
      throw error;
    }
  } catch (error) {
    // A refused backup is the file's problem, not the server's.
    if (error.statusCode === 400) return res.status(400).json({ error: error.message });
    console.error("Error importing project:", error);
    res.status(500).json({ error: error.message || "Failed to import project" });
  } finally {
    // The server's own copy of the upload, not the user's backup file. Every
    // refusal above returns early, so removing it anywhere but here leaves one
    // behind for each rejected import — and this handler has several reasons to
    // refuse before it reaches the work.
    if (uploadedFilePath) await fs.remove(uploadedFilePath).catch(() => {});
  }
}

// ============================================================================
// Theme Update API Handlers
// ============================================================================

/**
 * Checks if a theme update is available for a project.
 * @param {import('express').Request} req - Express request object with project ID in params
 * @param {import('express').Response} res - Express response object
 * @returns {Promise<void>}
 */
export async function getThemeUpdateStatus(req, res) {
  try {
    const { id } = req.params;
    const { checkForUpdates } = await import("../services/themeUpdateService.js");
    const status = await checkForUpdates(id);
    res.json(status);
  } catch (error) {
    console.error("Error checking theme update status:", error);
    if (error.message.includes("not found")) {
      return res.status(404).json({ error: error.message });
    }
    res.status(500).json({ error: error.message || "Failed to check theme update status" });
  }
}

/**
 * Toggles the theme update preference for a project.
 * @param {import('express').Request} req - Express request object with project ID in params and enabled flag in body
 * @param {import('express').Response} res - Express response object
 * @returns {Promise<void>}
 */
export async function toggleProjectThemeUpdates(req, res) {
  try {
    const { id } = req.params;
    const { enabled } = req.body;

    if (typeof enabled !== "boolean") {
      return res.status(400).json({ error: "enabled must be a boolean." });
    }

    const { toggleThemeUpdates } = await import("../services/themeUpdateService.js");
    const result = await toggleThemeUpdates(id, enabled);
    res.json(result);
  } catch (error) {
    console.error("Error toggling theme updates:", error);
    if (error.message.includes("not found")) {
      return res.status(404).json({ error: error.message });
    }
    res.status(500).json({ error: error.message || "Failed to toggle theme updates" });
  }
}

/**
 * Applies available theme updates to a project.
 * @param {import('express').Request} req - Express request object with project ID in params
 * @param {import('express').Response} res - Express response object
 * @returns {Promise<void>}
 */
export async function applyProjectThemeUpdate(req, res) {
  try {
    const { id } = req.params;
    const { applyThemeUpdate } = await import("../services/themeUpdateService.js");
    const result = await applyThemeUpdate(id);
    res.json(result);
  } catch (error) {
    console.error("Error applying theme update:", error);
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    if (error.message.includes("not found")) {
      return res.status(404).json({ error: error.message });
    }
    res.status(500).json({ error: error.message || "Failed to apply theme update" });
  }
}
