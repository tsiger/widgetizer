import { create } from "zustand";
import { temporal } from "zundo";
import { isEqual } from "lodash";
import { getPage } from "../queries/pageManager";
import { getGlobalWidgets } from "../queries/previewManager";
import { getSharedAreas } from "../queries/sharedAreaManager";
import { applyThemeSettingChanges, diffThemeSettings } from "@widgetizer/core/themeSettingChanges";
import { uniqueBlockOrder, uniqueBlockOrders, uniqueWidgetOrder } from "@widgetizer/core/widgetOrder";
import { getActiveProjectId } from "../lib/activeProjectId";
import { repairWidgetIds } from "../lib/repairWidgetIds";
import useThemeStore from "./themeStore";

/**
 * Zustand store for managing page editor state with undo/redo support via zundo.
 * Handles page data, global widgets (header/footer), and a thin theme-settings
 * proxy so editor theme edits participate in the unified undo stack.
 *
 * Theme settings ownership lives in themeStore. This store keeps a snapshot
 * (`themeSettingsSnapshot`) solely for zundo history. Mutations are forwarded
 * to themeStore; undo/redo restores push the snapshot back into themeStore.
 */

const selectTemporalState = (state) => ({
  page: state.page,
  globalWidgets: state.globalWidgets,
  sharedAreas: state.sharedAreas,
  themeSettingsSnapshot: state.themeSettingsSnapshot,
});

const HISTORY_LIMIT = 150;
const COALESCE_WINDOW_MS = 500;

function changedLeafPaths(before, after, limit = Infinity, path = [], found = []) {
  if (found.length >= limit || Object.is(before, after)) return found;
  const comparable =
    before !== null &&
    after !== null &&
    typeof before === "object" &&
    typeof after === "object" &&
    Array.isArray(before) === Array.isArray(after) &&
    (!Array.isArray(before) || before.length === after.length);
  if (!comparable) {
    found.push(path);
    return found;
  }

  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    changedLeafPaths(before[key], after[key], limit, [...path, key], found);
    if (found.length >= limit) break;
  }
  return found;
}

const valueAt = (source, path) => path.reduce((node, key) => node?.[key], source);

let lastEdit = null;

/** A language's header and footer in the shape the editor holds. Throws when the read fails. */
export async function fetchGlobalWidgets(language) {
  const data = await getGlobalWidgets(language);
  const shape = (type) =>
    data[type]
      ? {
          type,
          settings: data[type].settings || {},
          blocks: data[type].blocks || {},
          // Each block once, as it renders.
          blocksOrder: uniqueWidgetOrder(data[type].blocksOrder) || [],
        }
      : null;
  return { header: shape("header"), footer: shape("footer") };
}

/**
 * Read a language's header/footer. Returns them rather than storing them: the
 * caller decides whether its load is still the current one before committing.
 */
async function readGlobalWidgets(language) {
  try {
    return await fetchGlobalWidgets(language);
  } catch (err) {
    console.error("Failed to load global widgets:", err);
    return { header: null, footer: null };
  }
}

const NO_AREAS = { declaredAreas: [], retainedAreas: [], sharedAreas: {}, originalSharedAreas: {}, sharedAreasError: null };

/**
 * Read a language's shared areas. A failed read leaves the page editable with no
 * areas and records the error: nothing is shown as an empty area, so nothing can
 * be saved over the real one.
 */
export async function readSharedAreas(language) {
  try {
    const data = await getSharedAreas(language);
    const declaredAreas = Array.isArray(data?.declared) ? data.declared : [];
    const sharedAreas = {};
    for (const { id } of declaredAreas) {
      const area = data.areas?.[id];
      sharedAreas[id] = {
        widgets: uniqueBlockOrders(area?.widgets) || {},
        // Each widget once, as it renders (stored content can carry repeats).
        widgetsOrder: Array.isArray(area?.widgetsOrder)
          ? uniqueWidgetOrder(area.widgetsOrder)
          : Object.keys(area?.widgets || {}),
      };
    }
    const retainedAreas = (Array.isArray(data?.retained) ? data.retained : []).map(({ id }) => ({
      id,
      widgetCount: Object.keys(data.areas?.[id]?.widgets || {}).length,
    }));
    return { declaredAreas, retainedAreas, sharedAreas, sharedAreasError: null };
  } catch (err) {
    console.error("Failed to load shared areas:", err);
    return { declaredAreas: [], retainedAreas: [], sharedAreas: {}, sharedAreasError: err.message || "error" };
  }
}

const isEmptyArea = (area) => Object.keys(area?.widgets || {}).length === 0;

/**
 * Rename the ids of areas and global widgets a theme update brings, wherever they
 * clash with an id already in use on this page or in its undo history. Only what
 * arrives is renamed: what the editor holds keeps its ids, so its selection and
 * its history still find them.
 */
function repairIncoming({ sharedAreas, globalWidgets, usedIds }) {
  const used = Object.fromEntries([...usedIds].map((id) => [id, { type: "used" }]));
  return repairWidgetIds({
    page: { widgets: used, widgetsOrder: [...usedIds] },
    sharedAreas,
    declaredAreaIds: Object.keys(sharedAreas),
    globalWidgets,
  });
}

/**
 * Drop the undo and redo steps that no longer change anything, once a theme update
 * was taken into the history: an edit to a setting or area the theme no longer has
 * leaves a step with nothing in it, and Undo would do nothing. Both lists end with
 * the entry nearest to what is on screen, so each entry is compared with the next.
 */
function dropEmptySteps() {
  const history = usePageStore.temporal.getState();
  const keepSteps = (entries) => {
    const kept = [];
    let next = selectTemporalState(usePageStore.getState());
    for (const entry of [...entries].reverse()) {
      if (isEqual(entry, next)) continue;
      kept.unshift(entry);
      next = entry;
    }
    return kept;
  };
  usePageStore.temporal.setState({
    pastStates: keepSteps(history.pastStates),
    futureStates: keepSteps(history.futureStates),
  });
}

const usePageStore = create(
  temporal(
    (set, get) => ({
      // State
      page: null,
      originalPage: null,
      globalWidgets: { header: null, footer: null },
      // Last-saved snapshot of globalWidgets, mirroring originalPage — lets
      // hasUnsavedChanges() detect a header/footer edit by VALUE, not just by
      // modifiedWidgets Set membership (a Set can't tell "still dirty from
      // before a save" apart from "re-dirtied by a fresh edit during that
      // save's in-flight window", since re-adding an id already present is a
      // no-op).
      originalGlobalWidgets: { header: null, footer: null },

      // Shared areas of the page's language: each an ordered widget list shared
      // by every page. Only declared areas are editable; retained ones (saved
      // content the theme no longer shows) are listed with their widget counts.
      // originalSharedAreas is the last-saved copy, per area, like the globals'.
      ...NO_AREAS,
      // What the last load renamed to repair stored ids ({ widgets, blocks }, as
      // repairWidgetIds reports it), or null. The page editor announces it.
      idRepairs: null,

      // Thin proxy snapshot — NOT the canonical copy. themeStore owns the truth.
      themeSettingsSnapshot: null,

      // Counts the theme updates taken into the open page. The previews render the
      // page again when it moves: templates can change with no content changing.
      themeRevision: 0,

      loadedProjectId: null,
      activeLoadId: 0,
      loading: true,
      error: null,

      // Actions
      loadPage: async (pageId, language) => {
        const projectId = getActiveProjectId();
        const nextLoadId = get().activeLoadId + 1;
        set({ activeLoadId: nextLoadId });

        if (!pageId) {
          set({
            loading: false,
            error: null,
            page: null,
            originalPage: null,
            globalWidgets: { header: null, footer: null },
            originalGlobalWidgets: { header: null, footer: null },
            ...NO_AREAS,
            idRepairs: null,
            themeSettingsSnapshot: null,
            loadedProjectId: projectId,
          });
          return;
        }

        set({
          loading: true,
          error: null,
          loadedProjectId: projectId,
          page: null,
          originalPage: null,
          globalWidgets: { header: null, footer: null },
          originalGlobalWidgets: { header: null, footer: null },
          ...NO_AREAS,
          idRepairs: null,
          themeSettingsSnapshot: null,
        });

        try {
          // Load page data (clean, no global widgets mixed in)
          const pageData = await getPage(pageId, language);

          // Filter out any header/footer widgets that might exist in page data
          // Built with fromEntries: parsed JSON can hold `__proto__` as a widget id,
          // and assigning that key would set the map's prototype instead.
          const cleanWidgets = Object.fromEntries(
            Object.entries(pageData.widgets)
              .filter(([, widget]) => widget.type !== "header" && widget.type !== "footer")
              .map(([id, widget]) => [id, uniqueBlockOrder(widget)]),
          );

          const cleanPageData = {
            ...pageData,
            widgets: cleanWidgets,
            // Each widget once, as the page renders it (a stored file can carry
            // repeats), and with no order list the widgets in their own order, as
            // they render then; the next save writes the order.
            widgetsOrder: Array.isArray(pageData.widgetsOrder)
              ? uniqueWidgetOrder(pageData.widgetsOrder)
              : Object.keys(cleanWidgets),
          };

          // In the language the page came back in — a default-language load passes
          // no argument but still has a folder. Held until the guard below, so a
          // superseded load cannot drop its header/footer on a newer page.
          const [globalWidgets, areas] = await Promise.all([
            readGlobalWidgets(pageData.language),
            readSharedAreas(pageData.language),
          ]);

          // Load theme settings into themeStore (canonical owner).
          // Skip refetch only if themeStore already holds *valid* data for this
          // project — this preserves any unsaved draft from the Settings page.
          // A previous failed load sets loadedProjectId but leaves settings null,
          // so we must check both to allow retries after transient failures.
          const themeState = useThemeStore.getState();
          if (themeState.loadedProjectId !== projectId || themeState.settings === null) {
            await useThemeStore.getState().loadSettings(projectId);
          }

          if (get().activeLoadId !== nextLoadId) {
            return;
          }

          // Take an initial snapshot for undo tracking
          const themeSnapshot = useThemeStore.getState().settings;

          // Ids that break the rule, or that the page and an area both use, are
          // repaired in the copy the editor works on. The stored content stays the
          // saved baseline, so the repair reads as unsaved and the next save writes it.
          const repair = repairWidgetIds({
            page: cleanPageData,
            sharedAreas: areas.sharedAreas,
            declaredAreaIds: areas.declaredAreas.map(({ id }) => id),
            globalWidgets,
          });

          set({
            page: repair.page,
            originalPage: JSON.parse(JSON.stringify(cleanPageData)),
            globalWidgets: repair.globalWidgets,
            originalGlobalWidgets: JSON.parse(JSON.stringify(globalWidgets)),
            ...areas,
            sharedAreas: repair.sharedAreas,
            originalSharedAreas: JSON.parse(JSON.stringify(areas.sharedAreas)),
            idRepairs: repair.changed ? repair.report : null,
            themeSettingsSnapshot: themeSnapshot ? JSON.parse(JSON.stringify(themeSnapshot)) : null,
            loading: false,
            error: null,
            loadedProjectId: projectId,
          });

          // Clear undo history after page load - start fresh
          usePageStore.temporal.getState().clear();
        } catch (err) {
          if (get().activeLoadId !== nextLoadId) {
            return;
          }
          set({
            error: err.message,
            loading: false,
            page: null,
            originalPage: null,
            globalWidgets: { header: null, footer: null },
            originalGlobalWidgets: { header: null, footer: null },
            ...NO_AREAS,
            idRepairs: null,
            themeSettingsSnapshot: null,
            loadedProjectId: projectId,
          });
          console.error("Failed to load page:", err);
        }
      },

      /**
       * Proxy: update a single theme setting.
       * Forwards the mutation to themeStore (canonical) and records a snapshot
       * in this store so zundo can undo/redo it.
       */
      updateThemeSetting: (groupKey, settingId, value) => {
        // Forward to canonical owner
        useThemeStore.getState().updateThemeSetting(groupKey, settingId, value);
        // Record snapshot for undo
        const updatedSettings = useThemeStore.getState().settings;
        set({
          themeSettingsSnapshot: updatedSettings ? JSON.parse(JSON.stringify(updatedSettings)) : null,
        });
      },

      /**
       * Sync themeStore from the current snapshot.
       * Called after undo/redo to push the restored snapshot back to themeStore.
       */
      syncThemeStoreFromSnapshot: () => {
        const { themeSettingsSnapshot } = get();
        if (themeSettingsSnapshot) {
          useThemeStore.getState().setSettings(JSON.parse(JSON.stringify(themeSettingsSnapshot)));
        }
      },

      setPage: (page) => {
        set({ page });
      },

      updateGlobalWidget: (widgetType, updates) => {
        const { globalWidgets } = get();
        if (widgetType !== "header" && widgetType !== "footer") return;

        const updatedGlobalWidgets = {
          ...globalWidgets,
          [widgetType]: globalWidgets[widgetType]
            ? {
                ...globalWidgets[widgetType],
                ...updates,
              }
            : null,
        };

        set({ globalWidgets: updatedGlobalWidgets });
      },

      /** Replace one declared area's content (an edit; recorded in the undo history). */
      setSharedArea: (areaId, area) => {
        const { sharedAreas } = get();
        if (!Object.hasOwn(sharedAreas, areaId)) return;
        set({ sharedAreas: { ...sharedAreas, [areaId]: area } });
      },

      resetPage: () => {
        const { originalPage } = get();
        if (originalPage) {
          set({ page: JSON.parse(JSON.stringify(originalPage)) });
        }
      },

      clearIdRepairs: () => set({ idRepairs: null }),

      clearPage: () => {
        set({
          page: null,
          originalPage: null,
          globalWidgets: { header: null, footer: null },
          originalGlobalWidgets: { header: null, footer: null },
          ...NO_AREAS,
          idRepairs: null,
          themeSettingsSnapshot: null,
          loadedProjectId: null,
          loading: false,
          error: null,
        });
      },

      setOriginalPage: (page) => {
        set({ originalPage: JSON.parse(JSON.stringify(page)) });
      },

      // Rebaseline after a successful save, mirroring setOriginalPage — called
      // with the ENTRY-time globalWidgets snapshot save() actually sent (not
      // whatever the live state has become), so a further edit made while that
      // save's request was still in flight is correctly detected as a new
      // diff against this baseline.
      setOriginalGlobalWidgets: (globalWidgets) => {
        set({ originalGlobalWidgets: JSON.parse(JSON.stringify(globalWidgets)) });
      },

      // One area's saved copy, set when that area's own save succeeds, from the
      // snapshot the save sent: a failed area stays dirty, and an edit made while
      // the save was in flight still differs from this.
      setOriginalSharedArea: (areaId, area) => {
        set({ originalSharedAreas: { ...get().originalSharedAreas, [areaId]: JSON.parse(JSON.stringify(area)) } });
      },

      /**
       * After the server corrected theme values on save, swap each rejected value
       * for its correction in every history entry that still holds it, so undoing
       * an unrelated edit can't restore it. Entries holding an older, valid value
       * keep it. The live snapshot is resynced from themeStore without a history step.
       */
      applyThemeCorrections: (sentSettings, savedSettings) => {
        const corrections = changedLeafPaths(sentSettings, savedSettings).filter((path) => path.length > 0);
        if (!corrections.length) return;

        const correct = (snapshot) => {
          let corrected = snapshot;
          for (const path of corrections) {
            if (!snapshot) break;
            if (JSON.stringify(valueAt(corrected, path)) !== JSON.stringify(valueAt(sentSettings, path))) continue;
            if (corrected === snapshot) corrected = JSON.parse(JSON.stringify(snapshot));
            const parent = valueAt(corrected, path.slice(0, -1));
            if (!parent || typeof parent !== "object") continue;
            const next = valueAt(savedSettings, path);
            if (next === undefined) delete parent[path.at(-1)];
            else parent[path.at(-1)] = JSON.parse(JSON.stringify(next));
          }
          return corrected;
        };
        const rewrite = (entries) =>
          entries.map((entry) => {
            const themeSettingsSnapshot = correct(entry.themeSettingsSnapshot);
            return themeSettingsSnapshot === entry.themeSettingsSnapshot ? entry : { ...entry, themeSettingsSnapshot };
          });

        const history = usePageStore.temporal.getState();
        usePageStore.temporal.setState({
          pastStates: rewrite(history.pastStates),
          futureStates: rewrite(history.futureStates),
        });

        const liveSettings = useThemeStore.getState().settings;
        history.pause();
        set({ themeSettingsSnapshot: liveSettings ? JSON.parse(JSON.stringify(liveSettings)) : null });
        history.resume();
      },

      /**
       * themeStore took the server's copy of the theme. `expected` is what this
       * client believed the server would hold, so whatever differs between it and
       * `baseline` came from the server (a correction, or another screen's edits),
       * never from this user's own undoable edits.
       *
       * A different theme version means the history holds snapshots of an older
       * theme structure; undoing into one would bring that structure back on
       * screen. Each snapshot becomes the new theme with the values the snapshot
       * had changed on top, so undo still brings the user's earlier values back.
       * Within one version the existing correction rewrite brings history and the
       * live snapshot into step.
       */
      rebaseThemeHistory: (expected, baseline, draft) => {
        if (expected?.version !== baseline?.version) {
          const history = usePageStore.temporal.getState();
          const rebase = (entries) =>
            entries.map((entry) =>
              entry.themeSettingsSnapshot
                ? {
                    ...entry,
                    themeSettingsSnapshot: applyThemeSettingChanges(
                      baseline,
                      diffThemeSettings(expected, entry.themeSettingsSnapshot),
                    ).theme,
                  }
                : entry,
            );
          usePageStore.temporal.setState({
            pastStates: rebase(history.pastStates),
            futureStates: rebase(history.futureStates),
          });
          history.pause();
          set({ themeSettingsSnapshot: draft ? JSON.parse(JSON.stringify(draft)) : null });
          history.resume();
          dropEmptySteps();
          return;
        }
        get().applyThemeCorrections(expected, baseline);
      },

      /**
       * Take what a theme update changed around the open page, as read from the
       * server after it: the areas the theme declares, and a header or footer the
       * site had none of. An update never changes the content of an area, header or
       * footer that exists, so what the editor holds stays, edits included. Not an
       * undo step; every history entry gets the same areas and globals, so undo
       * neither brings a removed area back nor takes a new one away.
       *
       * @param {{ areas?: object, globalWidgets?: { header: object|null, footer: object|null } }} read
       *   readSharedAreas' and fetchGlobalWidgets' answers; one that failed is left out
       */
      applyThemeUpdate: ({ areas, globalWidgets: serverGlobals, renderPreviews = true }) => {
        const state = get();
        const history = usePageStore.temporal.getState();
        const entries = [...history.pastStates, ...history.futureStates];

        // Content to take: a new area's, and the starting content of an area that is
        // empty here and never held anything in this session.
        const incomingAreas = {};
        for (const { id } of areas?.declaredAreas ?? []) {
          const known = Object.hasOwn(state.sharedAreas, id);
          const neverFilled =
            isEmptyArea(state.sharedAreas[id]) &&
            isEmptyArea(state.originalSharedAreas[id]) &&
            entries.every((entry) => isEmptyArea(entry.sharedAreas?.[id]));
          if (!known || neverFilled) incomingAreas[id] = areas.sharedAreas[id];
        }
        const incomingGlobals = { header: null, footer: null };
        for (const key of ["header", "footer"]) {
          if (!state.globalWidgets[key] && serverGlobals?.[key]) incomingGlobals[key] = serverGlobals[key];
        }

        const usedIds = new Set(
          [state, ...entries].flatMap((entry) => [
            ...Object.keys(entry.page?.widgets || {}),
            ...Object.entries(entry.sharedAreas || {})
              .filter(([id]) => !Object.hasOwn(incomingAreas, id))
              .flatMap(([, area]) => Object.keys(area?.widgets || {})),
          ]),
        );
        const repair = repairIncoming({ sharedAreas: incomingAreas, globalWidgets: incomingGlobals, usedIds });

        // One set of areas: what `held` has for each declared area, else what arrived.
        const mergeAreas = (held, incoming) =>
          Object.fromEntries(areas.declaredAreas.map(({ id }) => [id, incoming[id] ?? held[id]]));
        const mergeGlobals = (held, incoming) => ({
          header: held?.header ?? incoming.header,
          footer: held?.footer ?? incoming.footer,
        });
        const updated = (held) => ({
          ...held,
          globalWidgets: mergeGlobals(held.globalWidgets, repair.globalWidgets),
          ...(areas ? { sharedAreas: mergeAreas(held.sharedAreas || {}, repair.sharedAreas) } : {}),
        });

        usePageStore.temporal.setState({
          pastStates: history.pastStates.map(updated),
          futureStates: history.futureStates.map(updated),
        });
        history.pause();
        set({
          globalWidgets: mergeGlobals(state.globalWidgets, repair.globalWidgets),
          originalGlobalWidgets: JSON.parse(
            JSON.stringify(mergeGlobals(state.originalGlobalWidgets, incomingGlobals)),
          ),
          ...(areas
            ? {
                declaredAreas: areas.declaredAreas,
                retainedAreas: areas.retainedAreas,
                sharedAreasError: null,
                sharedAreas: mergeAreas(state.sharedAreas, repair.sharedAreas),
                // The stored content is the saved copy, so a renamed id reads as unsaved
                // and the next save writes it, as after a page load.
                originalSharedAreas: JSON.parse(JSON.stringify(mergeAreas(state.originalSharedAreas, incomingAreas))),
              }
            : {}),
          ...(repair.report.widgets.some(({ owner }) => owner !== "page") || repair.report.blocks.length
            ? { idRepairs: { ...repair.report, widgets: repair.report.widgets.filter(({ owner }) => owner !== "page") } }
            : {}),
          themeRevision: state.themeRevision + (renderPreviews ? 1 : 0),
        });
        history.resume();
        dropEmptySteps();
      },
    }),
    {
      // zundo options
      limit: HISTORY_LIMIT,
      partialize: selectTemporalState,
      handleSet:
        (handleSet) =>
        (pastState, ...rest) => {
          const currentState = usePageStore.getState();
          if (currentState.page === null) return;

          const currentSnapshot = selectTemporalState(currentState);
          if (JSON.stringify(currentSnapshot) === JSON.stringify(pastState)) return;

          const changed = changedLeafPaths(pastState, currentSnapshot, 2);
          const path = changed.length === 1 ? JSON.stringify(changed[0]) : null;
          const now = Date.now();
          // Undo, redo and clear all change the last history entry, so an edit after any of them starts a new step.
          const lastEntry = usePageStore.temporal.getState().pastStates.at(-1);
          if (
            path &&
            lastEdit?.path === path &&
            lastEdit.entry === lastEntry &&
            now - lastEdit.at < COALESCE_WINDOW_MS
          ) {
            lastEdit.at = now;
            return;
          }

          handleSet(pastState, ...rest);
          lastEdit = path ? { path, at: now, entry: usePageStore.temporal.getState().pastStates.at(-1) } : null;
        },
    },
  ),
);

// Keep the undo history in step whenever themeStore takes the server's copy.
// Guarded: suites that mock themeStore as a bare { getState } have no hook.
if (typeof useThemeStore.onServerThemeAdopted === "function") {
  useThemeStore.onServerThemeAdopted((expected, baseline, draft) =>
    usePageStore.getState().rebaseThemeHistory(expected, baseline, draft),
  );
}

export default usePageStore;
