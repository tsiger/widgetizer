// @vitest-environment jsdom
/**
 * The Image Sizes settings are always there; the text under their heading says
 * whether the open project uses them or its theme's own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const getThemeSettings = vi.fn();
let activeProject;
let projectLoading;

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key, options) => (options?.themeName ? `${key}:${options.themeName}` : key) }),
}));
vi.mock("@widgetizer/editor-ui/queries/themeManager", () => ({
  getThemeSettings: (...args) => getThemeSettings(...args),
}));
vi.mock("@widgetizer/editor-ui/stores/projectStore", () => ({
  default: (selector) => selector({ activeProject, loading: projectLoading }),
}));
vi.mock("@widgetizer/editor-ui/hooks/useGuardedFormPage", () => ({
  default: () => ({ getDirtyTitle: (title) => title }),
}));
vi.mock("@widgetizer/editor-ui/hooks/useAppSettings", () => ({
  default: () => ({
    settings: {},
    schema: {
      settings: { "media.sizes.small": { tab: "media", type: "number", label: "Small", group: "appSettings.groups.imageSizes" } },
    },
  }),
}));
vi.mock("@widgetizer/editor-ui/components/layout/PageLayout.jsx", () => ({ default: ({ children }) => children }));
vi.mock("@widgetizer/editor-ui/components/settings/SettingsRenderer.jsx", () => ({
  default: ({ setting }) => <label>{setting.label}</label>,
}));

const { default: AppSettings } = await import("../AppSettings.jsx");

const SCOPE = "appSettings.messages.imageSizesScope";
const FROM_THEME = /appSettings\.messages\.imageSizesFromTheme/;
const open = () =>
  render(
    <MemoryRouter>
      <AppSettings />
    </MemoryRouter>,
  );

beforeEach(() => {
  activeProject = { id: "p1", theme: "meridian" };
  projectLoading = false;
  getThemeSettings.mockReset();
});
afterEach(cleanup);

describe("the text under Image Sizes", () => {
  it("names the theme when the project's copy has its own sizes", async () => {
    getThemeSettings.mockResolvedValue({ name: "Meridian", settings: { imageSizes: { card: { width: 500 } } } });
    open();
    expect(await screen.findByText("appSettings.messages.imageSizesFromTheme:Meridian")).toBeTruthy();
    expect(getThemeSettings).toHaveBeenCalledWith("p1");
    expect(screen.queryByText(SCOPE)).toBeNull();
    expect(screen.getByText("Small")).toBeTruthy();
  });

  it("says where the sizes apply when the theme has none the app can use", async () => {
    getThemeSettings.mockResolvedValue({ name: "Arch", settings: { imageSizes: { card: { width: 99999 } } } });
    open();
    expect(await screen.findByText(SCOPE)).toBeTruthy();
    expect(screen.queryByText(FROM_THEME)).toBeNull();
    expect(screen.getByText("Small")).toBeTruthy();
  });

  it("says where the sizes apply with no project open, or a theme that can't be read", async () => {
    activeProject = null;
    open();
    expect(await screen.findByText(SCOPE)).toBeTruthy();
    expect(getThemeSettings).not.toHaveBeenCalled();
    cleanup();

    vi.spyOn(console, "error").mockImplementation(() => {});
    activeProject = { id: "p1", theme: "meridian" };
    getThemeSettings.mockRejectedValue(new Error("nope"));
    open();
    expect(await screen.findByText(SCOPE)).toBeTruthy();
  });

  it("says nothing while the open project is still loading", async () => {
    activeProject = null;
    projectLoading = true;
    open();
    await act(async () => {});
    expect(screen.getByText("Small")).toBeTruthy();
    expect(screen.queryByText(SCOPE)).toBeNull();
  });

  it("says nothing until the project's theme is known", async () => {
    let answer;
    getThemeSettings.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    open();
    expect(screen.queryByText(SCOPE)).toBeNull();
    answer({ settings: {} });
    await waitFor(() => expect(screen.getByText(SCOPE)).toBeTruthy());
  });
});
