// @vitest-environment jsdom
/**
 * A theme update applied in one tab refreshes what the site's other tabs keep
 * from the theme. The server answers reads for its active project, whatever
 * project the tab shows, so a tab whose project is not the active one waits.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { MockBroadcastChannel } from "../../lib/__tests__/mockBroadcastChannel.js";

const getActiveProject = vi.fn();
const dropThemeDerivedData = vi.fn();
vi.mock("../../queries/projectManager.js", () => ({
  getActiveProject: () => getActiveProject(),
  dropThemeDerivedData: (id) => dropThemeDerivedData(id),
}));

const refreshAfterThemeUpdate = vi.fn();
vi.mock("../../lib/refreshAfterThemeUpdate.js", () => ({
  refreshAfterThemeUpdate: (id) => refreshAfterThemeUpdate(id),
}));
const showToast = vi.fn();
vi.mock("../../stores/toastStore.js", () => ({ default: { getState: () => ({ showToast }) } }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key) => key }) }));

const { useThemeUpdateSync } = await import("../useThemeUpdateSync.js");
const { announceThemeUpdate } = await import("../../lib/themeUpdateChannel.js");
const { announceActiveProjectChange } = await import("../../lib/activeProjectChannel.js");
const { default: useProjectStore } = await import("../../stores/projectStore.js");

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  MockBroadcastChannel.instances = [];
  vi.stubGlobal("BroadcastChannel", MockBroadcastChannel);
  getActiveProject.mockReset().mockResolvedValue({ id: "p1" });
  dropThemeDerivedData.mockReset();
  refreshAfterThemeUpdate.mockReset().mockResolvedValue({ complete: true, settingRemoved: false, areaRemoved: false });
  showToast.mockReset();
  useProjectStore.setState({ activeProject: { id: "p1" } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useThemeUpdateSync", () => {
  it("refreshes the project another tab updated", async () => {
    renderHook(() => useThemeUpdateSync());
    announceThemeUpdate("p1");
    await waitFor(() => expect(dropThemeDerivedData.mock.calls).toEqual([["p1"]]));
  });

  it("stops listening when it unmounts", async () => {
    const { unmount } = renderHook(() => useThemeUpdateSync());
    unmount();
    announceThemeUpdate("p1");
    await settle();
    expect(dropThemeDerivedData).not.toHaveBeenCalled();
  });

  it("waits while the server has another project active, and refreshes once this one is active again", async () => {
    getActiveProject.mockResolvedValue({ id: "p2" });
    renderHook(() => useThemeUpdateSync());
    announceThemeUpdate("p1");
    await settle();
    announceActiveProjectChange("p3");
    await settle();
    expect(dropThemeDerivedData).not.toHaveBeenCalled();

    getActiveProject.mockResolvedValue({ id: "p1" });
    announceActiveProjectChange("p1");
    await waitFor(() => expect(dropThemeDerivedData.mock.calls).toEqual([["p1"]]));

    // Refreshed once; later switches have nothing left to do.
    announceActiveProjectChange("p1");
    await settle();
    expect(dropThemeDerivedData).toHaveBeenCalledTimes(1);
  });

  it("drops what it kept from a project it no longer shows, without asking the server", async () => {
    renderHook(() => useThemeUpdateSync());
    announceThemeUpdate("p2");
    await waitFor(() => expect(dropThemeDerivedData.mock.calls).toEqual([["p2"]]));
    expect(getActiveProject).not.toHaveBeenCalled();
  });

  // The refresh's own reads would fail too, and empty the sidebar and the pickers.
  it("keeps what it shows when the active project can't be read, and tries again on focus", async () => {
    getActiveProject.mockRejectedValueOnce(new Error("offline"));
    renderHook(() => useThemeUpdateSync());
    announceThemeUpdate("p1");
    await settle();
    expect(dropThemeDerivedData).not.toHaveBeenCalled();

    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(dropThemeDerivedData.mock.calls).toEqual([["p1"]]));

    getActiveProject.mockClear();
    window.dispatchEvent(new Event("focus"));
    expect(getActiveProject).not.toHaveBeenCalled();
  });

  it("refreshes the open editor and settings too, and says what could not be kept", async () => {
    refreshAfterThemeUpdate.mockResolvedValue({ complete: true, settingRemoved: true, areaRemoved: true });
    renderHook(() => useThemeUpdateSync());
    announceThemeUpdate("p1");
    await waitFor(() =>
      expect(showToast.mock.calls).toEqual([
        ["themeSettings.toasts.settingRemoved", "warning"],
        ["pageEditor.sharedAreaRemoved", "warning"],
      ]),
    );
    expect(refreshAfterThemeUpdate).toHaveBeenCalledWith("p1");
  });

  it("tries again on focus when part of the refresh could not be read", async () => {
    refreshAfterThemeUpdate.mockResolvedValueOnce({ complete: false, settingRemoved: false, areaRemoved: false });
    renderHook(() => useThemeUpdateSync());
    announceThemeUpdate("p1");
    await waitFor(() => expect(refreshAfterThemeUpdate).toHaveBeenCalledTimes(1));
    await settle();
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(refreshAfterThemeUpdate).toHaveBeenCalledTimes(2));
    await settle();
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(refreshAfterThemeUpdate).toHaveBeenCalledTimes(2);
  });
});
