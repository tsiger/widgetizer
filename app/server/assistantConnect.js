import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * How an assistant launches the relay on this install, for the Connect screen.
 *
 * The desktop app passes WIDGETIZER_RELAY_DIR: the bundled Node runtime, relay and
 * Claude extension that electron-builder copied there. The self-run web version runs
 * the relay source with the Node it is running on. Inside Electron without a relay
 * folder (Linux, or a dev build) there is nothing to launch: process.execPath is
 * Electron itself, not Node.
 *
 * The data folder always goes in the arguments, so a custom location keeps working
 * and the relay never has to guess. The Claude extension can't carry it and
 * defaults to the desktop app's folder, so `customDataRoot` tells the screen to
 * ask for it in Claude's extension settings.
 */
export function relayLaunch({
  env = process.env,
  dataRoot,
  isElectron = Boolean(process.versions.electron),
  execPath = process.execPath,
  platform = process.platform,
  exists = fs.existsSync,
  repoRoot = REPO_ROOT,
} = {}) {
  const relayDir = env.WIDGETIZER_RELAY_DIR;
  if (relayDir) {
    const command = path.join(relayDir, platform === "win32" ? "node.exe" : "node");
    const script = path.join(relayDir, "widgetizer-mcp.mjs");
    const extension = path.join(relayDir, "widgetizer.mcpb");
    return {
      launch: exists(command) && exists(script) ? { command, args: [script, "--data-root", dataRoot] } : null,
      extensionPath: exists(extension) ? extension : null,
      dataRoot,
      customDataRoot: false,
    };
  }
  if (isElectron) return { launch: null, extensionPath: null, dataRoot, customDataRoot: false };
  const script = path.join(repoRoot, "packages", "mcp", "bin", "widgetizer-mcp.js");
  // `npm run relay:build` leaves the extension here.
  const extension = path.join(repoRoot, "build", "mcpb", "widgetizer.mcpb");
  return {
    launch: exists(script) ? { command: execPath, args: [script, "--data-root", dataRoot] } : null,
    extensionPath: exists(extension) ? extension : null,
    dataRoot,
    customDataRoot: true,
  };
}
