import express from "express";

import { bindRequestWriter } from "./services/writeGate.js";
import projectRoutes from "./routes/projects.js";
import themeRoutes from "./routes/themes.js";
import pagesRoutes from "./routes/pages.js";
import menusRoutes from "./routes/menus.js";
import mediaRoutes from "./routes/media.js";
import limitsRoutes from "./routes/limits.js";
import mediaFileRoutes from "./routes/mediaFiles.js";
import previewRoutes from "./routes/preview.js";
import sharedAreasRoutes from "./routes/sharedAreas.js";
import exportRoutes from "./routes/export.js";
import widgetsRoutes from "./routes/widgets.js";
import iconsRoutes from "./routes/icons.js";
import collectionsRoutes from "./routes/collections.js";
import languagesRoutes from "./routes/languages.js";
import translationsRoutes from "./routes/translations.js";
import appSettingsRoutes from "./routes/appSettings.js";
import coreRoutes from "./routes/core.js";
import { renderPreviewToken } from "./controllers/previewController.js";
import { resolveActiveProject } from "./middleware/resolveActiveProject.js";
import { standardJsonParser } from "./middleware/jsonParser.js";
import { noStoreJson, endNoStoreJson } from "./middleware/noStoreJson.js";

/**
 * The adapter keys every shell must supply. setupBuilderServer fails loudly when
 * any is missing — better a clear startup error than per-request 500s from
 * handlers destructuring `undefined`.
 */
const REQUIRED_ADAPTER_KEYS = ["scopeResolver", "previewScopeResolver", "storage", "assetStorage", "publish", "limits"];

function assertAdapters(adapters) {
  if (!adapters || typeof adapters !== "object") {
    throw new Error(`setupBuilderServer requires an adapters object with keys: ${REQUIRED_ADAPTER_KEYS.join(", ")}`);
  }
  const missing = REQUIRED_ADAPTER_KEYS.filter((key) => !adapters[key]);
  if (missing.length > 0) {
    throw new Error(`setupBuilderServer is missing required adapter(s): ${missing.join(", ")}`);
  }
}

/** Attach the adapter set to every request reaching this router. */
function attachAdapters(router, adapters) {
  router.use((req, _res, next) => {
    req.adapters = adapters;
    next();
  });
  router.use(bindRequestWriter);
}

/**
 * The single dependency-injection point for assembling the builder backend.
 *
 * Validates the adapter set, then attaches it to every returned router so the
 * routers are self-sufficient wherever they are mounted — this is exactly what
 * hosted relies on when it mounts these routers (not createEditorApp) into its
 * own Express app. The injected `scopeResolver` is what `resolveActiveProject`
 * delegates to, so swapping adapters swaps tenancy behaviour with no route
 * changes.
 *
 * Returns four mountable routers so each shell can place them where it needs:
 *  - actorScopedRouter   — operations not tied to a selected project
 *                          (projects, theme library, app settings, core assets)
 *  - projectScopedRouter — operations on the active project's content
 *                          (pages, menus, media, limits, preview, export)
 *  - mediaFileRouter     — the project's media files as the browser loads them
 *                          (`/projects/:projectId/...`, project id in the path)
 *  - previewRouter       — token-based preview render endpoint
 *
 * OSS mounts actor- and project-scoped routers both under `/api` and the media
 * file router at `/api/media` (reproducing today's URLs); hosted can mount the
 * project-scoped router under `/api/projects/:projectId`, and an app that serves
 * the media file URLs itself leaves mediaFileRouter out.
 *
 * The db connection is injected separately via `initDb({ getConnection })` —
 * that is the single, working connection seam, so setupBuilderServer takes no
 * `db` option.
 *
 * @param {{ adapters: object, plugins?: Array<object> }} options
 */
export function setupBuilderServer({ adapters, plugins = [] } = {}) {
  assertAdapters(adapters);

  const actorScopedRouter = express.Router();
  attachAdapters(actorScopedRouter, adapters);
  actorScopedRouter.use(noStoreJson);
  actorScopedRouter.use("/projects", projectRoutes);
  actorScopedRouter.use("/themes", themeRoutes);
  actorScopedRouter.use("/settings", appSettingsRoutes);
  actorScopedRouter.use("/core", coreRoutes);
  actorScopedRouter.use(endNoStoreJson);

  const projectScopedRouter = express.Router();
  attachAdapters(projectScopedRouter, adapters);
  projectScopedRouter.use(noStoreJson);
  projectScopedRouter.use("/pages", pagesRoutes);
  projectScopedRouter.use("/menus", menusRoutes);
  projectScopedRouter.use("/media", mediaRoutes);
  projectScopedRouter.use("/limits", limitsRoutes);
  projectScopedRouter.use("/preview", previewRoutes);
  projectScopedRouter.use("/shared-areas", sharedAreasRoutes);
  projectScopedRouter.use("/export", exportRoutes);
  projectScopedRouter.use("/widgets", widgetsRoutes);
  projectScopedRouter.use("/icons", iconsRoutes);
  projectScopedRouter.use("/collections", collectionsRoutes);
  projectScopedRouter.use("/languages", languagesRoutes);
  projectScopedRouter.use("/translations", translationsRoutes);

  // Backend plugins may contribute additional project-scoped routes. They get
  // the SAME pipeline as built-in project routes — JSON parsing and scope
  // resolution — so a plugin handler runs with a parsed req.body and a resolved
  // req.scope. Without this a plugin route would bypass scope resolution
  // (a multi-tenancy hole in hosted).
  for (const plugin of plugins) {
    for (const route of plugin.projectScopedRoutes ?? []) {
      projectScopedRouter[route.method.toLowerCase()](route.path, standardJsonParser, resolveActiveProject, route.handler);
    }
  }
  projectScopedRouter.use(endNoStoreJson);

  const previewRouter = express.Router();
  attachAdapters(previewRouter, adapters);
  previewRouter.get("/render/:token", renderPreviewToken);

  const mediaFileRouter = express.Router();
  attachAdapters(mediaFileRouter, adapters);
  mediaFileRouter.use(mediaFileRoutes);

  return { actorScopedRouter, projectScopedRouter, mediaFileRouter, previewRouter };
}
