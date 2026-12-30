// @vitest-environment jsdom
/**
 * The "Used in" labels name pages and collection items. When the page list
 * can't be loaded, the labels fall back to the bare sources and the screen
 * says so, instead of quietly showing `page:<uuid>`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

const getAllPages = vi.fn();
const getCollectionSchemas = vi.fn();
const getCollectionItems = vi.fn();
vi.mock("../../queries/pageManager", () => ({ getAllPages: (...a) => getAllPages(...a) }));
vi.mock("../../queries/collectionManager", () => ({
  getCollectionSchemas: (...a) => getCollectionSchemas(...a),
  getCollectionItems: (...a) => getCollectionItems(...a),
}));

const { default: useMediaUsageTitles } = await import("../useMediaUsageTitles.js");
const { default: useProjectStore } = await import("../../stores/projectStore");
const { notifyThemeUpdated, onThemeRefreshFailed } = await import("../../lib/themeUpdateListeners.js");

beforeEach(() => {
  getAllPages.mockReset();
  getCollectionSchemas.mockReset().mockResolvedValue([]);
  getCollectionItems.mockReset().mockResolvedValue([]);
});

const args = { project: { id: "p1" }, defaultLanguage: "en", languages: [] };

describe("useMediaUsageTitles", () => {
  it("names a page by its title", async () => {
    getAllPages.mockResolvedValue([{ id: "about", uuid: "u-1", name: "About", language: "en" }]);
    const onError = vi.fn();
    const { result } = renderHook(() => useMediaUsageTitles({ ...args, onError }));
    await waitFor(() => expect(result.current["page:u-1"]).toBe("About"));
    expect(onError).not.toHaveBeenCalled();
  });

  it("reports a page list that can't be loaded, and keeps the global labels", async () => {
    getAllPages.mockRejectedValue(Object.assign(new Error("Failed to get pages"), { code: "UNEXPECTED_REPLY" }));
    const onError = vi.fn();
    const { result } = renderHook(() => useMediaUsageTitles({ ...args, onError }));
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(result.current["global:root:header"]).toBeDefined();
    expect(result.current["page:u-1"]).toBeUndefined();
  });

  it("asks for nothing without a project", async () => {
    const { result } = renderHook(() => useMediaUsageTitles({ ...args, project: null, onError: vi.fn() }));
    expect(result.current).toEqual({});
    expect(getAllPages).not.toHaveBeenCalled();
  });

  it("names a page a theme update added, and keeps the titles when that read fails", async () => {
    const refreshFailed = vi.fn();
    onThemeRefreshFailed(refreshFailed);
    useProjectStore.setState({ activeProject: { id: "p1" } });
    getAllPages.mockResolvedValue([{ id: "about", uuid: "u-1", name: "About", language: "en" }]);
    const onError = vi.fn();
    const { result } = renderHook(() => useMediaUsageTitles({ ...args, onError }));
    await waitFor(() => expect(result.current["page:u-1"]).toBe("About"));

    getAllPages.mockRejectedValueOnce(new Error("offline"));
    await act(async () => notifyThemeUpdated("p1"));
    expect(refreshFailed.mock.calls).toEqual([["p1"]]);
    expect(result.current["page:u-1"]).toBe("About");
    expect(onError).not.toHaveBeenCalled();

    getAllPages.mockResolvedValue([{ id: "events", uuid: "u-2", name: "Events", language: "en" }]);
    await act(async () => notifyThemeUpdated("p1"));
    expect(result.current["page:u-2"]).toBe("Events");
  });

  it("keeps the item titles when a theme update's read misses some items", async () => {
    useProjectStore.setState({ activeProject: { id: "p1" } });
    const refreshFailed = vi.fn();
    onThemeRefreshFailed(refreshFailed);
    getAllPages.mockResolvedValue([]);
    getCollectionSchemas.mockResolvedValue([{ type: "news", displayName: "News" }]);
    getCollectionItems.mockResolvedValue([{ uuid: "i-1", title: "Launch day", slug: "launch-day" }]);
    const { result } = renderHook(() => useMediaUsageTitles({ ...args, onError: vi.fn() }));
    await waitFor(() => expect(result.current["collection:i-1"]).toContain("Launch day"));

    getCollectionItems.mockRejectedValueOnce(new Error("offline"));
    await act(async () => notifyThemeUpdated("p1"));
    expect(result.current["collection:i-1"]).toContain("Launch day");
    expect(refreshFailed.mock.calls).toEqual([["p1"]]);
  });
});
