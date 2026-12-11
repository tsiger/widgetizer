// Dir-explicit project-content readers.
//
// Pure FS transforms over a caller-supplied project working directory: no
// DATA_DIR reach-through, no SQLite, no scope, no permanence assumption — the
// caller owns where the directory comes from and how long it lives (the
// working-directory contract). These are the OSS-internal counterparts of the
// request-boundary StorageAdapter reads: the scope-free render path (engine
// deps, preview/export) reads content through these; the API boundary reads the
// same files per-key through the adapter.
//
// Behaviour mirrors the folderName-based readers they replace — listProjectPagesData
// / readGlobalWidgetData in pageController, and the read half of readProjectThemeData
// in themeController — minus the config.getProjectDir(folderName) reach-through.
import fs from "fs-extra";
import path from "node:path";
import { LANGUAGE_CODE_RE } from "@widgetizer/core/languages";
import { areaKey, globalKey, resolveLanguage } from "@widgetizer/core/contentAddress";
import { readAreaDeclarations } from "@widgetizer/core/sharedAreas";

/** A file's path relative to the project, forward-slashed: what an owner can be shown. */
function relativeKey(projectDir, filePath) {
  return path.relative(projectDir, filePath).split(path.sep).join("/");
}

/**
 * Lists and parses every publishable page in `<projectDir>/pages`: the root
 * folder and every language folder beside `global/`. The language is derived
 * from the folder, never read from the file, and stamped resolved.
 * @param {string} projectDir - Absolute path to the project working directory.
 * @param {{ defaultLanguage?: string, unreadable?: string[] }} [project] - `unreadable`
 *   collects the path, relative to the project, of every file that was skipped
 *   because it could not be read or parsed. A site build refuses to go on with
 *   any; a listing for the editor shows the rest.
 * @returns {Promise<Array<object>>} Parsed page objects, each with `id` set from
 *   its filename and `language`. Returns [] when the pages directory does not
 *   exist; skips files that fail to read/parse.
 * @throws {Error} If the pages directory exists but cannot be read.
 */
export async function listPagesFromDir(projectDir, { defaultLanguage, unreadable } = {}) {
  const pagesDir = path.join(projectDir, "pages");
  try {
    if (!(await fs.pathExists(pagesDir))) {
      return []; // No pages directory yet — same empty-list contract as before.
    }
    const rootEntries = await fs.readdir(pagesDir, { withFileTypes: true });
    const folders = [
      { language: resolveLanguage("", defaultLanguage), dir: pagesDir },
      ...rootEntries
        .filter((entry) => entry.isDirectory() && LANGUAGE_CODE_RE.test(entry.name))
        .map((entry) => ({ language: entry.name, dir: path.join(pagesDir, entry.name) })),
    ];

    const pagesData = [];
    for (const { language, dir } of folders) {
      // withFileTypes so the `global/` subdir (and any other dirs) drop out via isFile().
      const allEntries = dir === pagesDir ? rootEntries : await fs.readdir(dir, { withFileTypes: true });
      // A dot-file is no page: "._about.json" is macOS metadata left by a copy
      // through a USB stick, network share or zip.
      const pageFiles = allEntries.filter((entry) => entry.isFile() && entry.name.endsWith(".json") && !entry.name.startsWith("."));
      const loaded = await Promise.all(
        pageFiles.map(async (fileEntry) => {
          const pageId = fileEntry.name.replace(".json", "");
          const pagePath = path.join(dir, fileEntry.name);
          try {
            const pageContent = await fs.readFile(pagePath, "utf8");
            const parsedData = JSON.parse(pageContent);
            // id is authoritative from the filename, overriding any stale id in the file.
            return { ...parsedData, id: pageId, language };
          } catch (readError) {
            console.error(`Error reading or parsing page file ${pagePath}:`, readError);
            unreadable?.push(relativeKey(projectDir, pagePath));
            return null; // Skip a single unreadable/unparseable page, keep the rest.
          }
        }),
      );
      pagesData.push(...loaded.filter((page) => page !== null));
    }

    return pagesData;
  } catch (error) {
    console.error(`Error listing pages data in ${pagesDir}:`, error);
    throw new Error(`Failed to list pages data in ${pagesDir}: ${error.message}`, { cause: error });
  }
}

/**
 * Reads a global widget (header/footer) JSON from `<projectDir>/pages/global`,
 * or the language's own `pages/<lang>/global`.
 * @param {string} projectDir - Absolute path to the project working directory.
 * @param {'header'|'footer'} widgetType
 * @param {{ language?: string, defaultLanguage?: string }} [lang]
 * @param {{ unreadable?: string[] }} [options] - Collects the file's path when it
 *   exists but could not be read or parsed, which the null answer alone can't tell
 *   from a missing file.
 * @returns {Promise<object|null>} Parsed widget data with `type` injected, or null
 *   for an invalid type, a missing file, or a read/parse error.
 */
export async function readGlobalWidgetFromDir(projectDir, widgetType, lang, { unreadable } = {}) {
  if (widgetType !== "header" && widgetType !== "footer") {
    console.error(`Invalid global widget type requested: ${widgetType}`);
    return null;
  }
  const globalWidgetPath = path.join(projectDir, ...globalKey(widgetType, lang).split("/"));
  try {
    if (!(await fs.pathExists(globalWidgetPath))) {
      return null;
    }
    const widgetContent = await fs.readFile(globalWidgetPath, "utf-8");
    const widgetData = JSON.parse(widgetContent);
    widgetData.type = widgetType; // Make the type explicit even if absent in the file.
    return widgetData;
  } catch (error) {
    console.error(`Error reading global widget data (${widgetType}) in ${projectDir}:`, error);
    unreadable?.push(relativeKey(projectDir, globalWidgetPath));
    return null;
  }
}

/**
 * The content of every shared area the project's theme declares, for one language,
 * as the layout renders it. A declared area never saved is empty. One that cannot be
 * read is left out (and logged), like an unreadable header: a preview shows nothing
 * for it, a site build refuses the site, and the save path refuses to overwrite it.
 * @param {string} projectDir - Absolute path to the project working directory.
 * @param {{ language?: string, defaultLanguage?: string }} [lang]
 * @param {{ unreadable?: string[] }} [options] - Collects the path of every area left out.
 * @returns {Promise<Record<string, { widgets: object, widgetsOrder: string[] }>>}
 */
export async function readAreasFromDir(projectDir, lang, { unreadable } = {}) {
  let themeJson;
  try {
    themeJson = await fs.readJson(path.join(projectDir, "theme.json"));
  } catch {
    return {};
  }
  const areas = {};
  for (const { id } of readAreaDeclarations(themeJson).areas) {
    const file = path.join(projectDir, ...areaKey(id, lang).split("/"));
    try {
      if (!(await fs.pathExists(file))) {
        areas[id] = { widgets: {}, widgetsOrder: [] };
        continue;
      }
      const data = await fs.readJson(file);
      const widgets = data?.widgets && typeof data.widgets === "object" ? data.widgets : {};
      areas[id] = { widgets, widgetsOrder: Array.isArray(data?.widgetsOrder) ? data.widgetsOrder : Object.keys(widgets) };
    } catch (error) {
      console.error(`Error reading shared area ${id} in ${projectDir}:`, error.message);
      unreadable?.push(relativeKey(projectDir, file));
    }
  }
  return areas;
}

/**
 * Reads and parses `<projectDir>/theme.json`. Strict by design: throws when the
 * file is missing so the render path surfaces a corrupt/absent theme rather than
 * silently masking it.
 * @param {string} projectDir - Absolute path to the project working directory.
 * @returns {Promise<object>} The parsed theme settings object.
 * @throws {Error} If theme.json does not exist or cannot be read/parsed.
 */
export async function readThemeDataFromDir(projectDir) {
  const themeFile = path.join(projectDir, "theme.json");
  try {
    await fs.access(themeFile);
    const themeDataStr = await fs.readFile(themeFile, "utf8");
    return JSON.parse(themeDataStr);
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new Error(`Theme settings file not found at ${themeFile}.`, { cause: error });
    }
    throw new Error(`Failed to read or parse theme settings at ${themeFile}: ${error.message}`, { cause: error });
  }
}
