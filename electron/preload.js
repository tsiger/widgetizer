/**
 * Electron preload script
 * Runs in a sandboxed context with access to a limited set of APIs.
 * This is the bridge between the renderer process and Node.js.
 */

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("electronUpdater", {
  onUpdateAvailable: (callback) => {
    ipcRenderer.on("update-available", (_event, info) => callback(info));
  },
  onDownloadProgress: (callback) => {
    ipcRenderer.on("update-download-progress", (_event, info) => callback(info));
  },
  onUpdateDownloaded: (callback) => {
    ipcRenderer.on("update-downloaded", () => callback());
  },
  downloadUpdate: () => ipcRenderer.send("download-update"),
  installUpdate: () => ipcRenderer.send("install-update"),
  openExternal: (url) => ipcRenderer.send("open-external", url),
  openPreviewWindow: (previewPath) => ipcRenderer.send("open-preview-window", previewPath),
});

contextBridge.exposeInMainWorld("electronAssistant", {
  requestEnable: () => ipcRenderer.invoke("assistant:request-enable"),
  openExtension: () => ipcRenderer.invoke("assistant:open-extension"),
  showExtension: () => ipcRenderer.invoke("assistant:show-extension"),
  claudeInstalled: () => ipcRenderer.invoke("assistant:claude-installed"),
  startExtensionDrag: () => ipcRenderer.send("assistant:drag-extension"),
  // Windows' Claude app doesn't open .mcpb files, so the screen leads with dragging there.
  platform: process.platform,
});

// Closing or quitting with unsaved edits: the main process asks the page, which
// shows its own dialog and answers (see electron/closeGuard.js).
contextBridge.exposeInMainWorld("electronCloseGuard", {
  onCloseRequested: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("close-requested", listener);
    return () => ipcRenderer.removeListener("close-requested", listener);
  },
  asking: () => ipcRenderer.send("close-request-asking"),
  answer: (discard) => ipcRenderer.send("close-request-answer", discard === true),
});
