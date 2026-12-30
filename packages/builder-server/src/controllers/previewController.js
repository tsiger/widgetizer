import fs from "fs-extra";
import path from "node:path";
import { getProjectDir, CORE_WIDGETS_DIR, LOCALES_DIR } from "../config.js";
import { getContentType } from "../utils/mimeTypes.js";
import { isWithinDirectory } from "../utils/pathSecurity.js";
import { getSetting } from "../db/repositories/settingsRepository.js";
import * as projectRepo from "../db/repositories/projectRepository.js";
import {
  renderWidget,
  renderPageLayout,
  renderSharedAreas,
  renderCollectionItemPage,
  renderEnqueuedAssetTags,
  widgetSupportsTransparentHeader,
  planPagination,
} from "../services/renderingService.js";
import {
  getCollectionSchema,
  listCollectionSchemas,
  loadCollectionTemplate,
  loadCollectionItemsByUuid,
  readCollectionItem,
} from "../services/collectionService.js";
import {
  listPagesFromDir,
  readAreasFromDir,
  readGlobalWidgetFromDir,
  readThemeDataFromDir,
} from "../utils/projectContentFs.js";
import { readPage, readGlobal, readThemeJson } from "../services/siteReader.js";
import { globalKey, pageOutputPath, itemOutputPath } from "@widgetizer/core/contentAddress";
import { requestLanguage, withoutLanguage, projectLanguageContexts, projectLanguages } from "../utils/contentLanguage.js";
import { getProjectFolderName } from "../utils/projectHelpers.js";
import { updateGlobalWidgetMediaUsage, extractMediaPathsFromGlobalWidget } from "../services/mediaUsageService.js";
import {
  withContentWriteLock,
  assertIntroducedMediaExists,
  assertLanguageStillEnabled,
} from "../services/contentCoordination.js";
import { isProjectResolutionError } from "../utils/projectErrors.js";
import { generateToken, getToken } from "../services/previewTokenStore.js";
import { previewThemeSettings } from "../services/themeSettingChanges.js";
import { LANGUAGE_CODE_RE, DEFAULT_LANGUAGE } from "@widgetizer/core/languages";
import { rethrowIfLocked } from "../services/writeGate.js";
import { AREA_ID_RE } from "@widgetizer/core/sharedAreas";
import { isRenderedWidget, renderedWidgetOrder, uniqueBlockOrder, uniqueWidgetOrder } from "@widgetizer/core/widgetOrder";
import { injectThemeReads } from "../utils/themeReads.js";

// An output path as the content-address helpers build it (`el/news/page/2.html`):
// lower-case segments, no `..`, safe inside an attribute.
const OUTPUT_PATH_RE = /^(?:[a-z0-9][a-z0-9._-]*\/)*[a-z0-9][a-z0-9._-]*\.html$/;

// Inject the runtime script and base tag into rendered HTML. The site's
// languages travel with it: a preview renders at the root, so a link reads as
// `el/contact.html`, and only the enabled codes tell that apart from a
// collection whose prefix happens to look like one. `site.outputPath` is the
// shown page's own file, so a `page.html#section` link to it can scroll in place.
export function injectRuntimeScript(html, previewMode = "editor", collectionPrefixes = [], site = {}) {
  const safeMode = previewMode === "standalone" ? "standalone" : "editor";
  const prefixes = collectionPrefixes.filter((prefix) => /^[a-z0-9-]+$/.test(prefix)).join(",");
  const codes = (code) => LANGUAGE_CODE_RE.test(code || "");
  const languages = (site.languages || []).filter(codes).join(",");
  const defaultLanguage = codes(site.defaultLanguage) ? site.defaultLanguage : DEFAULT_LANGUAGE;
  const outputPath = OUTPUT_PATH_RE.test(site.outputPath || "") && !site.outputPath.split("/").includes("..") ? site.outputPath : "";
  const script = `<script src="/runtime/previewRuntime.js" type="module" data-preview-mode="${safeMode}" data-collection-prefixes="${prefixes}" data-languages="${languages}" data-default-language="${defaultLanguage}" data-output-path="${outputPath}"></script>`;
  html = html.replace(/<\/body>/i, `${script}\n</body>`);

  // Editor mode: inject designMode flag in <head> so it's available before
  // any deferred widget scripts run (module scripts execute after defer scripts)
  if (safeMode === "editor") {
    const designModeScript = `<script>window.Widgetizer={designMode:true};</script>`;
    html = html.replace(/<\/head>/i, `${designModeScript}\n</head>`);
  }

  return html;
}


// Inject an origin-root base tag so any stray relative URL resolves against the
// render document's own origin (whichever port/host actually served it), not a
// pinned SERVER_URL. Asset/media/forms URLs are already origin-relative.
export function injectBaseTag(html) {
  return html.replace(/<\/head>/i, `<base href="/">\n</head>`);
}

// Derive the scope-aware collection capability for the render path from the
// request, so the `| collection` filter can read items through the same storage
// adapter the API path uses. Null when scope/storage are unavailable (the filter
// then returns []), keeping non-collection previews unchanged.
function collectionDepsFromReq(req) {
  const storage = req?.adapters?.storage;
  const scope = req?.scope;
  return storage && scope ? { storage, scope } : null;
}

/**
 * The theme settings a preview renders: the project's stored `theme.json` with
 * the editor's unsaved values laid over it (see previewThemeSettings). The
 * stored file is read through the request's own storage and scope, and is never
 * replaced by what the request sent: a project with no theme file, or one that
 * can't be read, has no preview.
 */
async function themeSettingsForPreview(req) {
  const { scope } = req;
  const buf = await req.adapters.storage.read(scope, "theme.json");
  if (buf == null) {
    throw Object.assign(new Error("This project has no theme settings file, so it can't be previewed."), {
      status: 404,
      code: "THEME_SETTINGS_MISSING",
    });
  }
  let stored;
  try {
    stored = JSON.parse(buf.toString("utf8"));
  } catch {
    throw Object.assign(new Error("This project's theme settings file can't be read, so it can't be previewed."), {
      status: 500,
      code: "THEME_SETTINGS_UNREADABLE",
    });
  }
  return previewThemeSettings(stored, req.body?.themeSettings);
}

async function itemPagePrefixes(collectionDeps) {
  if (!collectionDeps) return [];
  const schemas = await listCollectionSchemas(collectionDeps.storage, collectionDeps.scope);
  return schemas.filter((schema) => schema.hasItemPages).map((schema) => schema.slugPrefix);
}


/**
 * Core rendering logic for preview HTML generation.
 * Renders header, page widgets, footer, and injects runtime script.
 * @param {Object} pageData - Page content including widgets and metadata
 * @param {Object} rawThemeSettings - Theme settings for rendering
 * @param {string} previewMode - "editor" or "standalone"
 * @param {string|null} [projectId] - the site to render as. A caller that read the
 *   content for a specific site passes it, so a site switch mid-render can't mix
 *   that content with another site's theme and media. Defaults to the active one.
 * @returns {Promise<string>} Rendered HTML string
 */
export async function generatePreviewHtml(
  pageData,
  rawThemeSettings,
  previewMode,
  collectionDeps = null,
  pageNumber = 1,
  projectId = null,
) {
  if (collectionDeps) collectionDeps = { ...collectionDeps, snapshot: new Map() };
  const activeProjectId = projectId ?? projectRepo.getActiveProjectId();

  if (!activeProjectId) {
    throw Object.assign(new Error("No active project found"), { status: 404 });
  }

  // Create shared globals for asset enqueue system
  // Origin-relative asset/media URLs (see injectBaseTag). The serving origin is
  // the render document's own; no SERVER_URL/port dependency.
  const apiUrl = "";
  const project = projectRepo.getProjectById(activeProjectId);
  const { defaultLanguage } = projectLanguages(project);
  const sharedGlobals = {
    projectId: activeProjectId,
    apiUrl,
    renderMode: "preview",
    themeSettingsRaw: rawThemeSettings,
    enqueuedStyles: new Map(),
    enqueuedScripts: new Map(),
    // The file path of the page being previewed, language folder included:
    // breadcrumbs find a page by rebuilding it, and a slug alone is no longer
    // unique across languages. Always page ONE, as export does — a page is
    // listed under its first copy's path, and the numbered crumb comes from
    // `paginationPlan.current`.
    currentCanonicalPath: pageOutputPath(pageData.slug || "", 1, {
      language: pageData.language,
      defaultLanguage,
    }),
    currentPageData: pageData,
    themeReads: { widgets: {} },
  };

  const pagination = await planPagination(
    activeProjectId,
    pageData.widgets,
    pageData.widgetsOrder,
    { pageSlug: pageData.slug, currentPage: pageNumber, language: pageData.language },
    collectionDeps,
  );
  if (pagination) sharedGlobals.paginationPlan = pagination;

  let headerContent = "";
  let mainContent = "";
  let footerContent = "";

  // Render header widget first (if it exists)
  if (pageData.globalWidgets?.header) {
    try {
      headerContent = await renderWidget(
        activeProjectId,
        "header",
        pageData.globalWidgets.header,
        rawThemeSettings,
        "preview",
        sharedGlobals,
        null,
        collectionDeps,
      );
    } catch (error) {
      console.error("Error rendering header widget:", error);
    }
  }

  // The page's widgets in the middle, as every render picks them (each once, never
  // one stored under the header's or footer's id; see renderedWidgetOrder).
  const widgetOrder = renderedWidgetOrder(pageData.widgets, pageData.widgetsOrder);

  if (widgetOrder.length > 0) {
    let widgetIndex = 0;
    for (const widgetId of widgetOrder) {
      const widget = pageData.widgets[widgetId];
      if (!widget) continue;
      widgetIndex += 1;
      const renderedWidgetHtml = await renderWidget(
        activeProjectId,
        widgetId,
        widget,
        rawThemeSettings,
        "preview",
        sharedGlobals,
        widgetIndex,
        collectionDeps,
      );
      mainContent += renderedWidgetHtml;
    }
  } else {
    // No page widgets - show empty state message
    let emptyStateTitle = "No widgets yet";
    let emptyStateDescription = "Start building your page by adding widgets from the sidebar";

    try {
      const userLocale = getSetting("general.language") || "en";
      const localePath = path.join(LOCALES_DIR, `${userLocale}.json`);
      if (await fs.pathExists(localePath)) {
        const localeData = JSON.parse(await fs.readFile(localePath, "utf-8"));
        emptyStateTitle = localeData?.preview?.emptyState?.title || emptyStateTitle;
        emptyStateDescription = localeData?.preview?.emptyState?.description || emptyStateDescription;
      }
    } catch (error) {
      console.warn("Could not load translations for empty state, using default:", error.message);
    }

    mainContent += `
      <div class="preview-empty-state">
        <style>
          .preview-empty-state {
            min-height: 30vh;
            display: flex;
            align-items: center;
            justify-content: center;
            flex-direction: column;
            padding: var(--space-3xl, 3rem);
            text-align: center;
          }
          .preview-empty-state-title {
            font-size: var(--font-size-lg, 1.125rem);
            color: var(--text-muted, #6b7280);
            margin-bottom: 0.5rem;
            font-weight: var(--font-weight-medium, 500);
          }
          .preview-empty-state-description {
            font-size: var(--font-size-sm, 0.875rem);
            color: var(--text-muted, #6b7280);
            max-width: 28rem;
          }
        </style>
        <p class="preview-empty-state-title">
          ${emptyStateTitle}
        </p>
        <p class="preview-empty-state-description">
          ${emptyStateDescription}
        </p>
      </div>
    `;
  }

  // Render footer widget last (if it exists)
  if (pageData.globalWidgets?.footer) {
    try {
      footerContent = await renderWidget(
        activeProjectId,
        "footer",
        pageData.globalWidgets.footer,
        rawThemeSettings,
        "preview",
        sharedGlobals,
        null,
        collectionDeps,
      );
    } catch (error) {
      console.error("Error rendering footer widget:", error);
    }
  }

  // The editor sends its unsaved areas with the page; anything else previews the
  // saved ones. Only areas the theme declares are rendered either way.
  const savedAreas = await readAreasFromDir(getProjectDir(project.folderName), {
    language: pageData.language,
    defaultLanguage,
  });
  const sentAreas = pageData.sharedAreas && typeof pageData.sharedAreas === "object" ? pageData.sharedAreas : {};
  const areasData = Object.fromEntries(
    Object.keys(savedAreas).map((id) => [id, Object.hasOwn(sentAreas, id) ? sentAreas[id] : savedAreas[id]]),
  );
  const sharedAreas = await renderSharedAreas(
    activeProjectId,
    areasData,
    rawThemeSettings,
    "preview",
    sharedGlobals,
    collectionDeps,
  );

  // Determine if transparent header should be active for this page
  let extraBodyClasses = "";
  const headerSettings = pageData.globalWidgets?.header?.settings;
  if (headerSettings?.transparent_on_hero) {
    // Over the first widget the page shows.
    const firstWidgetId = widgetOrder[0];
    const firstWidget = firstWidgetId && pageData.widgets[firstWidgetId];
    if (firstWidget && await widgetSupportsTransparentHeader(activeProjectId, firstWidget.type)) {
      extraBodyClasses = "transparent-header";
    }
  }

  let renderedHtml = await renderPageLayout(
    activeProjectId,
    { headerContent, mainContent, footerContent, sharedAreas, extraBodyClasses },
    pageData,
    rawThemeSettings,
    "preview",
    sharedGlobals,
    collectionDeps,
  );

  renderedHtml = injectBaseTag(renderedHtml);
  renderedHtml = injectThemeReads(renderedHtml, sharedGlobals.themeReads);
  renderedHtml = injectRuntimeScript(renderedHtml, previewMode, await itemPagePrefixes(collectionDeps), {
    ...projectLanguages(project),
    outputPath: pageOutputPath(pageData.slug || "", pageNumber, { language: pageData.language, defaultLanguage }),
  });

  return renderedHtml;
}

/**
 * Render one collection item's page as the preview shows it. The editor posts its
 * form as `settings` (rendered over the saved item's identity, so translation
 * links and breadcrumbs resolve); a reader of the saved site passes `savedItem`
 * and gets that item exactly, SEO and dates included. Throws COLLECTION_NOT_FOUND
 * or NO_ITEM_TEMPLATE for the two cases a caller can explain.
 */
export async function renderCollectionItemPreview({
  storage,
  scope,
  project,
  collectionType,
  slug,
  settings,
  savedItem = null,
  lang,
}) {
  const collectionDeps = { storage, scope };
  const schema = await getCollectionSchema(storage, scope, collectionType);
  if (!schema) {
    throw Object.assign(new Error(`Collection "${collectionType}" not found.`), { code: "COLLECTION_NOT_FOUND" });
  }
  const template = await loadCollectionTemplate(storage, scope, collectionType);
  if (!template) {
    throw Object.assign(
      new Error(
        `This collection has no template.liquid, so its items have no page to preview. Enable hasItemPages and add a template to ${collectionType}.`,
      ),
      { code: "NO_ITEM_TEMPLATE" },
    );
  }

  const projectId = project.id;
  const projectDir = storage.getProjectBase(scope);
  const rawThemeSettings = await readThemeDataFromDir(projectDir);
  const headerData = await readGlobalWidgetFromDir(projectDir, "header", lang);
  const footerData = await readGlobalWidgetFromDir(projectDir, "footer", lang);
  const areasData = await readAreasFromDir(projectDir, lang);

  // uuid -> page map so pageUuid links inside the item resolve to slugs.
  const pages = await listPagesFromDir(projectDir, { defaultLanguage: project.defaultLanguage });
  const pagesByUuid = new Map();
  for (const page of pages || []) {
    if (page.uuid) pagesByUuid.set(page.uuid, page);
  }
  // Stable collection-item refs for resolving `menu`/`link`-type item settings
  // that target another item. Menu maps are loaded lazily inside the render.
  const collectionItemsByUuid = await loadCollectionItemsByUuid(storage, scope, null, projectLanguageContexts(project));

  const safeSlug = (slug && String(slug)) || "preview";
  const now = new Date().toISOString();
  // Without the saved item's identity the item is in no translation group, and
  // the switcher falls every language back to a homepage. An item that has never
  // been saved simply has none.
  const saved = savedItem ?? (await readCollectionItem(storage, scope, collectionType, safeSlug, lang).catch(() => null));
  const previewItem = savedItem ? { ...savedItem, id: safeSlug, slug: safeSlug, language: lang.language } : {
    id: safeSlug,
    uuid: saved?.uuid || "preview",
    ...(saved?.translationGroupId ? { translationGroupId: saved.translationGroupId } : {}),
    slug: safeSlug,
    // What the item page is rendered AS: its own links, its media metadata and
    // its breadcrumbs are all resolved from it.
    language: lang.language,
    schemaVersion: schema.schemaVersion,
    created: now,
    updated: now,
    settings: settings || {},
    ...(saved?.seo ? { seo: saved.seo } : {}),
  };

  // Preview is served at a single URL (root), so no depth prefixing: assets
  // resolve via origin-relative URLs (see injectBaseTag).
  const sharedGlobals = {
    projectId,
    apiUrl: "",
    renderMode: "preview",
    themeSettingsRaw: rawThemeSettings,
    enqueuedStyles: new Map(),
    enqueuedScripts: new Map(),
    collectionCache: new Map(),
    pagesByUuid,
    collectionItemsByUuid,
    outputPathPrefix: "",
    currentCanonicalPath: itemOutputPath(schema.slugPrefix, safeSlug, {
      language: lang.language,
      defaultLanguage: lang.defaultLanguage,
    }),
  };

  // One shared pipeline renders the item page — header/footer + resolved item +
  // template + layout — identical to the export path.
  let { html } = await renderCollectionItemPage(
    projectId,
    {
      schema,
      item: previewItem,
      template,
      rawThemeSettings,
      renderMode: "preview",
      sharedGlobals,
      headerData,
      footerData,
      areasData,
      projectData: project,
      siteUrl: "",
    },
    collectionDeps,
  );

  html = injectBaseTag(html);
  return injectRuntimeScript(html, "standalone", await itemPagePrefixes(collectionDeps), {
    ...projectLanguages(project),
    outputPath: sharedGlobals.currentCanonicalPath,
  });
}

/**
 * Render a saved page of `project` as the standalone preview shows it, reading
 * everything (page, header, footer, theme) from that site's storage.
 * @returns {Promise<string|null>} HTML, or null when the page doesn't exist
 */
export async function renderSavedPagePreview({ storage, scope, project, slug, lang }) {
  const page = await readPage(storage, scope, slug, lang);
  if (!page) return null;
  const theme = await readThemeJson(storage, scope);
  const [header, footer] = await Promise.all([
    readGlobal(storage, scope, "header", lang),
    readGlobal(storage, scope, "footer", lang),
  ]);
  const pageData = { ...page, slug: page.slug ?? slug, language: lang.language, globalWidgets: { header, footer } };
  return generatePreviewHtml(pageData, theme, "standalone", { storage, scope }, 1, project.id);
}

/**
 * Generates a full HTML preview of a page with header, widgets, and footer.
 * @param {import('express').Request} req - Express request object with pageData, themeSettings, and previewMode in body
 * @param {import('express').Response} res - Express response object (sends HTML)
 * @returns {Promise<void>}
 */
export async function generatePreview(req, res) {
  try {
    const { pageData, previewMode, pageNumber } = req.body;
    const html = await generatePreviewHtml(
      pageData,
      await themeSettingsForPreview(req),
      previewMode,
      collectionDepsFromReq(req),
      Number(pageNumber) || 1,
    );
    res.send(html);
  } catch (error) {
    rethrowIfLocked(error);
    console.error("Error generating preview:", error);
    if (error.status === 404 || isProjectResolutionError(error)) {
      return res.status(404).send(`<html><body><h1>Preview Error</h1><pre>${error.message}</pre></body></html>`);
    }
    res.status(500).send(`<html><body><h1>Preview Error</h1><pre>${error.message}\n${error.stack}</pre></body></html>`);
  }
}

/**
 * Creates a preview token for token-based preview rendering.
 * Generates the preview HTML and stores it behind a short-lived token.
 * @param {import('express').Request} req - Express request object with pageData, themeSettings, and previewMode in body
 * @param {import('express').Response} res - Express response object (sends { token })
 * @returns {Promise<void>}
 */
export async function createPreviewToken(req, res) {
  try {
    const { pageData, previewMode, pageNumber } = req.body;
    const html = await generatePreviewHtml(
      pageData,
      await themeSettingsForPreview(req),
      previewMode,
      collectionDepsFromReq(req),
      Number(pageNumber) || 1,
    );
    const token = generateToken(html);
    res.json({ token });
  } catch (error) {
    rethrowIfLocked(error);
    console.error("Error creating preview token:", error);
    if (error.status === 404 || isProjectResolutionError(error)) {
      return res.status(404).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    }
    res.status(500).json({
      error: "Failed to create preview token",
      message: error.message,
      ...(error.code ? { code: error.code } : {}),
    });
  }
}

/**
 * Renders a preview from a stored token.
 * @param {import('express').Request} req - Express request object with token in params
 * @param {import('express').Response} res - Express response object (sends HTML or 404)
 * @returns {void}
 */
export function renderPreviewToken(req, res) {
  const { token } = req.params;
  const html = getToken(token);
  if (!html) {
    return res.status(404).send("<html><body><h1>Preview expired</h1><p>This preview token has expired or is invalid.</p></body></html>");
  }
  res.setHeader("Content-Type", "text/html");
  res.send(html);
}

/**
 * Builds a render token for a single collection item, rendered through its theme
 * template.liquid inside the layout (header/footer/main) — the same pipeline export
 * uses, in "preview" mode. The body carries the settings to render; the navigable
 * site preview (CollectionItemPagePreview) loads the saved item and passes those in,
 * so this backs the unified, browsable item preview.
 *
 * Collection reads go through the scope-aware storage adapter (collectionDepsFromReq),
 * so the item/template/schema are tenant-isolated exactly like the API path. The
 * single shared `renderCollectionItemPage` pipeline (engine + injected collection
 * helpers) is the same one export drives — no preview-only render fork.
 *
 * Body: { collectionType, slug, settings }. Returns { token }; the caller points an
 * iframe at GET /render/:token (shared token store with page previews).
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @returns {Promise<void>}
 */
export async function createCollectionPreviewToken(req, res) {
  try {
    // Collections are read through the same scope-aware adapter the API path uses.
    const collectionDeps = collectionDepsFromReq(req);
    if (!collectionDeps) {
      return res.status(404).json({ error: "No active project found" });
    }
    const { storage, scope } = collectionDeps;

    const { collectionType, slug, settings } = req.body || {};
    if (!collectionType) {
      return res.status(400).json({ error: "collectionType is required" });
    }

    // Which language's item page this is — it names the folder the rendered
    // page would live in, which is what its links are resolved against.
    const lang = requestLanguage(req, res);
    if (!lang) return;

    const project = projectRepo.getProjectById(scope.projectId);
    if (!project) {
      return res.status(404).json({ error: "No active project found" });
    }

    let html;
    try {
      html = await renderCollectionItemPreview({ storage, scope, project, collectionType, slug, settings, lang });
    } catch (error) {
      if (error.code === "COLLECTION_NOT_FOUND") return res.status(404).json({ error: error.message });
      if (error.code === "NO_ITEM_TEMPLATE") {
        return res.status(400).json({ error: "Preview unavailable", message: error.message });
      }
      throw error;
    }

    const token = generateToken(html);
    res.json({ token });
  } catch (error) {
    rethrowIfLocked(error);
    console.error("Error creating collection preview:", error);
    if (error.status === 404 || isProjectResolutionError(error)) {
      return res.status(404).json({ error: error.message });
    }
    res.status(500).json({ error: "Failed to create collection preview", message: error.message });
  }
}

/**
 * Renders a single widget HTML for real-time preview updates.
 * @param {import('express').Request} req - Express request object with widgetId, widget data, and themeSettings in body
 * @param {import('express').Response} res - Express response object (sends HTML)
 * @returns {Promise<void>}
 */
export async function renderSingleWidget(req, res) {
  try {
    const { widgetId, widget, currentCanonicalPath, page, area, withThemeReads } = req.body;
    const rawThemeSettings = await themeSettingsForPreview(req);
    const activeProjectId = req.activeProject.id;
    const isPlainObject = (value) => !!value && typeof value === "object" && !Array.isArray(value);
    const currentPage = isPlainObject(page) ? page : null;

    const morphLanguage = currentPage?.language || "";
    const { defaultLanguage } = projectLanguages(req.activeProject);

    // Provide sharedGlobals so we can read back enqueued assets after render.
    // currentCanonicalPath flows from the morph request so a menu-bearing widget
    // (header/footer) keeps its active-state on live edits (D3) — rebuilt here
    // when the page is known, because the client sends a bare slug and a menu
    // matches a page by the path it is PUBLISHED at, language folder included.
    const sharedGlobals = {
      renderMode: "preview",
      enqueuedStyles: new Map(),
      enqueuedScripts: new Map(),
      currentCanonicalPath: currentPage?.slug
        ? pageOutputPath(currentPage.slug, 1, { language: morphLanguage, defaultLanguage })
        : typeof currentCanonicalPath === "string"
          ? currentCanonicalPath
          : "",
      ...(currentPage ? { currentPageData: currentPage } : {}),
      ...(withThemeReads === true ? { themeReads: { widgets: {} } } : {}),
    };

    const collectionDeps = collectionDepsFromReq(req);
    const renderDeps = collectionDeps && { ...collectionDeps, snapshot: new Map() };
    // The slug, not the published path: the path now carries a language folder,
    // and the "no slash" test below is here to exclude ITEM pages.
    const pageSlug = currentPage?.slug || sharedGlobals.currentCanonicalPath.replace(/\.html$/, "");
    if (pageSlug && !pageSlug.includes("/")) {
      // Plan from the whole page, not just this widget: a morphed header or
      // footer would otherwise lose the `page.pagination` the full render gave it.
      const pageWidgets = isPlainObject(currentPage?.widgets) ? currentPage.widgets : {};
      const widgets = { ...pageWidgets, [widgetId]: widget };
      const widgetsOrder = currentPage ? currentPage.widgetsOrder : [widgetId];
      const pagination = await planPagination(
        activeProjectId,
        widgets,
        widgetsOrder,
        { pageSlug, language: morphLanguage },
        renderDeps,
      );
      if (pagination) sharedGlobals.paginationPlan = pagination;
    }

    // The full render numbers the widgets the page shows 1, 2, … (see
    // renderedWidgetOrder), and themes branch on it (`widget.index == 1` picks the
    // h1). The header and footer keep null, as in the full render, and so does a
    // page widget stored under their id, which renders nowhere, or one not in the
    // order. The widget itself comes in the request, beside the page.
    let widgetIndex = null;
    const isGlobal = widget?.type === "header" || widget?.type === "footer";
    if (currentPage && !isGlobal) {
      const pageWidgets = isPlainObject(currentPage.widgets) ? currentPage.widgets : {};
      const order = Array.isArray(currentPage.widgetsOrder)
        ? uniqueWidgetOrder(currentPage.widgetsOrder)
        : Object.keys(pageWidgets);
      const present = order.filter((id) => isRenderedWidget(id === widgetId ? { [id]: widget } : pageWidgets, id));
      const position = present.indexOf(widgetId);
      if (position !== -1) widgetIndex = position + 1;
    }

    const renderedWidget = await renderWidget(
      activeProjectId,
      widgetId,
      widget,
      rawThemeSettings,
      "preview",
      sharedGlobals,
      // A widget of a shared area is not in the page's order, so it keeps a null index.
      widgetIndex,
      renderDeps,
      typeof area === "string" && AREA_ID_RE.test(area) ? { area } : {},
    );

    // Append enqueued asset tags so the preview runtime can load them on morph
    const assetTags = renderEnqueuedAssetTags(sharedGlobals);

    if (withThemeReads === true) {
      // null when the render failed: the editor then treats the widget as reading everything.
      return res.json({ html: renderedWidget + assetTags, themeReads: sharedGlobals.themeReads.widgets[widgetId] || null });
    }
    res.send(renderedWidget + assetTags);
  } catch (error) {
    rethrowIfLocked(error);
    console.error("Widget rendering error:", error);
    if (isProjectResolutionError(error)) {
      return res.status(404).json({ error: "Project not found", message: error.message });
    }
    if (error.code === "THEME_SETTINGS_MISSING" || error.code === "THEME_SETTINGS_UNREADABLE") {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    res.status(500).json({
      error: "Failed to render widget",
      message: error.message,
      stack: process.env.NODE_ENV !== "production" ? error.stack : undefined,
    });
  }
}

/**
 * Retrieves global widgets (header and footer) data for the active project.
 * Returns the raw JSON data, not rendered HTML.
 * @param {import('express').Request} req - Express request object
 * @param {import('express').Response} res - Express response object
 * @returns {Promise<void>}
 */
export async function getGlobalWidgets(req, res) {
  try {
    const { scope } = req;
    const { storage } = req.adapters;
    const lang = requestLanguage(req, res);
    if (!lang) return;
    // Global widgets *data* is stored in pages/global, not widgets/global

    // Read header.json and footer.json
    const globalWidgets = {};

    const headerBuf = await storage.read(scope, globalKey("header", lang));
    if (headerBuf != null) {
      try {
        globalWidgets.header = JSON.parse(headerBuf.toString("utf8"));
      } catch (readError) {
        console.error(`Error reading global header data for project ${scope.projectId}:`, readError);
        globalWidgets.header = null; // Set to null on read/parse error
      }
    } else {
      console.warn(`Global header data file not found for project ${scope.projectId}.`);
      globalWidgets.header = null;
    }

    const footerBuf = await storage.read(scope, globalKey("footer", lang));
    if (footerBuf != null) {
      try {
        globalWidgets.footer = JSON.parse(footerBuf.toString("utf8"));
      } catch (readError) {
        console.error(`Error reading global footer data for project ${scope.projectId}:`, readError);
        globalWidgets.footer = null; // Set to null on read/parse error
      }
    } else {
      console.warn(`Global footer data file not found for project ${scope.projectId}.`);
      globalWidgets.footer = null;
    }

    res.json(globalWidgets);
  } catch (error) {
    rethrowIfLocked(error);
    console.error("Error getting global widgets:", error);
    if (isProjectResolutionError(error)) {
      return res.status(404).json({ error: "Project not found", message: error.message });
    }
    res.status(500).json({
      error: "Failed to get global widgets data",
      message: error.message,
      stack: process.env.NODE_ENV !== "production" ? error.stack : undefined,
    });
  }
}

/** A header or footer write, WITHOUT taking the section — the caller holds it. */
export async function persistGlobalInSection({ scope, storage, assetStorage, type, widgetData, lang, beforeWrite }) {
  // A header or footer belongs to one language's folder, so a removed language
  // must not get its globals back from a save that was already queued.
  assertLanguageStillEnabled(scope.projectId, lang);

  // Don't let a save queued behind a delete introduce a reference to the file
  // that delete just removed. Only newly added paths are checked.
  let previousPaths = [];
  try {
    const buf = await storage.read(scope, globalKey(type, lang));
    if (buf != null) previousPaths = extractMediaPathsFromGlobalWidget(JSON.parse(buf.toString("utf8")));
  } catch {
    // First save of this global, or unreadable: nothing known to be pre-existing.
  }
  await assertIntroducedMediaExists({
    assetStorage,
    scope,
    previousPaths,
    nextPaths: extractMediaPathsFromGlobalWidget(widgetData),
  });

  // Save the widget — storage.write creates parent directories as needed.
  await beforeWrite?.();
  await storage.write(scope, globalKey(type, lang), JSON.stringify(withoutLanguage(widgetData), null, 2));

  // Update media usage
  try {
    await updateGlobalWidgetMediaUsage(scope.projectId, type, widgetData, lang);
    return { usageStale: false };
  } catch (usageError) {
    console.error("Error updating media usage for global widget:", usageError);
    // Don't fail the save if usage update fails — the widget IS saved. Report it
    // as a warning instead, so "saved" and "image tracking is behind" stay distinct.
    return { usageStale: true };
  }
}

/**
 * Saves a global widget (header or footer) for the active project.
 * Updates media usage tracking after saving.
 * @param {import('express').Request} req - Express request object with widget type in params and widget data in body
 * @param {import('express').Response} res - Express response object
 * @returns {Promise<void>}
 */
export async function saveGlobalWidget(req, res) {
  try {
    const { type } = req.params;
    // Each block once: the header's or footer's template loops this order.
    const widgetData = uniqueBlockOrder(req.body);

    if (type !== "header" && type !== "footer") {
      return res.status(400).json({ error: "Invalid widget type" });
    }

    const { scope } = req;
    const { storage } = req.adapters;
    const lang = requestLanguage(req, res);
    if (!lang) return;

    // The write and its usage sync are one media section, so media deletion — which
    // verifies and deletes in the same section — cannot run between them and read
    // this header as not yet using an image it is about to. See contentCoordination.
    const { usageStale } = await withContentWriteLock(scope.projectId, () =>
      persistGlobalInSection({ scope, storage, assetStorage: req.adapters.assetStorage, type, widgetData, lang }),
    );

    res.json({
      success: true,
      data: widgetData,
      ...(usageStale ? { warnings: [{ code: "MEDIA_USAGE_STALE", path: `global:${type}` }] } : {}),
    });
  } catch (error) {
    rethrowIfLocked(error);
    if (error?.code === "LANGUAGE_REMOVED") {
      return res.status(error.statusCode).json({ error: "Language removed", message: error.message, code: error.code, language: error.language });
    }
    if (error?.code === "MEDIA_REFERENCE_MISSING") {
      return res.status(error.statusCode).json({ error: "Missing media", message: error.message, code: error.code });
    }
    console.error("Error saving global widget:", error);
    if (isProjectResolutionError(error)) {
      return res.status(404).json({ error: "Project not found", message: error.message });
    }
    res.status(500).json({ error: "Failed to save global widget" });
  }
}

/**
 * Serves an asset file (CSS, JS, images, fonts) from a project folder.
 * Validates paths to prevent directory traversal attacks.
 * @param {import('express').Request} req - Express request object with projectId, folder, and filepath in params
 * @param {import('express').Response} res - Express response object
 * @returns {Promise<void>}
 */
export async function serveAsset(req, res) {
  const { projectId, folder, filepath } = req.params;
  // Allow-list the folder segment: only "assets" and "widgets" are legitimate.
  // An unsanitized folder of "../.." would widen baseDir below up to DATA_DIR and
  // defeat the isWithinDirectory check against the widened base.
  if (folder !== "assets" && folder !== "widgets") {
    return res.status(400).send("Invalid asset folder");
  }
  // Express 5 wildcard returns an array of path segments - join them
  const assetSubpath = Array.isArray(filepath) ? filepath.join("/") : filepath;

  if (!assetSubpath) {
    return res.status(400).send("Asset path is required");
  }

  const normalizedSubpath = path.normalize(assetSubpath).replace(/^(\.\.(\/|\\|$))+/, "");

  // Core widget assets (type prefixed with "core-") live in CORE_WIDGETS_DIR, not the project dir.
  // The widget type is the first path segment, e.g. "core-divider/preview.png".
  const isCoreWidgetAsset = folder === "widgets" && normalizedSubpath.startsWith("core-");

  // Build the path to the asset file
  const projectFolderName = await getProjectFolderName(projectId);
  const baseDir = isCoreWidgetAsset ? CORE_WIDGETS_DIR : path.join(getProjectDir(projectFolderName), folder);
  const filePath = path.resolve(baseDir, normalizedSubpath);

  if (!isWithinDirectory(filePath, baseDir)) {
    return res.status(400).send("Invalid asset path");
  }

  try {
    let resolvedPath = filePath;

    // Fallback: if a theme widget asset isn't in its widget folder, try the theme assets folder.
    // Core widget assets resolve against CORE_WIDGETS_DIR and have no project-assets fallback.
    if (!isCoreWidgetAsset && !(await fs.pathExists(resolvedPath)) && folder === "widgets") {
      const assetsDir = path.join(getProjectDir(projectFolderName), "assets");
      const fallbackPath = path.resolve(assetsDir, path.basename(normalizedSubpath));
      if (isWithinDirectory(fallbackPath, assetsDir) && (await fs.pathExists(fallbackPath))) {
        resolvedPath = fallbackPath;
      }
    }

    if (!(await fs.pathExists(resolvedPath))) {
      return res.status(404).send(`Asset ${assetSubpath} not found in ${folder}`);
    }

    // File exists, read it (readFile is compatible)
    const fileContent = await fs.readFile(resolvedPath);

    // Set content type based on file extension
    const ext = path.extname(resolvedPath).toLowerCase();
    const contentType = getContentType(ext, null);
    if (contentType) {
      res.setHeader("Content-Type", contentType);
    }

    // Send the file
    return res.send(fileContent);
  } catch (error) {
    rethrowIfLocked(error);
    console.error(`Error serving asset: ${error.message}`);
    console.error(error.stack);
    if (isProjectResolutionError(error)) {
      return res.status(404).json({ error: "Project not found", message: error.message });
    }
    return res.status(500).json({
      error: "Failed to serve asset",
      message: error.message,
      path: filePath,
    });
  }
}
