// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, fireEvent, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { PluginProvider } from "../../../extension/PluginProvider.jsx";
import EditorTopBar from "../EditorTopBar.jsx";
import useAutoSave from "../../../stores/saveStore.js";
import usePageStore from "../../../stores/pageStore.js";
import useProjectStore from "../../../stores/projectStore.js";
import useToastStore from "../../../stores/toastStore.js";
import { notifyThemeUpdated, onThemeRefreshFailed } from "../../../lib/themeUpdateListeners.js";

const getAllPages = vi.fn().mockResolvedValue([]);
const createPageLanguageVersion = vi.fn();
const navigate = vi.fn();
vi.mock("../../../queries/pageManager", () => ({
  getAllPages: (...args) => getAllPages(...args),
  createPageLanguageVersion: (...args) => createPageLanguageVersion(...args),
}));

// The language controls read the real project store, so each test says what
// kind of site it is rather than leaning on whatever ran before it.
const setSiteLanguages = (languages) =>
  useProjectStore.setState({ activeProject: { id: "p1", defaultLanguage: "en", languages } });
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal()),
  useNavigate: () => navigate,
}));

function renderTopBar() {
  return render(
    <MemoryRouter>
      <PluginProvider>
        <EditorTopBar pageName="Home" pageId="home" />
      </PluginProvider>
    </MemoryRouter>,
  );
}

describe("EditorTopBar undo/redo dirty-tracking", () => {
  it("reconciles modifiedWidgets after Ctrl+Z (undo) so a revert-to-clean isn't left falsely dirty", () => {
    const reconcileModifiedWidgets = vi.fn();
    useAutoSave.setState({ reconcileModifiedWidgets });
    usePageStore.temporal.setState({ pastStates: [{ page: { id: "home", widgets: {} } }], futureStates: [] });
    renderTopBar();
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(reconcileModifiedWidgets).toHaveBeenCalled();
  });

  // Holding Shift makes the browser report a capital "Z".
  it("redoes on Ctrl+Shift+Z and reconciles modifiedWidgets", () => {
    const reconcileModifiedWidgets = vi.fn();
    useAutoSave.setState({ reconcileModifiedWidgets });
    usePageStore.temporal.setState({ pastStates: [], futureStates: [{ page: { id: "home", widgets: {} } }] });
    renderTopBar();
    fireEvent.keyDown(window, { key: "Z", ctrlKey: true, shiftKey: true });
    expect(usePageStore.temporal.getState().futureStates).toHaveLength(0);
    expect(reconcileModifiedWidgets).toHaveBeenCalled();
  });
});

describe("EditorTopBar manual-save failure handling", () => {
  // The new saveStore's save(false) REJECTS on genuine failure (the old store
  // swallowed with console.error); both manual callsites below are fire-and-forget,
  // so an unhandled rejection would otherwise surface as an unhandled promise
  // rejection instead of a logged error.
  it("logs and does not throw when the Save button's manual save rejects", async () => {
    const error = new Error("boom");
    const save = vi.fn().mockRejectedValue(error);
    useAutoSave.setState({ save, hasUnsavedChanges: () => true, isSaving: false });
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    renderTopBar();
    fireEvent.click(screen.getByTitle("pageEditor.toolbar.save (Ctrl+S)"));
    await vi.waitFor(() => expect(consoleErrorSpy).toHaveBeenCalledWith("Failed to save:", error));
    consoleErrorSpy.mockRestore();
  });

  it("logs and does not throw when Ctrl+S's manual save rejects", async () => {
    const error = new Error("boom");
    const save = vi.fn().mockRejectedValue(error);
    useAutoSave.setState({ save, hasUnsavedChanges: () => true, isSaving: false });
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    renderTopBar();
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    await vi.waitFor(() => expect(consoleErrorSpy).toHaveBeenCalledWith("Failed to save:", error));
    consoleErrorSpy.mockRestore();
  });

  it("saves on Ctrl+S with Caps Lock on", async () => {
    const save = vi.fn().mockResolvedValue({ status: "success" });
    useAutoSave.setState({ save, hasUnsavedChanges: () => true, isSaving: false });
    renderTopBar();
    fireEvent.keyDown(window, { key: "S", ctrlKey: true });
    await vi.waitFor(() => expect(save).toHaveBeenCalled());
  });
});

// A slug is unique per language, so the switcher would otherwise list the same
// name twice and open whichever the default language holds.
describe("EditorTopBar manual save while saving is suspended", () => {
  // save(false) resolves { status: "suspended" } rather than rejecting, so the
  // failure branch never sees it; without a toast the click would do nothing.
  it("tells the user when the Save button's save is refused because saving is off", async () => {
    const save = vi.fn().mockResolvedValue({ status: "suspended" });
    useAutoSave.setState({ save, hasUnsavedChanges: () => true, isSaving: false });
    const showToast = vi.spyOn(useToastStore.getState(), "showToast");
    renderTopBar();
    fireEvent.click(screen.getByTitle("pageEditor.toolbar.save (Ctrl+S)"));
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith("pageEditor.toolbar.saveSuspended", "error"));
    showToast.mockRestore();
  });

  it("tells the user when Ctrl+S's save is refused because saving is off", async () => {
    const save = vi.fn().mockResolvedValue({ status: "suspended" });
    useAutoSave.setState({ save, hasUnsavedChanges: () => true, isSaving: false });
    const showToast = vi.spyOn(useToastStore.getState(), "showToast");
    renderTopBar();
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith("pageEditor.toolbar.saveSuspended", "error"));
    showToast.mockRestore();
  });

  it("says nothing extra when the save succeeds", async () => {
    const save = vi.fn().mockResolvedValue({ status: "success" });
    useAutoSave.setState({ save, hasUnsavedChanges: () => true, isSaving: false });
    const showToast = vi.spyOn(useToastStore.getState(), "showToast");
    renderTopBar();
    fireEvent.click(screen.getByTitle("pageEditor.toolbar.save (Ctrl+S)"));
    await vi.waitFor(() => expect(save).toHaveBeenCalled());
    await Promise.resolve();
    expect(showToast).not.toHaveBeenCalled();
    showToast.mockRestore();
  });
});

describe("EditorTopBar page switcher across languages", () => {
  const PAGES = [
    { id: "about", slug: "about", name: "About", language: "en" },
    { id: "careers", slug: "careers", name: "Careers", language: "en" },
    { id: "sxetika", slug: "sxetika", name: "Sxetika", language: "el" },
    { id: "kariera", slug: "kariera", name: "Kariera", language: "el" },
  ];

  // The switcher only appears once its list holds more than one page, and the
  // list arrives after mount.
  const openSwitcher = async () => fireEvent.click(await screen.findByRole("button", { name: /Sxetika/ }));

  const renderFor = (pageLanguage) =>
    render(
      <MemoryRouter>
        <PluginProvider>
          <EditorTopBar pageName="Sxetika" pageId="sxetika" pageLanguage={pageLanguage} />
        </PluginProvider>
      </MemoryRouter>,
    );

  it("lists only the pages of the language being edited, and opens them in it", async () => {
    setSiteLanguages(["el"]);
    getAllPages.mockResolvedValue(PAGES);
    navigate.mockReset();
    renderFor("el");
    await openSwitcher();

    expect(screen.getByText("Kariera")).toBeTruthy();
    expect(screen.queryByText("About")).toBeNull();
    expect(screen.queryByText("Careers")).toBeNull();

    fireEvent.click(screen.getByText("Kariera"));
    expect(navigate).toHaveBeenCalledWith("/page-editor?pageId=kariera&language=el");
  });

  it("keeps every page, and adds no language, when the site has one", async () => {
    setSiteLanguages([]);
    getAllPages.mockResolvedValue(PAGES.filter((page) => page.language === "en"));
    navigate.mockReset();
    renderFor(undefined);
    await openSwitcher();

    expect(screen.getByText("About")).toBeTruthy();
    fireEvent.click(screen.getByText("Careers"));
    expect(navigate).toHaveBeenCalledWith("/page-editor?pageId=careers");
  });
});

// The whole translation workflow from inside the editor: jump to a sibling, or
// create the one that is missing. Siblings are found by translation group, so a
// source that records none of its own is matched by its uuid.
describe("EditorTopBar language menu", () => {
  const EN_ABOUT = { id: "about", slug: "about", uuid: "u-about", name: "About", language: "en" };
  const EL_ABOUT = {
    id: "sxetika",
    slug: "sxetika",
    uuid: "u-el-about",
    translationGroupId: "u-about",
    name: "Sxetika",
    language: "el",
  };
  const EN_ALONE = { id: "careers", slug: "careers", uuid: "u-careers", name: "Careers", language: "en" };

  const renderFor = (page) => {
    usePageStore.setState({ page });
    return render(
      <MemoryRouter>
        <PluginProvider>
          <EditorTopBar pageName={page.name} pageId={page.id} pageLanguage={page.language} />
        </PluginProvider>
      </MemoryRouter>,
    );
  };

  const openMenu = () => fireEvent.click(screen.getByRole("button", { name: "pageEditor.languages.menuLabel" }));

  beforeEach(() => {
    getAllPages.mockReset().mockResolvedValue([EN_ABOUT, EL_ABOUT, EN_ALONE]);
    createPageLanguageVersion.mockReset();
    navigate.mockReset();
    setSiteLanguages(["el"]);
  });

  it("opens the sibling that exists, by its own slug and language", async () => {
    renderFor(EN_ABOUT);
    openMenu();

    fireEvent.click((await screen.findByText("Ελληνικά")).closest("button"));
    expect(navigate).toHaveBeenCalledWith("/page-editor?pageId=sxetika&language=el");
  });

  it("creates the missing one from the page being edited, then opens it", async () => {
    createPageLanguageVersion.mockResolvedValue({ id: "kariera", slug: "kariera", language: "el" });
    renderFor(EN_ALONE);
    openMenu();

    fireEvent.click(await screen.findByRole("button", { name: "common.languages.create" }));

    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith("/page-editor?pageId=kariera&language=el"));
    expect(createPageLanguageVersion).toHaveBeenCalledWith("careers", {
      targetLanguage: "el",
      sourceLanguage: "en",
    });
  });

  it("stays put when the server refuses", async () => {
    createPageLanguageVersion.mockRejectedValue(new Error("nope"));
    renderFor(EN_ALONE);
    openMenu();

    fireEvent.click(await screen.findByRole("button", { name: "common.languages.create" }));
    await vi.waitFor(() => expect(createPageLanguageVersion).toHaveBeenCalled());
    expect(navigate).not.toHaveBeenCalled();
  });

  // Creating a version normally navigates away; a navigation guard can cancel
  // that, and the menu would otherwise still offer to create it (a 409).
  it("counts a version it just created even when nothing navigated", async () => {
    const version = { id: "kariera", slug: "kariera", uuid: "u-new", translationGroupId: "u-careers", language: "el" };
    createPageLanguageVersion.mockResolvedValue(version);
    navigate.mockImplementation(() => {}); // a guard that refuses to leave
    renderFor(EN_ALONE);
    openMenu();

    fireEvent.click(await screen.findByRole("button", { name: "common.languages.create" }));
    // Wait for the whole create to settle: the attempt to leave is what closes
    // the menu, so re-opening before it lands would just close it again.
    await vi.waitFor(() => expect(navigate).toHaveBeenCalled());

    openMenu();
    const greek = (await screen.findByText("Ελληνικά")).closest("button");
    expect(greek.getAttribute("aria-label")).toBe("common.languages.open");
    expect(screen.queryByRole("button", { name: "common.languages.create" })).toBeNull();
  });

  it("is not there at all while the site has one language", () => {
    setSiteLanguages([]);
    renderFor(EN_ABOUT);
    expect(screen.queryByRole("button", { name: "pageEditor.languages.menuLabel" })).toBeNull();
  });
});

// Until the page list has arrived, the menu cannot know which versions exist.
// It used to offer every language for creation meanwhile, the page's own
// included, and both offers were refused by the server.
describe("EditorTopBar language menu before it knows the versions", () => {
  const EN_ABOUT = { id: "about", slug: "about", uuid: "u-about", name: "About", language: "en" };

  const renderFor = (page) => {
    usePageStore.setState({ page });
    return render(
      <MemoryRouter>
        <PluginProvider>
          <EditorTopBar pageName={page.name} pageId={page.id} pageLanguage={page.language} />
        </PluginProvider>
      </MemoryRouter>,
    );
  };
  const openMenu = () => fireEvent.click(screen.getByRole("button", { name: "pageEditor.languages.menuLabel" }));

  beforeEach(() => {
    navigate.mockReset();
    createPageLanguageVersion.mockReset();
    setSiteLanguages(["el"]);
  });

  it("shows the page's own language as the current one, never as something to create", () => {
    getAllPages.mockReset().mockReturnValue(new Promise(() => {})); // still loading
    renderFor(EN_ABOUT);
    openMenu();

    expect(document.querySelector('[aria-current="true"]').textContent).toContain("English");
    expect(screen.queryByRole("button", { name: "common.languages.create" })).toBeNull();
  });

  it("does not offer to create another language while the list is loading", () => {
    getAllPages.mockReset().mockReturnValue(new Promise(() => {}));
    renderFor(EN_ABOUT);
    openMenu();

    expect(screen.getByRole("button", { name: "common.languages.checking" }).disabled).toBe(true);
  });

  it("keeps not offering it when the list could not be loaded", async () => {
    getAllPages.mockReset().mockRejectedValue(new Error("offline"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    renderFor(EN_ABOUT);
    openMenu();

    const unknown = await screen.findByRole("button", { name: "common.languages.unknown" });
    expect(unknown.disabled).toBe(true);
    fireEvent.click(unknown);
    expect(createPageLanguageVersion).not.toHaveBeenCalled();
  });

  it("offers it when a refresh after a theme update loaded the list before the first load failed", async () => {
    let failFirst;
    getAllPages.mockReset().mockImplementationOnce(() => new Promise((_, reject) => (failFirst = reject)));
    renderFor(EN_ABOUT);
    openMenu();
    getAllPages.mockResolvedValue([EN_ABOUT]);
    await act(async () => notifyThemeUpdated("p1"));
    await act(async () => failFirst(new Error("offline")));
    expect(screen.queryByRole("button", { name: "common.languages.unknown" })).toBeNull();
    expect(screen.queryByRole("button", { name: "common.languages.checking" })).toBeNull();
  });
});

// The pages list keeps its language tab in the URL; going back from the editor
// names the page's language so the list opens on the tab the user came from.
describe("EditorTopBar back to pages", () => {
  const renderFor = (pageLanguage) =>
    render(
      <MemoryRouter>
        <PluginProvider>
          <EditorTopBar pageName="Sxetika" pageId="sxetika" pageLanguage={pageLanguage} />
        </PluginProvider>
      </MemoryRouter>,
    );

  beforeEach(() => {
    navigate.mockReset();
    getAllPages.mockReset().mockResolvedValue([]);
  });

  it("returns to the list on the page's language tab", () => {
    setSiteLanguages(["el"]);
    renderFor("el");
    fireEvent.click(screen.getByTitle("pageEditor.toolbar.backToPages"));
    expect(navigate).toHaveBeenCalledWith("/pages?language=el");
  });

  it("returns to the bare list on a single-language site", () => {
    setSiteLanguages([]);
    renderFor(undefined);
    fireEvent.click(screen.getByTitle("pageEditor.toolbar.backToPages"));
    expect(navigate).toHaveBeenCalledWith("/pages");
  });
});

// The site settings save after the page, so a refusal of theirs must not tell
// the user the page uses the missing image.
describe("EditorTopBar save refusals", () => {
  const original = useAutoSave.getState();
  afterEach(() => useAutoSave.setState({ save: original.save, hasUnsavedChanges: original.hasUnsavedChanges }));

  async function refuseWith(err) {
    useToastStore.setState({ toasts: [] });
    useAutoSave.setState({ save: vi.fn().mockRejectedValue(err), hasUnsavedChanges: () => true });
    vi.spyOn(console, "error").mockImplementation(() => {});
    renderTopBar();
    fireEvent.click(screen.getByTitle("pageEditor.toolbar.save (Ctrl+S)"));
    await vi.waitFor(() => expect(useToastStore.getState().toasts.length).toBe(1));
    return useToastStore.getState().toasts[0].message;
  }

  it("names the site settings when they were the part refused", async () => {
    const err = Object.assign(new Error("missing"), { code: "MEDIA_REFERENCE_MISSING", savePart: "theme" });
    expect(await refuseWith(err)).toBe("pageEditor.mediaUsage.missingSiteSettings");
  });

  it("names the page when the page was refused", async () => {
    const err = Object.assign(new Error("missing"), { code: "MEDIA_REFERENCE_MISSING" });
    expect(await refuseWith(err)).toBe("pageEditor.mediaUsage.missing");
  });
});

describe("EditorTopBar page switcher after a theme update", () => {
  it("lists the pages the update added, and keeps the list when that read fails", async () => {
    const refreshFailed = vi.fn();
    onThemeRefreshFailed(refreshFailed);
    setSiteLanguages([]);
    getAllPages.mockResolvedValue([{ id: "home", slug: "home", name: "Home", language: "en" }]);
    renderTopBar();
    fireEvent.click(await screen.findByRole("button", { name: /Home/ }));
    const names = () => document.body.textContent;

    getAllPages.mockRejectedValueOnce(new Error("offline"));
    await act(async () => notifyThemeUpdated("p1"));
    expect(refreshFailed.mock.calls).toEqual([["p1"]]);
    getAllPages.mockResolvedValue([
      { id: "home", slug: "home", name: "Home", language: "en" },
      { id: "events", slug: "events", name: "Events", language: "en" },
    ]);
    await act(async () => notifyThemeUpdated("p1"));
    expect(names()).toContain("Events");
  });
});
