import path from "node:path";
import { describe, it, expect, vi } from "vitest";
import { claudeDesktopInstalled, createExtensionGate, relayDirFor } from "./assistantExtension.js";

describe("relayDirFor", () => {
  it("points at the packaged relay folder only in packaged builds", () => {
    expect(relayDirFor({ isDev: false, resourcesPath: "/res", exists: () => true })).toBe(path.join("/res", "relay"));
    expect(relayDirFor({ isDev: true, resourcesPath: "/res", exists: () => true })).toBeNull();
    expect(relayDirFor({ isDev: false, resourcesPath: "/res", exists: () => false })).toBeNull();
  });
});

describe("claudeDesktopInstalled", () => {
  it("finds Claude on macOS in either Applications folder", () => {
    const home = "/Users/me";
    expect(claudeDesktopInstalled({ platform: "darwin", home, exists: (p) => p === path.join(home, "Applications", "Claude.app") })).toBe(true);
    expect(claudeDesktopInstalled({ platform: "darwin", home, exists: () => false })).toBe(false);
  });

  it("only ever confirms on Windows, since the Store build can't be seen", () => {
    const env = { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" };
    expect(claudeDesktopInstalled({ platform: "win32", env, exists: () => true })).toBe(true);
    expect(claudeDesktopInstalled({ platform: "win32", env, exists: () => false })).toBeNull();
    expect(claudeDesktopInstalled({ platform: "linux", exists: () => true })).toBeNull();
  });
});

describe("createExtensionGate", () => {
  const trusted = () => true;
  const on = async () => true;

  it("runs the action only for the editor window while access is on", async () => {
    let t = 0;
    const action = vi.fn(async () => ({ result: "opened" }));
    const refused = createExtensionGate({ isTrusted: () => false, isEnabled: on, now: () => t });
    expect(await refused({}, action)).toEqual({ result: "refused" });
    const off = createExtensionGate({ isTrusted: trusted, isEnabled: async () => false, now: () => t });
    expect(await off({}, action)).toEqual({ result: "off" });
    const broken = createExtensionGate({ isTrusted: trusted, isEnabled: async () => Promise.reject(new Error("x")), now: () => t });
    expect(await broken({}, action)).toEqual({ result: "unavailable" });
    expect(action).not.toHaveBeenCalled();
  });

  it("runs one action at a time and pauses after each", async () => {
    let t = 0;
    let release;
    const gate = createExtensionGate({ isTrusted: trusted, isEnabled: on, now: () => t, cooldownMs: 2000 });
    const first = gate({}, () => new Promise((resolve) => (release = () => resolve({ result: "opened" }))));
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    expect(await gate({}, async () => ({ result: "opened" }))).toEqual({ result: "busy" });
    release();
    expect(await first).toEqual({ result: "opened" });
    t = 1000;
    expect(await gate({}, async () => ({ result: "opened" }))).toEqual({ result: "busy" });
    t = 2001;
    expect(await gate({}, async () => ({ result: "shown" }))).toEqual({ result: "shown" });
  });
});
