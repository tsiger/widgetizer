// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { MockBroadcastChannel } from "../../../packages/editor-ui/src/lib/__tests__/mockBroadcastChannel.js";
import { announceThemeUpdate } from "../../../packages/editor-ui/src/lib/themeUpdateChannel.js";
import useIconsStore from "@widgetizer/editor-ui/stores/iconsStore";

// The REAL <App/> is rendered with only the router swapped for an empty route,
// which proves the shell listens on every screen, not just in the editor: a tab
// on the project list keeps what it loaded in the editor before.
vi.mock("react-router-dom", async (importOriginal) => {
  const rr = await importOriginal();
  return { ...rr, createBrowserRouter: () => rr.createMemoryRouter([{ path: "*", element: <div /> }]) };
});
vi.mock("../components/layout/UpdateBanner", () => ({ default: () => null }));
vi.mock("../components/layout/LanguageInitializer", () => ({ default: () => null }));
vi.mock("../components/dev/DebugStatePanel", () => ({ default: () => null }));

afterEach(() => vi.unstubAllGlobals());

describe("OSS shell follows theme updates applied in other tabs", () => {
  it("drops what it kept from the updated project's theme", async () => {
    vi.stubGlobal("BroadcastChannel", MockBroadcastChannel);
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })),
    );
    const invalidateIcons = vi.spyOn(useIconsStore.getState(), "invalidate");
    const { default: App } = await import("../App.jsx");
    render(<App />);
    announceThemeUpdate("p1");
    await waitFor(() => expect(invalidateIcons).toHaveBeenCalledWith("p1"));
  }, 30_000);
});
