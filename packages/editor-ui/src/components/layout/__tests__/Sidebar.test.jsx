// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

// Sidebar pulls page existence from the query layer and the version footer from
// a build-time global — stub both so the test focuses on nav registration.
vi.mock("../../../queries/pageManager", () => ({ getAllPages: vi.fn().mockResolvedValue([]) }));
vi.mock("../../../queries/collectionManager", () => ({ getCollectionSchemas: vi.fn().mockResolvedValue([]) }));
vi.mock("../SidebarMeta", () => ({ default: () => null }));

import Sidebar from "../Sidebar.jsx";
import { getAllPages } from "../../../queries/pageManager";
import { onThemeRefreshFailed } from "../../../lib/themeUpdateListeners.js";
import useProjectStore from "../../../stores/projectStore";
import { PluginProvider } from "../../../extension/PluginProvider.jsx";
import { builtinNavPlugin } from "../../../extension/builtinNav.js";

function renderSidebar(plugins) {
  return render(
    <MemoryRouter>
      <PluginProvider plugins={plugins}>
        <Sidebar />
      </PluginProvider>
    </MemoryRouter>,
  );
}

describe("Sidebar (nav from registry)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("renders the built-in editor nav items (labels are i18n keys without a provider)", () => {
    renderSidebar([builtinNavPlugin]);
    for (const key of [
      "navigation.pages",
      "navigation.menus",
      "navigation.media",
      "navigation.settings",
      "navigation.exportSite",
      "navigation.sitePreview",
    ]) {
      expect(screen.getByText(key)).toBeInTheDocument();
    }
  });

  it("renders the group titles in NAV_GROUPS order", () => {
    renderSidebar([builtinNavPlugin]);
    expect(screen.getByText("navigation.site")).toBeInTheDocument();
    expect(screen.getByText("navigation.tools")).toBeInTheDocument();
  });

  it("renders plugin-contributed nav items alongside the built-ins", () => {
    const formsPlugin = {
      name: "forms",
      navItems: [{ id: "forms", labelKey: "Forms", path: "/forms", icon: () => null, group: "tools" }],
    };
    renderSidebar([builtinNavPlugin, formsPlugin]);
    expect(screen.getByText("Forms")).toBeInTheDocument();
  });

  it("names each item apart from its text, which a narrow window hides", () => {
    renderSidebar([builtinNavPlugin]);
    expect(screen.getByRole("link", { name: "navigation.media" })).toHaveAttribute("aria-label", "navigation.media");
    expect(screen.getByRole("button", { name: "navigation.sitePreview" })).toHaveAttribute(
      "aria-label",
      "navigation.sitePreview",
    );
  });
});

describe("Sidebar when the pages can't be read", () => {
  it("says so, so Site preview is offered again after a retry", async () => {
    const refreshFailed = vi.fn();
    const stop = onThemeRefreshFailed(refreshFailed);
    getAllPages.mockRejectedValueOnce(new Error("offline"));
    act(() => useProjectStore.setState({ activeProject: { id: "sidebar-p1" } }));
    renderSidebar([builtinNavPlugin]);
    await waitFor(() => expect(getAllPages).toHaveBeenCalled());
    await act(async () => {});
    expect(refreshFailed).toHaveBeenCalledWith("sidebar-p1");
    stop();
    act(() => useProjectStore.setState({ activeProject: null }));
  });
});
