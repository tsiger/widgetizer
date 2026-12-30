import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** The relay folder electron-builder fills (see builder.config.mjs); none in development. */
export function relayDirFor({ isDev, resourcesPath, exists = fs.existsSync }) {
  if (isDev || !resourcesPath) return null;
  const dir = path.join(resourcesPath, "relay");
  return exists(dir) ? dir : null;
}

/**
 * Whether Claude Desktop looks installed: true, false, or null when this platform
 * can't tell. The Windows Store build lives in a folder apps can't list, so not
 * finding the usual install there proves nothing.
 */
export function claudeDesktopInstalled({ platform = process.platform, env = process.env, home = os.homedir(), exists = fs.existsSync } = {}) {
  if (platform === "darwin") {
    return [path.join("/Applications", "Claude.app"), path.join(home, "Applications", "Claude.app")].some((place) => exists(place));
  }
  if (platform === "win32") {
    const local = env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    return exists(path.join(local, "AnthropicClaude")) ? true : null;
  }
  return null;
}

export const EXTENSION_COOLDOWN_MS = 2000;

/**
 * Guards the Connect screen's desktop actions. Page code in a preview can reach the
 * editor's bridge, so like turning access on, each action needs the editor window,
 * works only while access is on (the screen shows it only then), runs one at a time
 * and pauses briefly afterwards, so a page can't flood the desktop with windows.
 *
 * @param {{ isTrusted: (event: any) => boolean, isEnabled: () => Promise<boolean>, now?: () => number, cooldownMs?: number }} deps
 * @returns {(event: any, action: () => any) => Promise<{ result: string }>}
 */
export function createExtensionGate({ isTrusted, isEnabled, now = Date.now, cooldownMs = EXTENSION_COOLDOWN_MS }) {
  let running = false;
  let readyAt = 0;
  return async function guarded(event, action) {
    if (!isTrusted(event)) return { result: "refused" };
    if (running || now() < readyAt) return { result: "busy" };
    running = true;
    try {
      let enabled = false;
      try {
        enabled = await isEnabled();
      } catch {
        return { result: "unavailable" };
      }
      if (!enabled) return { result: "off" };
      return await action();
    } finally {
      running = false;
      readyAt = now() + cooldownMs;
    }
  };
}
