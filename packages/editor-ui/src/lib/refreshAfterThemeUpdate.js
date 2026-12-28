import { getProjectWidgets } from "../queries/previewManager.js";
import { getThemeSettings } from "../queries/themeManager.js";
import usePageStore, { fetchGlobalWidgets, readSharedAreas } from "../stores/pageStore.js";
import useAutoSave, { changedAreaIds } from "../stores/saveStore.js";
import useThemeStore from "../stores/themeStore.js";
import useWidgetStore, { areaModifiedKey } from "../stores/widgetStore.js";

/** What this tab holds of the project now, each part null when it holds none. */
function held(projectId) {
  const theme = useThemeStore.getState();
  const widgets = useWidgetStore.getState();
  const page = usePageStore.getState();
  return {
    theme: theme.loadedProjectId === projectId && theme.settings ? theme : null,
    widgets: widgets.loadedProjectId === projectId ? widgets : null,
    page: page.loadedProjectId === projectId && page.page ? page : null,
  };
}

/** Whether a save, or a load that may have read the old theme, is under way. */
function isBusy(projectId) {
  const theme = useThemeStore.getState();
  const page = usePageStore.getState();
  return Boolean(
    useAutoSave.getState().runningSave ||
      theme.saving ||
      (theme.loading && theme.loadedProjectId === projectId) ||
      (page.loading && page.loadedProjectId === projectId),
  );
}

function whenIdle(projectId) {
  if (!isBusy(projectId)) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribes = [useAutoSave, useThemeStore, usePageStore].map((store) =>
      store.subscribe(() => {
        if (isBusy(projectId)) return;
        for (const unsubscribe of unsubscribes) unsubscribe();
        resolve();
      }),
    );
  });
}

/** Changes when what was read no longer fits: a save landed, or something else was opened. */
function readStamp(projectId) {
  const { theme, widgets, page } = held(projectId);
  return [
    theme?.originalSettings,
    theme?.generation,
    widgets?.loadedLanguage,
    page?.activeLoadId,
    page?.page.language,
    Boolean(page),
  ];
}

/** The read's answer, or null when it failed: that part then keeps what it has. */
const attempt = (read) =>
  read().catch((error) => {
    console.error("Failed to read part of the updated theme:", error);
    return null;
  });

async function readAreas(language) {
  const areas = await readSharedAreas(language);
  return areas.sharedAreasError ? null : areas;
}

/**
 * Bring what this tab holds of a project in step with a theme update another tab
 * applied: site settings, widget types, shared areas, a header or footer the update
 * added, and the previews. Unsaved edits and the undo history stay.
 *
 * Everything is read first and applied in one step, so no screen shows half an
 * update. A save running meanwhile changes what the server holds, so the reads wait
 * for it, and are made again if one ran while they were under way.
 *
 * @param {string} projectId
 * @param {{ retry?: boolean }} [options] - `retry`: an earlier refresh for this update
 *   could read only part of it. The previews already rendered then, so they
 *   aren't made to again until nothing is missing (content that arrives still shows).
 * @returns {Promise<{ complete: boolean, settingRemoved: boolean, areaRemoved: boolean }>}
 *   `complete` is false when part of it could not be read; the removed flags say an
 *   unsaved edit was lost because the theme no longer has that setting or area
 */
export async function refreshAfterThemeUpdate(projectId, { retry = false } = {}) {
  let now;
  let read;
  for (;;) {
    await whenIdle(projectId);
    now = held(projectId);
    if (!now.theme && !now.widgets && !now.page) return { complete: true, settingRemoved: false, areaRemoved: false };

    const stamp = readStamp(projectId);
    const language = now.page?.page.language;
    const [theme, schemas, areas, globalWidgets] = await Promise.all([
      now.theme && attempt(() => getThemeSettings(projectId)),
      now.widgets && attempt(() => getProjectWidgets(now.widgets.loadedLanguage)),
      now.page && attempt(() => readAreas(language)),
      now.page && attempt(() => fetchGlobalWidgets(language)),
    ]);
    const current = readStamp(projectId);
    if (!isBusy(projectId) && stamp.every((value, i) => value === current[i])) {
      read = { theme, schemas, areas, globalWidgets };
      break;
    }
  }

  // From here on nothing waits, so the screens render once, with all of it.
  const complete = Boolean(
    (!now.theme || read.theme) && (!now.widgets || read.schemas) && (!now.page || (read.areas && read.globalWidgets)),
  );
  let settingRemoved = false;
  let areaRemoved = false;
  if (read.schemas) useWidgetStore.getState().adoptSchemas(read.schemas);
  if (read.theme) {
    settingRemoved = useThemeStore.getState().adoptUpdatedTheme(read.theme).length > 0;
    // The only edits may have been to settings that are gone. No save is running here,
    // so with nothing left that differs there is nothing to save.
    if (!useThemeStore.getState().hasUnsavedThemeChanges()) useAutoSave.getState().setThemeSettingsModified(false);
  }
  if (now.page) {
    const before = usePageStore.getState();
    const unsavedAreas = new Set(changedAreaIds(before));
    before.applyThemeUpdate({
      areas: read.areas,
      globalWidgets: read.globalWidgets,
      renderPreviews: !retry || complete,
    });
    const { sharedAreas } = usePageStore.getState();
    for (const areaId of Object.keys(before.sharedAreas)) {
      if (Object.hasOwn(sharedAreas, areaId)) continue;
      if (unsavedAreas.has(areaId)) areaRemoved = true;
      useAutoSave.getState().markWidgetUnmodified(areaModifiedKey(areaId));
    }
    useWidgetStore.getState().clearMissingSelection();
  }
  return { complete, settingRemoved, areaRemoved };
}
