// OSS shell — shared server assembly for both web mode (server.js) and electron
// (electron/server-bootstrap.js).
//
// This file lives OUTSIDE @widgetizer/builder-server precisely so it is allowed
// to import @widgetizer/adapters-local. builder-server must never depend on the
// local adapters — that structural separation protects the OSS/hosted boundary.

import fs from "node:fs";
import path from "node:path";
import {
  createEditorApp,
  createExportSiteApp,
  createEnvAuth,
  getDb,
  DATA_DIR,
  getSettings,
  saveSettings,
  onSettingsChanged,
  setSettingsUpdatePolicy,
  setChangeObserver,
  setWriteGate,
  runAsWriter,
  withContentWriteLock,
  getProjectById,
  setActiveProjectId,
  editSiteDocument,
  setRequestWriterResolver,
} from "@widgetizer/builder-server";
import { AuthorizationError, SiteLockedError } from "@widgetizer/core/errors";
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
import { setupAssistantServer, BRIDGE_BASE, EDITOR_CREDENTIAL_HEADER } from "@widgetizer/assistant";
import { createConnectionFile } from "@widgetizer/assistant/local";
import { createRequestGuard } from "./server/requestGuard.js";
import { createAssistantOwnerStore } from "./server/assistantOwner.js";
import { createAssistantSite } from "./server/assistantSite.js";
import { relayLaunch } from "./server/assistantConnect.js";
import { migrateAssistantTables } from "./server/assistantDb.js";
import { createSiteGenerations, holdAssetWrites } from "./server/siteGenerations.js";
import { acquireOwnerFence } from "./server/ownerFence.js";
import { createJobStore } from "./server/jobStore.js";
import { createOssSnapshots, createOssAssetLedger, rebuildUsageWithoutWrites, removeOrphanedCopies, removeSiteCopies } from "./server/snapshots.js";
import { normalizeLegacyIds } from "./server/normalizeLegacy.js";
import { canonicalJson } from "@widgetizer/assistant/snapshots";

const LOOPBACK_BIND_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const DEV_ORIGINS = ["http://localhost:3000", "http://127.0.0.1:3000"];

function readAppVersion() {
  try {
    return JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version ?? "unknown";
  } catch {
    return "unknown";
  }
}

const SHUTDOWN_DEADLINE_MS = 4000;

function envList(name) {
  return (process.env[name] || "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function allowedExtraOrigins() {
  const configured = envList("WIDGETIZER_ALLOWED_ORIGINS");
  return process.env.NODE_ENV === "production" ? configured : [...DEV_ORIGINS, ...configured];
}

const assistantEnabled = (settings) => settings.assistant?.enabled === true;

const withoutAccess = (settings) => canonicalJson({ ...settings, assistant: { ...settings.assistant, enabled: null } });

/**
 * Code in a page (a preview, an embed) can reach the editor's routes, so on the desktop only the
 * app's own prompt may turn access on. While a job runs, turning access off is the only change.
 */
function setAssistantSettingsPolicy({ editorProtected, isBusy }) {
  setSettingsUpdatePolicy((previous, next) => {
    if (editorProtected && !assistantEnabled(previous) && assistantEnabled(next)) {
      throw new AuthorizationError("Turn on assistant access from Widgetizer's own prompt.", { code: "DECISION_REQUIRED" });
    }
    if (!isBusy() || canonicalJson(previous) === canonicalJson(next)) return;
    if (assistantEnabled(previous) && !assistantEnabled(next) && withoutAccess(previous) === withoutAccess(next)) return;
    throw new SiteLockedError("Settings can't change while the assistant is working. You can turn assistant access off.");
  });
}

function enableAssistantAccess() {
  const current = getSettings();
  if (!assistantEnabled(current)) saveSettings({ ...current, assistant: { ...current.assistant, enabled: true } });
}

function createJobDeps(adapters, { db, generations, ledger, editorSecret }) {
  const siteScope = (projectId) => {
    const project = getProjectById(projectId);
    return project ? { actor: null, projectId: project.id, folderName: project.folderName } : null;
  };
  const rebuildUsage = rebuildUsageWithoutWrites(adapters.storage);
  return {
    store: createJobStore(db),
    snapshots: createOssSnapshots({ adapters, db, generations, ledger }),
    sections: { run: (projectId, writer, fn) => runAsWriter(writer, () => withContentWriteLock(projectId, fn)) },
    siteScope,
    siteExists: (projectId) => Boolean(getProjectById(projectId)),
    normalize: (scope) => normalizeLegacyIds({ storage: adapters.storage, scope, rebuildUsage }),
    internalHeaders: () => (editorSecret ? { [EDITOR_CREDENTIAL_HEADER]: editorSecret } : {}),
    saves: {
      editDocument: (writer, args) =>
        runAsWriter(writer, () =>
          editSiteDocument({ storage: adapters.storage, assetStorage: adapters.assetStorage, limits: adapters.limits, ...args }),
        ),
    },
    async switchSite(projectId) {
      if (!getProjectById(projectId)) throw new Error(`No site ${projectId}.`);
      setActiveProjectId(projectId);
      global.iconsCache?.delete(projectId);
    },
  };
}

function createAssistant(adapters, { db, generations, ledger, editorSecret }) {
  const editorProtected = Boolean(editorSecret);
  const access = {
    isEnabled: () => assistantEnabled(getSettings()),
    subscribe: (listener) =>
      onSettingsChanged((next, previous) => {
        if (next.assistant?.enabled !== previous.assistant?.enabled) listener();
      }),
  };
  return setupAssistantServer({
    access,
    site: createAssistantSite({ adapters }),
    resolveActor: (req) => adapters.scopeResolver.resolveActor(req),
    appInfo: { version: readAppVersion() },
    publisher: createConnectionFile({ dataRoot: DATA_DIR, ownerStore: createAssistantOwnerStore(db) }),
    editorProtected,
    connect: relayLaunch({ dataRoot: DATA_DIR }),
    jobs: createJobDeps(adapters, { db, generations, ledger, editorSecret }),
  });
}

/**
 * Build the OSS editor Express app wired with the local (filesystem + SQLite)
 * adapters. Returns the app without listening — the caller binds the port.
 *
 * Configuration is env-first. The filesystem root and DB path both derive from
 * DATA_ROOT (Electron's main process sets it; web mode uses the default). A
 * dataRoot/dbPath parameter would only half-apply — it could move the adapters
 * but NOT getDb()/the fs readers, which read the env-derived DATA_DIR — so it is
 * omitted rather than left as a trap. Tests isolate by setting
 * process.env.DATA_ROOT before importing.
 *
 * @param {{ login?: boolean, assistant?: boolean, getPort?: () => number|null, bindHost?: string }} [options] - `login: false`
 *   keeps the optional AUTH_PASSWORD login off whatever the environment says (the
 *   desktop app, which serves one local user and must not pick the setting up by
 *   accident). `assistant` mounts AI assistant access with its request guard, which
 *   needs the bound port (known only after listen) and host; without it nothing
 *   assistant-related is mounted and the server behaves as if it didn't exist.
 * @returns {Promise<{ app: import('express').Express, assistant: ReturnType<typeof setupAssistantServer> | null, adapters: object,
 *   db: import('better-sqlite3').Database, generations: ReturnType<typeof createSiteGenerations> | null }>}
 */
export async function buildOssApp({ login = true, assistant: withAssistant = false, getPort = () => null, bindHost = "127.0.0.1" } = {}) {
  // getDb() opens (and migrates) the default on-disk database and returns the
  // singleton the controllers already use. The db-backed adapters share it.
  const db = getDb();
  const auth = login ? createEnvAuth(process.env, { secretFile: path.join(DATA_DIR, "auth-secret") }) : null;
  const rawAssets = new LocalAssetStorageAdapter({ dataRoot: DATA_DIR });

  let generations = null;
  let ledger = null;
  if (withAssistant) {
    // The assistant calls the editor's own routes, which a login would refuse.
    if (auth) throw new Error("AI assistant access can't run on a server with a login (AUTH_PASSWORD).");
    migrateAssistantTables(db);
    generations = createSiteGenerations(db);
    setChangeObserver((projectId, kind) => (kind === "deleted" ? removeSiteCopies(projectId) : generations.bump(projectId, kind)));
    ledger = createOssAssetLedger({ assetStorage: rawAssets });
  }

  const adapters = {
    scopeResolver: new LocalScopeResolver(db),
    previewScopeResolver: new LocalPreviewScopeResolver(db),
    storage: new LocalStorageAdapter({ dataRoot: DATA_DIR }),
    assetStorage: ledger ? holdAssetWrites(rawAssets, ledger) : rawAssets,
    publish: new LocalPublishAdapter({ dataRoot: DATA_DIR, db }),
    limits: new LocalLimitsAdapter(db),
    // Serves exports on their own origin; the view routes read it from here.
    exportViewer: new LocalExportViewer({
      createHandler: (opts) => createExportSiteApp({ ...opts, auth }),
    }),
  };

  let assistant = null;
  let guard = null;
  if (withAssistant) {
    const editorSecret = process.env.WIDGETIZER_EDITOR_SECRET || null;
    assistant = createAssistant(adapters, { db, generations, ledger, editorSecret });
    setRequestWriterResolver((req) => assistant.jobs.writerForRequest(req));
    setAssistantSettingsPolicy({ editorProtected: Boolean(editorSecret), isBusy: () => assistant.jobs.isBusy() });
    setWriteGate(assistant.writeGate);
    await removeOrphanedCopies({ siteExists: (projectId) => Boolean(getProjectById(projectId)) });
    guard = createRequestGuard({
      getPort,
      loopbackOnly: LOOPBACK_BIND_HOSTS.has(bindHost),
      allowedHosts: envList("WIDGETIZER_ALLOWED_HOSTS"),
      extraOrigins: allowedExtraOrigins(),
      editorSecret,
      controlPaths: ["/api/assistant"],
    });
  }

  const app = await createEditorApp({
    adapters,
    auth,
    mount: (app) => {
      if (!assistant) return;
      app.use(guard);
      app.use(BRIDGE_BASE, assistant.bridgeRouter);
      app.use("/api/assistant", assistant.controlRouter);
      app.use(assistant.admission);
    },
  });
  app.locals.exportViewer = adapters.exportViewer;

  return { app, assistant, adapters, db, generations };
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
 * With `assistant`, access is published only once the real address is known, and
 * withdrawn by `shutdown`, which SIGINT/SIGTERM also run. `assistantAccess` and
 * `enableAssistant` are for the desktop app's main process only, over its private
 * channel, never for routes.
 *
 * @param {{
 *   defaultPort: number|string,
 *   login?: boolean,
 *   assistant?: boolean,
 *   onReady?: (port: number, viewer: { port: number, origins: string[] } | null) => void
 * }} options
 *
 * @returns {Promise<{
 *   server: import('http').Server,
 *   shutdown: () => Promise<void>,
 *   assistantAccess: () => { enabled: boolean },
 *   enableAssistant: () => Promise<{ enabled: boolean }>,
 *   releaseDataFolder: () => void,
 *   assistant: ReturnType<typeof setupAssistantServer> | null,
 * }>} `releaseDataFolder` is for tests that start a server in-process; it gives up
 * the data folder after `shutdown`, which otherwise holds it until the process exits.
 */
export async function startOssServer({ defaultPort, onReady, login = true, assistant: withAssistant = false } = {}) {
  // PORT=0 → OS assigns an ephemeral port at bind time. Otherwise use the
  // requested/default port.
  const requestedPort = parseInt(process.env.PORT || String(defaultPort), 10);

  // Bind host: default to loopback, the safe choice for desktop/Electron and
  // local dev. Set HOST=0.0.0.0 to listen on all interfaces, which is required
  // inside a container so the published port is reachable from the host.
  const requestedHost = process.env.HOST || "127.0.0.1";

  // Held until the process exits: a handler can outlive shutdown and its connection.
  const fence = withAssistant ? await acquireOwnerFence(DATA_DIR) : null;

  let boundPort = null;
  const { app, assistant } = await buildOssApp({
    login,
    assistant: withAssistant,
    getPort: () => boundPort,
    bindHost: requestedHost,
  });
  // Before any request: an interrupted job is restored or left closed for the user to decide.
  await assistant?.recover().catch((error) => console.error("Recovering the assistant's last job failed:", error));

  const server = app.listen(requestedPort, requestedHost);
  await new Promise((resolve) => {
    server.once("listening", resolve);
    server.once("error", (err) => {
      console.error(`Server failed to start on port ${requestedPort}: ${err.message}`);
      fence?.release();
      process.exit(1);
    });
  });

  const { port, address } = server.address();
  boundPort = port;
  process.env.PORT = String(port);
  if (!process.env.SERVER_URL) {
    process.env.SERVER_URL = `http://127.0.0.1:${port}`;
  }

  const reachableHost = address === "0.0.0.0" || address === "::" ? "127.0.0.1" : address.includes(":") ? `[${address}]` : address;
  await assistant?.start(`http://${reachableHost}:${port}`);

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

  // Stop taking requests and withdraw assistant access first, then let requests
  // already running (a save, an export) finish; only a deadline cuts them off.
  let shuttingDown = null;
  const shutdown = () => {
    shuttingDown ??= (async () => {
      const closed = Promise.all([new Promise((resolve) => server.close(resolve)), app.locals.exportViewer.close()]);
      // A keep-alive connection whose request finishes after close() stays open
      // until it is idle-closed, so keep closing idle ones while waiting.
      const reaper = setInterval(() => server.closeIdleConnections(), 50);
      server.closeIdleConnections();
      await assistant?.stop().catch((error) => console.error("Assistant shutdown failed:", error));
      let deadline;
      await Promise.race([
        closed,
        new Promise((resolve) => {
          deadline = setTimeout(resolve, SHUTDOWN_DEADLINE_MS);
        }),
      ]);
      clearTimeout(deadline);
      clearInterval(reaper);
      server.closeAllConnections();
    })();
    return shuttingDown;
  };

  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => {
      shutdown().finally(() => process.exit(0));
    });
  }

  // A viewer failure only logs and never stops the app; an onReady error is fatal.
  await startViewerThenReady({
    viewer: app.locals.exportViewer,
    host: requestedHost,
    appPort: port,
    appPortWasRequested: requestedPort !== 0,
    onReady,
    log: console,
  });

  const assistantAccess = () => ({ enabled: assistantEnabled(getSettings()) });
  const enableAssistant = async () => {
    enableAssistantAccess();
    await assistant?.settled();
    return assistantAccess();
  };

  return { server, shutdown, assistantAccess, enableAssistant, assistant, releaseDataFolder: () => fence?.release() };
}
