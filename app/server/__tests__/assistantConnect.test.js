import path from "node:path";
import { describe, it, expect } from "vitest";
import { relayLaunch } from "../assistantConnect.js";

const all = () => true;
const none = () => false;

describe("relayLaunch", () => {
  it("uses the desktop app's bundled runtime, relay and extension", () => {
    const dir = path.join("C:", "Widgetizer", "resources", "relay");
    const result = relayLaunch({ env: { WIDGETIZER_RELAY_DIR: dir }, dataRoot: "D", isElectron: true, platform: "win32", exists: all });
    expect(result).toEqual({
      launch: { command: path.join(dir, "node.exe"), args: [path.join(dir, "widgetizer-mcp.mjs"), "--data-root", "D"] },
      extensionPath: path.join(dir, "widgetizer.mcpb"),
      dataRoot: "D",
      customDataRoot: false,
    });
  });

  it("offers no command when the bundled files are missing", () => {
    const result = relayLaunch({ env: { WIDGETIZER_RELAY_DIR: "/r" }, dataRoot: "D", isElectron: true, platform: "darwin", exists: none });
    expect(result.launch).toBeNull();
    expect(result.extensionPath).toBeNull();
  });

  it("never offers Electron itself as the command", () => {
    const result = relayLaunch({ env: {}, dataRoot: "D", isElectron: true, execPath: "/Electron", exists: all });
    expect(result.launch).toBeNull();
  });

  it("runs the relay source with this Node in the web version", () => {
    const result = relayLaunch({ env: {}, dataRoot: "/data", isElectron: false, execPath: "/usr/bin/node", exists: all, repoRoot: "/repo" });
    expect(result.launch).toEqual({
      command: "/usr/bin/node",
      args: [path.join("/repo", "packages", "mcp", "bin", "widgetizer-mcp.js"), "--data-root", "/data"],
    });
    expect(result.extensionPath).toBe(path.join("/repo", "build", "mcpb", "widgetizer.mcpb"));
    expect(result.customDataRoot).toBe(true);
  });
});
