/**
 * What an open editor, Site settings or preview tab does when another tab applied
 * a theme update: it takes the updated theme under the user's unsaved work, in
 * one step, and says what could not be kept.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../queries/pageManager", () => ({ getPage: vi.fn(), savePageContent: vi.fn().mockResolvedValue({}) }));
vi.mock("../../queries/previewManager", () => ({
  getGlobalWidgets: vi.fn(),
  saveGlobalWidget: vi.fn().mockResolvedValue({}),
  getProjectWidgets: vi.fn(),
}));
vi.mock("../../queries/sharedAreaManager", () => ({
  getSharedAreas: vi.fn(),
  saveSharedArea: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock("../../queries/themeManager", () => ({ getThemeSettings: vi.fn(), saveThemeSettingChanges: vi.fn() }));
vi.mock("../../queries/mediaManager", () => ({ invalidateMediaCache: vi.fn() }));
vi.mock("../../stores/projectStore", () => ({ default: { getState: () => ({ activeProject: { id: "p1" } }) } }));
vi.mock("../activeProjectId", () => ({ getActiveProjectId: () => "p1" }));

const { default: usePageStore } = await import("../../stores/pageStore");
const { default: useThemeStore } = await import("../../stores/themeStore");
const { default: useWidgetStore } = await import("../../stores/widgetStore");
const { default: useAutoSave } = await import("../../stores/saveStore");
const { getGlobalWidgets, getProjectWidgets } = await import("../../queries/previewManager");
const { getSharedAreas } = await import("../../queries/sharedAreaManager");
const { getThemeSettings, saveThemeSettingChanges } = await import("../../queries/themeManager");
const { refreshAfterThemeUpdate } = await import("../refreshAfterThemeUpdate.js");

const clone = (value) => JSON.parse(JSON.stringify(value));
const theme = (version, settings) => ({ version, settings: { global: { general: settings } } });
const OLD_THEME = theme("1.0.0", [
  { id: "accent", type: "color", value: "#111111" },
  { id: "banner", type: "text", value: "Hello" },
]);
const NEW_THEME = theme("1.1.0", [
  { id: "accent", type: "color", value: "#111111" },
  { id: "tagline", type: "text", default: "New" },
]);
const widget = (text = "Hi") => ({ type: "rich-text", settings: { text }, blocks: {}, blocksOrder: [] });
const area = (id, text) => ({ widgets: { [id]: widget(text) }, widgetsOrder: [id] });
const EMPTY = { widgets: {}, widgetsOrder: [] };
const declare = (...ids) => ids.map((id) => ({ id, label: id }));
const live = () => usePageStore.getState();
const temporal = () => usePageStore.temporal.getState();
const settingIds = () => useThemeStore.getState().settings.settings.global.general.map((s) => s.id);
const settingValue = (id) => useThemeStore.getState().settings.settings.global.general.find((s) => s.id === id)?.value;

function editPage(text) {
  const { page } = live();
  live().setPage({ ...page, widgets: { ...page.widgets, w1: widget(text) } });
  useAutoSave.getState().markWidgetModified("w1");
}
function editTheme(id, value) {
  live().updateThemeSetting("general", id, value);
  useAutoSave.getState().setThemeSettingsModified(true);
}
function undo() {
  temporal().undo();
  live().syncThemeStoreFromSnapshot();
  useAutoSave.getState().reconcileModifiedWidgets();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  useAutoSave.getState().reset();
  useAutoSave.setState({ isSaving: false, isAutoSaving: false, runningSave: null, queuedFollowUp: null });
  useThemeStore.getState().reset();
  useThemeStore.setState({ settings: clone(OLD_THEME), originalSettings: clone(OLD_THEME), loadedProjectId: "p1" });
  const page = { id: "home", name: "Home", language: "en", widgets: { w1: widget() }, widgetsOrder: ["w1"] };
  usePageStore.setState({
    page: clone(page),
    originalPage: clone(page),
    globalWidgets: { header: { type: "header", settings: { a: 1 }, blocks: {}, blocksOrder: [] }, footer: null },
    originalGlobalWidgets: { header: { type: "header", settings: { a: 1 }, blocks: {}, blocksOrder: [] }, footer: null },
    declaredAreas: declare("side"),
    retainedAreas: [],
    sharedAreas: { side: area("s1") },
    originalSharedAreas: { side: area("s1") },
    sharedAreasError: null,
    idRepairs: null,
    themeSettingsSnapshot: clone(OLD_THEME),
    themeRevision: 0,
    loadedProjectId: "p1",
    loading: false,
    error: null,
  });
  temporal().clear();
  useWidgetStore.setState({
    schemas: { "rich-text": { type: "rich-text" } },
    loadedProjectId: "p1",
    loadedLanguage: "",
    loading: false,
    error: null,
  });
  useWidgetStore.getState().resetSelection();
  getThemeSettings.mockResolvedValue(clone(NEW_THEME));
  getProjectWidgets.mockResolvedValue([{ type: "rich-text" }, { type: "testimonial" }]);
  getGlobalWidgets.mockResolvedValue({ header: { settings: { a: 1 } }, footer: { settings: { f: 1 } } });
  getSharedAreas.mockResolvedValue({
    declared: declare("side", "before_footer"),
    retained: [],
    areas: { side: area("s1"), before_footer: area("b1", "From the theme") },
  });
});

describe("a clean editor", () => {
  it("takes the new settings, widgets, areas and footer, with nothing unsaved and one preview reload", async () => {
    const result = await refreshAfterThemeUpdate("p1");
    expect(result).toEqual({ complete: true, settingRemoved: false, areaRemoved: false });
    expect(settingIds()).toEqual(["accent", "tagline"]);
    expect(Object.keys(useWidgetStore.getState().schemas)).toEqual(["rich-text", "testimonial"]);
    expect(live().declaredAreas.map((a) => a.id)).toEqual(["side", "before_footer"]);
    expect(live().sharedAreas.before_footer).toEqual(area("b1", "From the theme"));
    expect(live().globalWidgets.footer.settings).toEqual({ f: 1 });
    expect(live().themeRevision).toBe(1);
    expect(useAutoSave.getState().hasUnsavedChanges()).toBe(false);
    expect(temporal().pastStates).toHaveLength(0);
  });

  it("asks for the widgets and areas in the languages the editor shows", async () => {
    usePageStore.setState({ page: { ...live().page, language: "el" } });
    useWidgetStore.setState({ loadedLanguage: "el" });
    await refreshAfterThemeUpdate("p1");
    expect(getProjectWidgets).toHaveBeenCalledWith("el");
    expect(getSharedAreas).toHaveBeenCalledWith("el");
    expect(getGlobalWidgets).toHaveBeenCalledWith("el");
  });

  it("reads nothing for a project this tab doesn't hold", async () => {
    expect(await refreshAfterThemeUpdate("p2")).toEqual({ complete: true, settingRemoved: false, areaRemoved: false });
    expect(getThemeSettings).not.toHaveBeenCalled();
    expect(getSharedAreas).not.toHaveBeenCalled();
    expect(getProjectWidgets).not.toHaveBeenCalled();
    expect(live().themeRevision).toBe(0);
  });
});

describe("unsaved work", () => {
  it("keeps page, header, area and settings edits, still unsaved", async () => {
    editPage("Typed");
    live().updateGlobalWidget("header", { settings: { a: 2 } });
    live().setSharedArea("side", area("s1", "Mine"));
    editTheme("accent", "#222222");
    await refreshAfterThemeUpdate("p1");
    expect(live().page.widgets.w1.settings.text).toBe("Typed");
    expect(live().globalWidgets.header.settings.a).toBe(2);
    expect(live().sharedAreas.side.widgets.s1.settings.text).toBe("Mine");
    expect(settingValue("accent")).toBe("#222222");
    expect(useThemeStore.getState().hasUnsavedThemeChanges()).toBe(true);
    expect(useAutoSave.getState().hasUnsavedPageChanges()).toBe(true);
  });

  it("keeps what is typed while the update is being read", async () => {
    let answer;
    getThemeSettings.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const refresh = refreshAfterThemeUpdate("p1");
    await vi.waitFor(() => expect(getThemeSettings).toHaveBeenCalled());
    editTheme("accent", "#333333");
    editPage("Later");
    answer(clone(NEW_THEME));
    await refresh;
    expect(settingValue("accent")).toBe("#333333");
    expect(live().page.widgets.w1.settings.text).toBe("Later");
  });

  it("says when an edited setting is gone", async () => {
    editTheme("banner", "Mine");
    expect((await refreshAfterThemeUpdate("p1")).settingRemoved).toBe(true);
    expect(settingIds()).toEqual(["accent", "tagline"]);
  });

  it("leaves nothing unsaved when the only edit was to a setting that is gone", async () => {
    editTheme("banner", "Mine");
    await refreshAfterThemeUpdate("p1");
    expect(useAutoSave.getState().hasUnsavedChanges()).toBe(false);
  });

  it("stays unsaved when another edited setting is still there", async () => {
    editTheme("banner", "Mine");
    editTheme("accent", "#222222");
    await refreshAfterThemeUpdate("p1");
    expect(useAutoSave.getState().themeSettingsModified).toBe(true);
  });

  it("drops an area the theme no longer has, and says so only when it had unsaved changes", async () => {
    getSharedAreas.mockResolvedValue({ declared: [], retained: [{ id: "side" }], areas: { side: area("s1") } });
    expect((await refreshAfterThemeUpdate("p1")).areaRemoved).toBe(false);
    expect(live().sharedAreas).toEqual({});
    expect(live().retainedAreas).toEqual([{ id: "side", widgetCount: 1 }]);
  });

  it("forgets the changes to an area that is gone, and the selection in it", async () => {
    live().setSharedArea("side", area("s1", "Mine"));
    useAutoSave.getState().markWidgetModified("area:side");
    useWidgetStore.getState().setSelectedWidgetId("s1");
    getSharedAreas.mockResolvedValue({ declared: [], retained: [{ id: "side" }], areas: { side: area("s1") } });
    expect((await refreshAfterThemeUpdate("p1")).areaRemoved).toBe(true);
    expect(useAutoSave.getState().hasUnsavedChanges()).toBe(false);
    expect(useWidgetStore.getState().selectedWidgetId).toBeNull();
  });

  it("keeps a selection on the page", async () => {
    useWidgetStore.getState().setSelectedWidgetId("w1");
    await refreshAfterThemeUpdate("p1");
    expect(useWidgetStore.getState().selectedWidgetId).toBe("w1");
  });
});

describe("shared area content", () => {
  it("takes the starting content of an area this tab holds empty", async () => {
    usePageStore.setState({ sharedAreas: { side: clone(EMPTY) }, originalSharedAreas: { side: clone(EMPTY) } });
    temporal().clear();
    await refreshAfterThemeUpdate("p1");
    expect(live().sharedAreas.side).toEqual(area("s1"));
    expect(live().originalSharedAreas.side).toEqual(area("s1"));
  });

  it("leaves an area the user emptied as it is", async () => {
    live().setSharedArea("side", clone(EMPTY));
    await refreshAfterThemeUpdate("p1");
    expect(live().sharedAreas.side).toEqual(EMPTY);
    expect(live().originalSharedAreas.side).toEqual(area("s1"));
  });

  it("renames a new area's widget whose id this page, or its undo history, already uses", async () => {
    live().setPage({ ...live().page, widgets: { w1: widget(), b1: widget("Page") }, widgetsOrder: ["w1", "b1"] });
    live().setPage({ ...live().page, widgets: { w1: widget() }, widgetsOrder: ["w1"] });
    await refreshAfterThemeUpdate("p1");
    const [id] = live().sharedAreas.before_footer.widgetsOrder;
    expect(id).not.toBe("b1");
    expect(live().sharedAreas.before_footer.widgets[id].settings.text).toBe("From the theme");
    expect(live().idRepairs.widgets).toEqual([{ owner: "area:before_footer", from: "b1", to: id }]);
    undo();
    expect(live().page.widgets.b1.settings.text).toBe("Page");
    expect(live().sharedAreas.before_footer.widgetsOrder).toEqual([id]);
  });
});

describe("undo history", () => {
  it("still undoes edits made before the update, on the new theme", async () => {
    editPage("First");
    editTheme("accent", "#222222");
    await refreshAfterThemeUpdate("p1");

    undo();
    expect(settingValue("accent")).toBe("#111111");
    expect(settingIds()).toEqual(["accent", "tagline"]);
    expect(live().page.widgets.w1.settings.text).toBe("First");

    undo();
    expect(live().page.widgets.w1.settings.text).toBe("Hi");
    expect(live().globalWidgets.footer.settings).toEqual({ f: 1 });
    expect(Object.keys(live().sharedAreas)).toEqual(["side", "before_footer"]);
    expect(useAutoSave.getState().hasUnsavedChanges()).toBe(false);

    temporal().redo();
    expect(Object.keys(live().sharedAreas)).toEqual(["side", "before_footer"]);
  });

  it("has no step left for an edit that went with its area or setting", async () => {
    editPage("First");
    live().setSharedArea("side", area("s1", "Mine"));
    editTheme("banner", "Mine");
    getSharedAreas.mockResolvedValue({ declared: [], retained: [], areas: {} });
    await refreshAfterThemeUpdate("p1");
    expect(temporal().pastStates).toHaveLength(1);
    undo();
    expect(live().page.widgets.w1.settings.text).toBe("Hi");
  });

  it("has nothing to redo for an undone edit that went with its area, and keeps the redo of another", async () => {
    live().setSharedArea("side", area("s1", "Mine"));
    editPage("First");
    undo();
    undo();
    getSharedAreas.mockResolvedValue({ declared: [], retained: [], areas: {} });
    await refreshAfterThemeUpdate("p1");
    expect(temporal().futureStates).toHaveLength(1);
    temporal().redo();
    expect(live().page.widgets.w1.settings.text).toBe("First");
  });

  it("does not bring back an area that is gone", async () => {
    live().setSharedArea("side", area("s1", "Mine"));
    editPage("First");
    getSharedAreas.mockResolvedValue({ declared: [], retained: [], areas: {} });
    await refreshAfterThemeUpdate("p1");
    undo();
    undo();
    expect(live().sharedAreas).toEqual({});
  });
});

describe("a read that fails", () => {
  it("keeps the areas, header and footer, takes the rest and reports it incomplete", async () => {
    getSharedAreas.mockRejectedValue(new Error("offline"));
    getGlobalWidgets.mockRejectedValue(new Error("offline"));
    expect((await refreshAfterThemeUpdate("p1")).complete).toBe(false);
    expect(live().sharedAreas).toEqual({ side: area("s1") });
    expect(live().sharedAreasError).toBeNull();
    expect(live().globalWidgets.header.settings).toEqual({ a: 1 });
    expect(settingIds()).toEqual(["accent", "tagline"]);
    expect(live().themeRevision).toBe(1);
  });

  it("keeps the settings and widgets", async () => {
    getThemeSettings.mockRejectedValue(new Error("offline"));
    getProjectWidgets.mockRejectedValue(new Error("offline"));
    expect((await refreshAfterThemeUpdate("p1")).complete).toBe(false);
    expect(settingIds()).toEqual(["accent", "banner"]);
    expect(Object.keys(useWidgetStore.getState().schemas)).toEqual(["rich-text"]);
    expect(useWidgetStore.getState().error).toBeNull();
  });
});

describe("trying again after a failed read", () => {
  it("renders the previews again only once everything could be read", async () => {
    getSharedAreas.mockRejectedValue(new Error("offline"));
    await refreshAfterThemeUpdate("p1");
    await refreshAfterThemeUpdate("p1", { retry: true });
    expect(live().themeRevision).toBe(1);
    getSharedAreas.mockResolvedValue({ declared: declare("side"), retained: [], areas: { side: area("s1") } });
    expect((await refreshAfterThemeUpdate("p1", { retry: true })).complete).toBe(true);
    expect(live().themeRevision).toBe(2);
  });
});

describe("saves and loads under way", () => {
  it("waits for a running save, and reads again when one ran while it was reading", async () => {
    let answerRead;
    getThemeSettings.mockImplementationOnce(() => new Promise((resolve) => (answerRead = resolve)));
    const refresh = refreshAfterThemeUpdate("p1");
    await vi.waitFor(() => expect(getThemeSettings).toHaveBeenCalledTimes(1));

    editTheme("accent", "#222222");
    const saved = clone(NEW_THEME);
    saved.settings.global.general[0].value = "#222222";
    let answerSave;
    saveThemeSettingChanges.mockImplementationOnce(() => new Promise((resolve) => (answerSave = resolve)));
    const save = useAutoSave.getState().save();
    await vi.waitFor(() => expect(saveThemeSettingChanges).toHaveBeenCalled());
    answerRead(clone(NEW_THEME)); // read before the save landed: holds the old accent
    getThemeSettings.mockResolvedValue(saved);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(live().themeRevision).toBe(0);

    answerSave({ theme: saved, warnings: [] });
    await save;
    await refresh;
    expect(getThemeSettings).toHaveBeenCalledTimes(2);
    expect(settingValue("accent")).toBe("#222222");
    expect(useAutoSave.getState().hasUnsavedChanges()).toBe(false);
  });

  it("replaces a widget load that started before the update", async () => {
    let answerOld;
    getProjectWidgets.mockImplementationOnce(() => new Promise((resolve) => (answerOld = resolve)));
    const load = useWidgetStore.getState().loadSchemas("");
    await refreshAfterThemeUpdate("p1");
    answerOld([{ type: "rich-text" }]);
    await load;
    expect(Object.keys(useWidgetStore.getState().schemas)).toEqual(["rich-text", "testimonial"]);
    expect(useWidgetStore.getState().loading).toBe(false);
  });

  it("leaves a page opened meanwhile alone until it has read for that page", async () => {
    let answer;
    getSharedAreas.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const refresh = refreshAfterThemeUpdate("p1");
    await vi.waitFor(() => expect(getSharedAreas).toHaveBeenCalledTimes(1));
    usePageStore.setState({ activeLoadId: live().activeLoadId + 1, page: { ...live().page, language: "el" } });
    answer({ declared: [], retained: [], areas: {} });
    await refresh;
    expect(getSharedAreas).toHaveBeenLastCalledWith("el");
    expect(Object.keys(live().sharedAreas)).toEqual(["side", "before_footer"]);
  });
});
