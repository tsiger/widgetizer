// Thin OSS-shell adapter over the pure @widgetizer/render-engine.
//
// The engine takes a resolved per-project `deps` bag and never resolves
// projects, touches SQLite, or constructs absolute data paths itself. This
// wrapper preserves the historical `(projectId, ...)` call signatures used
// throughout the OSS controllers and tests: it resolves the project's folder
// (the project-resolution error boundary lives here, matching pre-carve-out
// behavior), builds the deps bag from config + repos + services, and delegates.
//
// Collections: the engine exposes the `| collection` filter but cannot read
// items itself (it imports no backend code and touches no storage). When the
// caller passes `collectionDeps` ({ storage, scope }) — the preview/export route
// handlers already have both — this wrapper adds a scope-aware
// `buildCollectionItemsLoader` factory + `getCollectionSchemas` to the deps bag.
// The factory closes over the storage adapter + scope, so collection reads go
// through the SAME adapter the API path uses (tenant-isolated), and hosted gets
// the symmetric wiring in `buildCloudRenderDeps`. Omitting `collectionDeps`
// leaves the filter returning [] — unchanged behaviour for callers that never
// deal with collections.
import {
  renderWidget as engineRenderWidget,
  renderPageLayout as engineRenderPageLayout,
  renderSharedAreas as engineRenderSharedAreas,
  renderCollectionItemPage as engineRenderCollectionItemPage,
  renderEnqueuedAssetTags,
  widgetSupportsTransparentHeader as engineWidgetSupportsTransparentHeader,
  planPagination as enginePlanPagination,
  schemaHasMenuSetting,
} from "@widgetizer/render-engine";

import { schemaHasRichtextSetting } from "@widgetizer/core/richtextLinks";
import { itemHref } from "@widgetizer/core/internalHref";
import fs from "fs-extra";
import path from "node:path";
import { getProjectDir, CORE_WIDGETS_DIR, CORE_SNIPPETS_DIR } from "../config.js";
import { readMediaFile } from "./mediaService.js";
import * as projectRepo from "../db/repositories/projectRepository.js";
import { listPagesFromDir } from "../utils/projectContentFs.js";
import { preprocessThemeSettings } from "../utils/themeHelpers.js";
import { buildRuntimeSiteIcons } from "../utils/siteIconHelpers.js";
import { getProjectFolderName } from "../utils/projectHelpers.js";
import { projectLanguages, projectLanguageContexts } from "../utils/contentLanguage.js";
import { sanitizeWidgetData } from "./sanitizationService.js";
import { loadSiteStrings, readerFor } from "./siteStringsService.js";
import {
  listCollectionSchemas,
  createCollectionReader,
  loadCollectionItemsByUuid,
  prepareCollectionItemForRender,
  buildCollectionItemPageData,
} from "./collectionService.js";

/** True when a schema declares at least one `link`-type setting. */
function schemaHasLinkSetting(schema) {
  return Array.isArray(schema?.settings) && schema.settings.some((s) => s.type === "link");
}

/**
 * Build the per-render `getCollectionItems` loader for the `| collection` filter.
 * Closes over the storage adapter + scope (so reads are tenant-isolated through
 * the same adapter as the API path) and over the live render `globals` +
 * mode-aware media base paths (passed in by the engine when it builds the render
 * context). Results are cached per (type, options) on `globals.collectionCache`.
 * @param {{ storage: object, scope: object, reader: { read: Function, sorted: Function } }} collectionDeps
 */
function makeCollectionItemsLoaderFactory({ storage, scope, reader, languageContexts, defaultLanguage }) {
  return ({ globals, imageBasePath, fileBasePath, publishedImageName }) =>
    async (collectionType, options = {}) => {
      // A listing shows its own language's items (§9). The page being rendered
      // is the only thing that knows which that is, and the cache key carries it
      // because one render can outlive one language (an export reuses the bag
      // for a page's globals).
      const lang = { language: globals.currentPageData?.language || "", defaultLanguage };
      const cacheKey = `${collectionType}:${lang.language}:${JSON.stringify(options ?? {})}`;
      if (globals.collectionCache && globals.collectionCache.has(cacheKey)) {
        return globals.collectionCache.get(cacheKey);
      }

      // Sort in the service, but apply limit/offset HERE — after excluding
      // invalid items — so `limit` counts valid items (an invalid item must not
      // consume a slot in the returned window).
      const { limit, offset, ...sortOptions } = options ?? {};
      const [items, loaded] = await Promise.all([
        reader.sorted(collectionType, sortOptions, lang),
        reader.read(collectionType, lang),
      ]);
      const schema = loaded?.schema || null;

      const outputPathPrefix = globals.outputPathPrefix || "";
      const pagesByUuid = globals.pagesByUuid || new Map();

      // Resolve `menu`- and `link`-type settings on items the same way widgets do.
      // Load lazily (cached on globals): the collection-item map whenever the
      // schema uses a `menu` OR `link` setting (both can target items), and reuse
      // the menu maps the engine already populated on `globals` — so plain
      // collections pay no extra I/O.
      let menuDeps = null;
      // Richtext can also carry a collection-item ref (data-collection-item-uuid), so a
      // richtext-only item must load the item map too, not just menu/link items.
      if (schemaHasMenuSetting(schema) || schemaHasLinkSetting(schema) || schemaHasRichtextSetting(schema)) {
        if (!globals.collectionItemsByUuid) {
          globals.collectionItemsByUuid = await loadCollectionItemsByUuid(storage, scope, reader, languageContexts);
        }
        menuDeps = {
          menuMaps: globals.menuMaps || { byUuid: new Map(), bySlug: new Map() },
          collectionItemsByUuid: globals.collectionItemsByUuid,
          cleanUrls: globals.cleanUrls === true,
          defaultLanguage,
          // A bare menu slug on a listed item means the menu of the language the
          // listing is being rendered in, as it does everywhere else.
          language: lang.language,
        };
      }

      const excluded = items.filter((item) => item.invalid);
      if (excluded.length > 0 && process.env.NODE_ENV !== "production") {
        console.warn(
          `[collections] "${collectionType}": excluding ${excluded.length} invalid item(s): ${excluded
            .map((i) => i.slug)
            .join(", ")}`,
        );
      }

      let valid = items.filter((item) => !item.invalid);
      if (offset) valid = valid.slice(offset);
      if (limit != null) valid = valid.slice(0, limit);

      // One after another: preparing an item pauses when a lot of text has been cleaned.
      const result = [];
      for (const item of valid) {
        const resolved = await prepareCollectionItemForRender(item, schema, pagesByUuid, outputPathPrefix, menuDeps, {
          imagePath: imageBasePath,
          filePath: fileBasePath,
          publishedImageName,
        });
        const url = schema?.hasItemPages
          ? itemHref(schema.slugPrefix, resolved.slug, {
              cleanUrls: globals.cleanUrls === true,
              outputPathPrefix,
              language: resolved.language,
              defaultLanguage,
            })
          : null;
        result.push({
          id: resolved.id,
          uuid: resolved.uuid,
          slug: resolved.slug,
          url,
          created: resolved.created,
          updated: resolved.updated,
          settings: resolved.settings,
        });
      }

      if (globals.collectionCache) globals.collectionCache.set(cacheKey, result);
      return result;
    };
}

/**
 * The scope-aware collection capability fragment of the render deps bag: the
 * `| collection` filter's loader factory, schema enumeration, and the
 * item-uuid→url map. Shared by the OSS `buildRenderDeps` below AND hosted's
 * `buildCloudRenderDeps` (which builds its own per-tenant deps bag and cannot use
 * the projectId-based wrapper), so the wiring can't drift between the two render
 * loops. Pure scope-first — no DATA_DIR, no shell assumptions; reads go through
 * the supplied storage adapter + scope, exactly as the collection API path does.
 * @param {{ storage: object, scope: object }} collectionDeps
 * @returns {{ buildCollectionItemsLoader: Function, getCollectionSchemas: Function, loadCollectionItemsByUuid: Function }}
 */
function buildCollectionRenderDeps({ storage, scope, snapshot = null }) {
  // A link may target an item in any language, so the uuid map spans them all.
  const project = projectRepo.getProjectById(scope.projectId);
  const { defaultLanguage } = projectLanguages(project);
  const languageContexts = projectLanguageContexts(project);
  const reader = createCollectionReader({ storage, scope, snapshot, defaultLanguage });
  return {
    buildCollectionItemsLoader: makeCollectionItemsLoaderFactory({
      storage,
      scope,
      reader,
      languageContexts,
      defaultLanguage,
    }),
    // Schema enumeration for the export item-page pass (and any caller that needs
    // to know which collections declare item pages). Scope-aware, adapter-backed.
    getCollectionSchemas: () => listCollectionSchemas(storage, scope),
    // The item uuid -> { slugPrefix, slug } map, so widget `link` settings that
    // target a collection item (collectionItemUuid) resolve to its current page
    // URL at render time (#11 parity with pageUuid). The engine calls this lazily
    // and caches the result per render; non-collection callers leave it unset.
    loadCollectionItemsByUuid: () => loadCollectionItemsByUuid(storage, scope, reader, languageContexts),
    // Counted in the language the listing is being rendered in, or the page
    // count would come from another language's items.
    countCollectionItems: async (collectionType, language = "") =>
      ((await reader.read(collectionType, { language, defaultLanguage }))?.items || []).filter((item) => !item.invalid)
        .length,
  };
}

/**
 * Resolve a projectId into the engine's per-project deps bag.
 * Throws project-resolution errors (via getProjectFolderName) before the engine
 * runs — preserving the boundary callers rely on to map to 404s.
 * @param {string} projectId
 * @param {{ storage: object, scope: object }|null} collectionDeps - When present,
 *   adds the scope-aware collection capability to the deps bag.
 * @returns {Promise<import("@widgetizer/render-engine").RenderDeps>}
 */
async function buildRenderDeps(projectId, collectionDeps = null) {
  const folderName = await getProjectFolderName(projectId);
  const deps = {
    projectId,
    projectDir: getProjectDir(folderName),
    coreWidgetsDir: CORE_WIDGETS_DIR,
    coreSnippetsDir: CORE_SNIPPETS_DIR,
    getProjectData: () => projectRepo.getProjectById(projectId) || null,
    getMediaFiles: () => readMediaFile(projectId),
    // The theme's visitor-facing strings, every language the project publishes.
    // Read through the caller's adapter when there is one, so the words come
    // from the same project directory its other content does.
    loadSiteStrings: () => {
      const project = projectRepo.getProjectById(projectId);
      const { defaultLanguage, languages } = projectLanguages(project);
      const read =
        collectionDeps?.storage && collectionDeps?.scope
          ? readerFor(collectionDeps.storage, collectionDeps.scope)
          : (relPath) => fs.readFile(path.join(getProjectDir(folderName), relPath), "utf-8").catch(() => null);
      return loadSiteStrings(read, [defaultLanguage, ...languages]);
    },
    listPages: () =>
      listPagesFromDir(getProjectDir(folderName), { defaultLanguage: projectRepo.getProjectById(projectId)?.defaultLanguage }),
    sanitizeWidgetData,
    preprocessThemeSettings,
    buildRuntimeSiteIcons,
  };

  if (collectionDeps && collectionDeps.storage && collectionDeps.scope) {
    Object.assign(deps, buildCollectionRenderDeps(collectionDeps));
  }

  return deps;
}

async function renderWidget(
  projectId,
  widgetId,
  widgetData,
  rawThemeSettings,
  renderMode = "preview",
  sharedGlobals = null,
  index = null,
  collectionDeps = null,
  placement = {},
) {
  const deps = await buildRenderDeps(projectId, collectionDeps);
  return engineRenderWidget(deps, widgetId, widgetData, rawThemeSettings, renderMode, sharedGlobals, index, placement);
}

/** Render a page's shared areas for its layout; see the engine's renderSharedAreas. */
async function renderSharedAreas(
  projectId,
  areasById,
  rawThemeSettings,
  renderMode = "preview",
  sharedGlobals = null,
  collectionDeps = null,
) {
  const deps = await buildRenderDeps(projectId, collectionDeps);
  return engineRenderSharedAreas(deps, areasById, rawThemeSettings, renderMode, sharedGlobals);
}

async function renderPageLayout(
  projectId,
  contentSections,
  pageData,
  rawThemeSettings,
  renderMode = "preview",
  sharedGlobals = null,
  collectionDeps = null,
) {
  const deps = await buildRenderDeps(projectId, collectionDeps);
  return engineRenderPageLayout(deps, contentSections, pageData, rawThemeSettings, renderMode, sharedGlobals);
}

async function planPagination(projectId, widgets, widgetsOrder, options, collectionDeps = null) {
  if (!collectionDeps) return null;
  const deps = await buildRenderDeps(projectId, collectionDeps);
  return enginePlanPagination(deps, widgets, widgetsOrder, options);
}

async function widgetSupportsTransparentHeader(projectId, widgetType) {
  try {
    const deps = await buildRenderDeps(projectId);
    return engineWidgetSupportsTransparentHeader(deps, widgetType);
  } catch {
    // Unknown/unresolvable project — preserve the original swallow-and-false.
    return false;
  }
}

/**
 * Render one collection item's full page (used by export + item preview). Builds
 * the deps bag (with the scope-aware collection capability when `collectionDeps`
 * is supplied) and delegates to the engine, injecting the collection-service
 * resolution/page-shaping helpers so the engine stays free of backend imports.
 * @param {string} projectId
 * @param {object} args - schema/item/template/rawThemeSettings/renderMode/
 *   sharedGlobals/headerData/footerData/areasData/projectData/siteUrl
 * @param {{ storage: object, scope: object }|null} collectionDeps
 */
async function renderCollectionItemPage(projectId, args, collectionDeps = null) {
  const deps = await buildRenderDeps(projectId, collectionDeps);
  return renderCollectionItemPageWithDeps(deps, args);
}

/**
 * Deps-driven collection item-page render: delegates to the engine with the
 * collection-service resolution/page-shaping helpers injected (so the engine
 * stays free of backend imports). Shared by the OSS wrapper above and hosted's
 * cloud render loop, which builds its own deps bag (via buildCloudRenderDeps) and
 * so cannot use the projectId-based wrapper.
 * @param {import("@widgetizer/render-engine").RenderDeps} deps
 * @param {object} args - schema/item/template/rawThemeSettings/renderMode/
 *   sharedGlobals/headerData/footerData/projectData/siteUrl
 */
function renderCollectionItemPageWithDeps(deps, args) {
  return engineRenderCollectionItemPage(deps, {
    ...args,
    prepareItem: prepareCollectionItemForRender,
    buildItemPageData: buildCollectionItemPageData,
  });
}

export {
  renderWidget,
  renderPageLayout,
  renderSharedAreas,
  renderCollectionItemPage,
  renderCollectionItemPageWithDeps,
  renderEnqueuedAssetTags,
  widgetSupportsTransparentHeader,
  planPagination,
  buildRenderDeps,
  buildCollectionRenderDeps,
};
