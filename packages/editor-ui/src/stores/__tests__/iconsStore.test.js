/**
 * A project's icon set is fetched once and kept; invalidating it (after a theme
 * update replaced the set) makes the next fetch read the new one, and a fetch
 * that was already running cannot put the old set back.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const editorFetch = vi.fn();
vi.mock("../../lib/apiFetch", () => ({ editorFetch: (...args) => editorFetch(...args) }));

let useIconsStore;
let onThemeRefreshFailed;
let pending;

beforeEach(async () => {
  vi.resetModules();
  ({ default: useIconsStore } = await import("../iconsStore.js"));
  ({ onThemeRefreshFailed } = await import("../../lib/themeUpdateListeners.js"));
  pending = [];
  editorFetch.mockReset().mockImplementation(
    () =>
      new Promise((resolve) => {
        pending.push((data) => resolve({ ok: true, json: async () => data }));
      }),
  );
});

const OLD = { icons: { star: "old" } };
const NEW = { icons: { star: "new" } };
const icons = (projectId) => useIconsStore.getState().getIcons(projectId).icons;

describe("iconsStore", () => {
  it("keeps a fetched set until it is invalidated, then reads it again", async () => {
    const { fetchIcons, invalidate } = useIconsStore.getState();
    const first = fetchIcons("p1");
    pending[0](OLD);
    await first;
    await fetchIcons("p1");
    expect(editorFetch).toHaveBeenCalledTimes(1);

    invalidate("p1");
    const second = fetchIcons("p1");
    pending[1](NEW);
    await second;
    expect(editorFetch).toHaveBeenCalledTimes(2);
    expect(icons("p1")).toEqual(NEW.icons);
  });

  it("does not let a fetch from before the invalidation put the old set back", async () => {
    const { fetchIcons, invalidate } = useIconsStore.getState();
    const before = fetchIcons("p1");
    invalidate("p1");
    const after = fetchIcons("p1");
    expect(editorFetch).toHaveBeenCalledTimes(2);
    pending[1](NEW);
    await after;
    pending[0](OLD);
    await before;
    expect(icons("p1")).toEqual(NEW.icons);
    expect(useIconsStore.getState().loading.p1).toBe(false);
  });

  it("keeps the old set to show until the new one arrives, also when reading it fails", async () => {
    const { fetchIcons, invalidate } = useIconsStore.getState();
    const first = fetchIcons("p1");
    pending[0](OLD);
    await first;

    const refreshFailed = vi.fn();
    onThemeRefreshFailed(refreshFailed);
    invalidate("p1");
    expect(icons("p1")).toEqual(OLD.icons);
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    editorFetch.mockRejectedValueOnce(new Error("offline"));
    await fetchIcons("p1");
    expect(icons("p1")).toEqual(OLD.icons);
    consoleErrorSpy.mockRestore();
    expect(refreshFailed.mock.calls).toEqual([["p1"]]);

    const third = fetchIcons("p1");
    pending[1](NEW);
    await third;
    expect(icons("p1")).toEqual(NEW.icons);
  });

  it("leaves other projects' sets alone", async () => {
    const { fetchIcons, invalidate } = useIconsStore.getState();
    const p2 = fetchIcons("p2");
    pending[0](OLD);
    await p2;
    invalidate("p1");
    expect(icons("p2")).toEqual(OLD.icons);
  });
});
