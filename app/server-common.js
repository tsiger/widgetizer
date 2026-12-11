// OSS shell — shared server assembly for both web mode (server.js) and electron
// (electron/server-bootstrap.js).
//
// This file lives OUTSIDE @widgetizer/builder-server precisely so it is allowed
// to import @widgetizer/adapters-local. builder-server must never depend on the
// local adapters — that structural separation protects the OSS/hosted boundary.

import { createEditorApp, createExportSiteApp, createEnvAuth, getDb, DATA_DIR } from "@widgetizer/builder-server";
import path from "node:path";
import { startViewerThenReady } from "./viewerStartup.js";
import {
  LocalScopeResolver,
  LocalPreviewScopeResolver,
  LocalStorageAdapter,
  LocalAssetStorageAdapter,
  LocalPublishAdapter,
  LocalLimitsAdapter,
  LocalExportViewer,
} from "@widgetizer/adapters-local";

/**
 * Build the OSS editor Express app wired with the local (filesystem + SQLite)
 * adapters. Returns the app without listening — the caller binds the port.
 *
 * Configuration is env-first and takes no parameters by design. The filesystem
 * root and DB path both derive from DATA_ROOT (Electron's main process sets it;
 * web mode uses the default). A dataRoot/dbPath parameter would only half-apply
 * — it could move the adapters but NOT getDb()/the fs readers, which read the
 * env-derived DATA_DIR — so it is omitted rather than left as a trap. Tests
 * isolate by setting process.env.DATA_ROOT before importing.
 *
 * @param {{ login?: boolean }} [options] - `login: false` keeps the optional
 *   AUTH_PASSWORD login off whatever the environment says (the desktop app,
 *   which serves one local user and must not pick the setting up by accident).
 * @returns {Promise<import('express').Express>}
 */
export async function buildOssApp({ login = true } = {}) {
  // getDb() opens (and migrates) the default on-disk database and returns the
  // singleton the controllers already use. The db-backed adapters share it.
  const db = getDb();
  const auth = login ? createEnvAuth(process.env, { secretFile: path.join(DATA_DIR, "auth-secret") }) : null;

  const adapters = {
    scopeResolver: new LocalScopeResolver(db),
    previewScopeResolver: new LocalPreviewScopeResolver(db),
    storage: new LocalStorageAdapter({ dataRoot: DATA_DIR }),
    assetStorage: new LocalAssetStorageAdapter({ dataRoot: DATA_DIR }),
    publish: new LocalPublishAdapter({ dataRoot: DATA_DIR, db }),
    limits: new LocalLimitsAdapter(db),
    // Serves exports on their own origin; the view routes read it from here.
    exportViewer: new LocalExportViewer({
      createHandler: (opts) => createExportSiteApp({ ...opts, auth }),
    }),
  };

  const app = await createEditorApp({ adapters, auth });
  app.locals.exportViewer = adapters.exportViewer;
  return app;
}

/**
 * Build the OSS app, bind it, publish the bound port to the environment (so
 * self-referencing preview/render URLs use the real port), and announce.
 *
 * Shared by both entry points; they differ only in the default port and what
 * happens on ready: web mode (server.js) uses 3001 and no callback; Electron
 * (electron/server-bootstrap.js) uses 0 (ephemeral, collision-free) and an
 * onReady that posts the port back to the parent process.
 *
 * The export viewer binds on the same host after the app does. `onReady` fires
 * once, after the viewer's bind has settled either way, with `viewer` set to
 * `{ port, origins }` or null when the viewer is off or could not bind (a
 * viewer failure is logged and never stops the app).
 *
 * @param {{
 *   defaultPort: number|string,
 *   login?: boolean,
 *   onReady?: (port: number, viewer: { port: number, origins: string[] } | null) => void
 * }} options
 * @returns {Promise<import('http').Server>}
 */
export async function startOssServer({ defaultPort, onReady, login = true } = {}) {
  const app = await buildOssApp({ login });

  // PORT=0 → OS assigns an ephemeral port at bind time. Otherwise use the
  // requested/default port.
  const requestedPort = parseInt(process.env.PORT || String(defaultPort), 10);

  // Bind host: default to loopback, the safe choice for desktop/Electron and
  // local dev. Set HOST=0.0.0.0 to listen on all interfaces, which is required
  // inside a container so the published port is reachable from the host.
  const requestedHost = process.env.HOST || "127.0.0.1";

  const server = app.listen(requestedPort, requestedHost, () => {
    const { port } = server.address();

    process.env.PORT = String(port);
    if (!process.env.SERVER_URL) {
      process.env.SERVER_URL = `http://127.0.0.1:${port}`;
    }

    console.log(`Server is running on ${process.env.SERVER_URL}`);
    console.log(`Environment: ${process.env.NODE_ENV || "development"}`);
    if (app.locals.envAuth) {
      console.log("Authentication: enabled (AUTH_PASSWORD)");
      if (app.locals.envAuth.passwordIsShort) {
        console.warn(
          "Authentication: AUTH_PASSWORD is shorter than 12 characters. Anyone who can reach this server " +
            "can try 100 passwords every 15 minutes; use a long random one.",
        );
      }
      if (process.env.NODE_ENV !== "production") {
        // The session cookie only reaches this server from pages it serves
        // itself; the Vite dev editor on another port calls it cross-origin.
        console.warn("Authentication: sign-in works for the built editor served here, not for the Vite dev editor.");
      }
    }

    // A viewer failure only logs and never stops the app; an onReady error is
    // fatal, as it is when thrown directly from this callback.
    startViewerThenReady({
      viewer: app.locals.exportViewer,
      host: requestedHost,
      appPort: port,
      appPortWasRequested: requestedPort !== 0,
      onReady,
      log: console,
    }).catch((err) => {
      console.error("onReady failed:", err);
      process.exit(1);
    });
  });

  server.on("error", (err) => {
    console.error(`Server failed to start on port ${requestedPort}: ${err.message}`);
    process.exit(1);
  });

  return server;
}
