import express from "express";
import path from "node:path";
import cors from "cors";
import helmet from "helmet";

import errorHandler from "./middleware/errorHandler.js";
import { getThemesDir, STATIC_DIST_DIR, STATIC_PREVIEW_RUNTIME_DIR } from "./config.js";
import { getThemeSourceDir } from "./controllers/themeController.js";
import { setupBuilderServer } from "./setupBuilderServer.js";

// By default the API is unauthenticated and 127.0.0.1-bound (the optional
// AUTH_PASSWORD login is off), so CORS is the only thing keeping a foreign
// website open in the same browser from reading/mutating local projects
// cross-origin. Grant it exclusively to local origins — that
// keeps the dev split-origin flow (Vite :3000 → API :3001) working, while
// same-origin consumers (Electron, packaged web serving the SPA from this
// same Express) never need CORS at all. Foreign origins get no ACAO header.
const LOCAL_ORIGIN_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function isLocalOrigin(origin) {
  if (!origin) return true;

  try {
    const url = new URL(origin);
    return ["http:", "https:"].includes(url.protocol) && LOCAL_ORIGIN_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

function applySharedMiddleware(app) {
  app.use(
    cors({
      origin: (origin, callback) => callback(null, isLocalOrigin(origin)),
      // Lets the dev editor (another port) read a download's filename, e.g. the timestamped backup name.
      exposedHeaders: ["Content-Disposition"],
    }),
  );

  app.use(
    helmet({
      contentSecurityPolicy: false, // Preview iframe needs inline styles/scripts from widgets
      crossOriginEmbedderPolicy: false, // Widgets load cross-origin iframes (YouTube, Maps, etc.)
      crossOriginResourcePolicy: { policy: "cross-origin" }, // Allow SVGs and assets in preview iframe
      frameguard: false, // Preview renders in iframe via /render/:token
      referrerPolicy: { policy: "strict-origin-when-cross-origin" }, // YouTube/Vimeo need Referer header to validate embeds
      crossOriginOpenerPolicy: false, // YouTube player needs cross-origin popup communication
    }),
  );
}

function mountEditorApiRoutes(app, { adapters, plugins } = {}) {
  // JSON body parsing is applied per-router (not globally) so that the page
  // content save route can use a higher limit. See middleware/jsonParser.js.
  const { actorScopedRouter, projectScopedRouter, mediaFileRouter, previewRouter } = setupBuilderServer({
    adapters,
    plugins,
  });

  // OSS mounts both scoped routers under /api, reproducing today's URLs
  // (/api/projects, /api/pages, ...), and the media files at
  // /api/media/projects/:projectId/... — the media file router first, so a file
  // load doesn't also run the media management router's middleware.
  app.use("/api/media", mediaFileRouter);
  app.use("/api", actorScopedRouter);
  app.use("/api", projectScopedRouter);

  // Serve theme assets (screenshots) from each theme's SOURCE dir, not the
  // themes root: once a theme update is applied the live files move to
  // latest/, so the root copy's screenshot goes stale and presets delivered
  // via an update exist ONLY in latest/ (their screenshot would 404). Resolve
  // per request (getThemeSourceDir caches, and invalidates on update) and
  // delegate to a per-dir static handler with the theme segment stripped.
  const themeStaticByDir = new Map();
  // A theme installed before screenshots moved to webp has a screenshot.png.
  const screenshotUrl = /^((?:\/presets\/[^/?]+)?\/screenshot)\.webp(?=\?|$)/;
  app.use("/themes", async (req, res, next) => {
    const themeId = req.path.split("/")[1];
    // Strict allowlist: also keeps ".." out of the path we resolve.
    if (!themeId || !/^[a-zA-Z0-9_-]+$/.test(themeId)) return next();
    let sourceDir;
    try {
      sourceDir = await getThemeSourceDir(themeId);
    } catch {
      return next();
    }
    let handler = themeStaticByDir.get(sourceDir);
    if (!handler) {
      handler = express.static(sourceDir);
      themeStaticByDir.set(sourceDir, handler);
    }
    // Strip the theme segment for the per-dir handler; restore on miss so the
    // rest of the chain (root fallback, SPA catch-all) sees the original URL.
    const originalUrl = req.url;
    const assetUrl = req.url.slice(`/${themeId}`.length) || "/";
    const miss = (err) => {
      req.url = originalUrl;
      next(err);
    };
    req.url = assetUrl;
    handler(req, res, (err) => {
      if (err || !screenshotUrl.test(assetUrl)) return miss(err);
      req.url = assetUrl.replace(screenshotUrl, "$1.png");
      handler(req, res, miss);
    });
  });
  // Fallback for ids the allowlist rejects: previous root-static behavior.
  app.use("/themes", express.static(getThemesDir()));

  // iFrame runtime script (MUST be before production catch-all)
  app.use("/runtime", express.static(STATIC_PREVIEW_RUNTIME_DIR));

  // Token-based preview rendering (MUST be before production catch-all)
  app.use("/", previewRouter);

  // Health check endpoint
  app.get("/health", (req, res) => {
    res.status(200).json({ status: "ok", timestamp: new Date().toISOString() });
  });
}

function mountEditorUiRoutes(app) {
  // Serve static assets from the dist/assets directory
  app.use("/assets", express.static(path.join(STATIC_DIST_DIR, "assets")));

  // Serve the static files from the React app
  app.use(express.static(STATIC_DIST_DIR));

  // Handles any requests that don't match the ones above
  app.get(/^\/(?!api|health|render).*/, (req, res) => {
    // Relative to its folder: `send` refuses a path with a dot-folder anywhere in it.
    res.sendFile("index.html", { root: STATIC_DIST_DIR });
  });
}

/**
 * Create and configure an Express app for the Widgetizer editor.
 *
 * @param {{ adapters: object, plugins?: Array<object>, auth?: object|null, mount?: (app: import('express').Express) => void | Promise<void> }} options - `adapters` is
 *   the REQUIRED adapter set (scopeResolver, previewScopeResolver, storage,
 *   assetStorage, publish, limits) constructed by the shell. Handlers
 *   unconditionally read `req.adapters`; setupBuilderServer validates the set and
 *   attaches it per-router. Passing none (or an incomplete set) throws.
 *   `auth`, when provided (e.g. from `createEnvAuth()`), mounts the optional
 *   single-user login middleware before the API and UI routes (keeping `/health`
 *   accessible).
 *   `mount` runs after the shared middleware and before every editor route, so a
 *   shell can add request guards and its own routers ahead of them.
 * @returns {Promise<import('express').Express>} Configured Express app (call .listen() yourself)
 */
export async function createEditorApp({ adapters, plugins = [], auth = null, mount } = {}) {
  if (!adapters) {
    throw new Error("createEditorApp requires an adapters set; pass the shell's adapters (see setupBuilderServer)");
  }

  const app = express();

  if (process.env.NODE_ENV === "production") {
    app.set("trust proxy", 1);
  }

  applySharedMiddleware(app);
  await mount?.(app);

  if (auth) {
    app.locals.envAuth = auth;
    app.use(
      auth.createEditorMiddleware({
        viewerBaseFor: (req) => (adapters.exportViewer?.isReady?.() ? adapters.exportViewer.baseUrlFor(req) : null),
      }),
    );
  }

  // req.adapters is attached per-router inside setupBuilderServer (so the routers
  // are self-sufficient wherever mounted), not app-wide here.
  mountEditorApiRoutes(app, { adapters, plugins });
  mountEditorUiRoutes(app);
  app.use(errorHandler);

  return app;
}
