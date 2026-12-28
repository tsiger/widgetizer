import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { dropThemeDerivedData, getActiveProject } from "../queries/projectManager.js";
import useProjectStore from "../stores/projectStore.js";
import useToastStore from "../stores/toastStore.js";
import { subscribeActiveProjectChange } from "../lib/activeProjectChannel.js";
import { subscribeThemeUpdate } from "../lib/themeUpdateChannel.js";
import { onThemeRefreshFailed } from "../lib/themeUpdateListeners.js";
import { refreshAfterThemeUpdate } from "../lib/refreshAfterThemeUpdate.js";

/**
 * Refreshes what this tab keeps from a project's theme when another tab of the
 * same browser applies a theme update to it: labels, collection types, link
 * targets, icons and the media list, the lists on screen, and what the editor, Site
 * settings and the site preview hold. Mount it once, above every route: a tab on
 * the project list still holds what it loaded in the editor before.
 *
 * The refresh makes mounted screens read again, and the server answers those
 * reads for its active project, whatever project this tab shows. So while another
 * project is the active one, or the server can't say, the update waits: refreshing
 * at once would show that other project's pages here, or nothing. It is tried again
 * when the active project changes and when the tab regains focus, as is a refresh
 * that could read only part of the updated theme, or that a screen's own read failed in.
 */
export function useThemeUpdateSync() {
  const { t } = useTranslation();
  const translate = useRef(t);
  useEffect(() => {
    translate.current = t;
  });

  useEffect(() => {
    let cancelled = false;
    // Updated projects with something still to refresh. `editor`: also what the
    // editor, Site settings and previews hold, or only what the screens read
    // themselves; `retry`: that part was refreshed before, but not completely.
    const waiting = new Map(); // project id -> { editor, retry }
    const updated = new Set(); // ids of the projects updated since this tab opened

    const refresh = async (projectId) => {
      if (useProjectStore.getState().activeProject?.id === projectId) {
        try {
          const serverProject = await getActiveProject();
          if (serverProject?.id !== projectId) return;
        } catch {
          return;
        }
      }
      const { editor, retry } = waiting.get(projectId) ?? {};
      if (cancelled || !waiting.delete(projectId)) return;
      dropThemeDerivedData(projectId);
      if (!editor) return;
      const { complete, settingRemoved, areaRemoved } = await refreshAfterThemeUpdate(projectId, { retry });
      if (cancelled) return;
      // Another update may be waiting by now, and refreshes all of it anyway.
      if (!complete && !waiting.get(projectId)?.editor) waiting.set(projectId, { editor: true, retry: true });
      const warn = (key) => useToastStore.getState().showToast(translate.current(key), "warning");
      if (settingRemoved) warn("themeSettings.toasts.settingRemoved");
      if (areaRemoved) warn("pageEditor.sharedAreaRemoved");
    };

    const unsubscribeUpdates = subscribeThemeUpdate((projectId) => {
      if (!projectId) return;
      updated.add(projectId);
      waiting.set(projectId, { editor: true, retry: false });
      refresh(projectId);
    });
    const unsubscribeFailures = onThemeRefreshFailed((projectId) => {
      if (updated.has(projectId) && !waiting.has(projectId)) waiting.set(projectId, { editor: false, retry: true });
    });
    const retryWaiting = () => {
      for (const projectId of [...waiting.keys()]) refresh(projectId);
    };
    const unsubscribeActive = subscribeActiveProjectChange(retryWaiting);
    window.addEventListener("focus", retryWaiting);
    return () => {
      cancelled = true;
      unsubscribeUpdates();
      unsubscribeFailures();
      unsubscribeActive();
      window.removeEventListener("focus", retryWaiting);
    };
  }, []);
}
