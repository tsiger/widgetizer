import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { dropThemeDerivedData, getActiveProject } from "../queries/projectManager.js";
import useProjectStore from "../stores/projectStore.js";
import useToastStore from "../stores/toastStore.js";
import { subscribeActiveProjectChange } from "../lib/activeProjectChannel.js";
import { subscribeThemeUpdate } from "../lib/themeUpdateChannel.js";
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
 * that could read only part of the updated theme.
 */
export function useThemeUpdateSync() {
  const { t } = useTranslation();
  const translate = useRef(t);
  useEffect(() => {
    translate.current = t;
  });

  useEffect(() => {
    let cancelled = false;
    const waiting = new Set(); // ids of updated projects not refreshed yet

    const refresh = async (projectId) => {
      if (useProjectStore.getState().activeProject?.id === projectId) {
        try {
          const serverProject = await getActiveProject();
          if (serverProject?.id !== projectId) return;
        } catch {
          return;
        }
      }
      if (cancelled || !waiting.delete(projectId)) return;
      dropThemeDerivedData(projectId);
      const { complete, settingRemoved, areaRemoved } = await refreshAfterThemeUpdate(projectId);
      if (cancelled) return;
      if (!complete) waiting.add(projectId);
      const warn = (key) => useToastStore.getState().showToast(translate.current(key), "warning");
      if (settingRemoved) warn("themeSettings.toasts.settingRemoved");
      if (areaRemoved) warn("pageEditor.sharedAreaRemoved");
    };

    const unsubscribeUpdates = subscribeThemeUpdate((projectId) => {
      if (!projectId) return;
      waiting.add(projectId);
      refresh(projectId);
    });
    const retryWaiting = () => {
      for (const projectId of waiting) refresh(projectId);
    };
    const unsubscribeActive = subscribeActiveProjectChange(retryWaiting);
    window.addEventListener("focus", retryWaiting);
    return () => {
      cancelled = true;
      unsubscribeUpdates();
      unsubscribeActive();
      window.removeEventListener("focus", retryWaiting);
    };
  }, []);
}
