// Electron entry point — forked by electron/main.js via utilityProcess.fork().
//
// Mirrors the web entry (server.js) but reports the bound port back to the
// Electron main process over the utilityProcess IPC channel.
import "@widgetizer/builder-server/env";
import { startOssServer } from "../app/server-common.js";

// Electron sets PORT=0 to avoid collisions; report the bound port to the parent
// so it can build the renderer URL without guessing.
await startOssServer({
  defaultPort: 0,
  // The desktop app has no login, even when AUTH_PASSWORD is in the environment.
  login: false,
  onReady: (port, viewer) => {
    if (process.parentPort) {
      process.parentPort.postMessage({ type: "server-ready", port, viewerOrigins: viewer?.origins ?? [] });
    }
  },
});
