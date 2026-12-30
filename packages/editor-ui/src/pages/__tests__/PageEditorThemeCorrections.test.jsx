// @vitest-environment jsdom
/**
 * A save from the page editor can send site settings the server refuses; it
 * resets them to their defaults. The editor must say so, naming each setting,
 * as the Site settings page does.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, act } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key, options) => (options?.label ? `${key}(${options.label})` : key) }),
}));
vi.mock("../../hooks/useThemeLocale", () => ({ useThemeLocale: () => ({ tTheme: (key) => key }) }));
vi.mock("../../hooks/useNavigationGuard", () => ({ default: () => {} }));
vi.mock("../../hooks/useDeleteKeyShortcut", () => ({ default: () => {} }));
vi.mock("../../lib/activeProjectId", () => ({ getActiveProjectId: () => "p1", registerProjectStore: () => {} }));
vi.mock("../../components/pageEditor/WidgetList", () => ({ default: () => <div data-testid="widget-list" /> }));
vi.mock("../../components/pageEditor/PreviewPanel", () => ({ default: () => <div /> }));
vi.mock("../../components/pageEditor/SettingsPanel", () => ({ default: () => <div /> }));
vi.mock("../../components/pageEditor/EditorTopBar", () => ({ default: ({ children }) => <div>{children}</div> }));
vi.mock("../../components/pageEditor/ThemeSelector", () => ({ default: () => null }));

const page = { id: "about", name: "About", language: "en", widgets: {}, widgetsOrder: [] };
vi.mock("../../stores/pageStore", () => {
  const state = { page, loading: false, error: null, sharedAreas: {}, declaredAreas: [], idRepairs: null, loadPage: () => {} };
  const store = (selector) => (selector ? selector(state) : state);
  store.getState = () => state;
  return { default: store };
});
vi.mock("../../stores/projectStore", () => {
  const state = { activeProject: { id: "p1" } };
  const store = (selector) => (selector ? selector(state) : state);
  store.getState = () => state;
  return { default: store, useIsMultilang: () => false, useDefaultLanguage: () => "en" };
});
vi.mock("../../queries/previewManager", () => ({ getProjectWidgets: () => Promise.resolve([]) }));

const { default: PageEditor } = await import("../PageEditor.jsx");
const { default: useAutoSave } = await import("../../stores/saveStore.js");
const { default: useToastStore } = await import("../../stores/toastStore.js");

let showToast;
beforeEach(() => {
  showToast = vi.spyOn(useToastStore.getState(), "showToast");
});
afterEach(() => {
  showToast.mockRestore();
  useAutoSave.setState({ themeValuesCorrected: null });
});

describe("PageEditor — site settings a save reset", () => {
  it("names each reset setting in one warning, then clears the notice", async () => {
    const { rerender } = render(
      <MemoryRouter initialEntries={["/page-editor?pageId=about"]}>
        <Routes>
          <Route path="/page-editor" element={<PageEditor />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByTestId("widget-list");

    act(() => {
      useAutoSave.setState({
        themeValuesCorrected: {
          at: Date.now(),
          warnings: [
            { code: "VALUE_CORRECTED", id: "note", label: "Demo note" },
            { code: "VALUE_CORRECTED", id: "gap", label: "Gap" },
          ],
        },
      });
    });

    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        "themeSettings.toasts.valueCorrected(Demo note) themeSettings.toasts.valueCorrected(Gap)",
        "warning",
      ),
    );
    expect(useAutoSave.getState().themeValuesCorrected).toBe(null);
    expect(showToast).toHaveBeenCalledTimes(1);

    // Once cleared, the notice is not shown again.
    rerender(
      <MemoryRouter initialEntries={["/page-editor?pageId=about"]}>
        <Routes>
          <Route path="/page-editor" element={<PageEditor />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(showToast).toHaveBeenCalledTimes(1);
  });
});
