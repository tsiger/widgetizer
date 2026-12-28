import { useEffect } from "react";
import { dropThemeDerivedData, getActiveProject } from "../queries/projectManager.js";
import useProjectStore from "../stores/projectStore.js";
import { subscribeActiveProjectChange } from "../lib/activeProjectChannel.js";
import { subscribeThemeUpdate } from "../lib/themeUpdateChannel.js";

/**
 * Refreshes what this tab keeps from a project's theme when another tab of the
 * same browser applies a theme update to it: labels, collection types, link
 * targets, icons and the media list. Mount it once, above every route: a tab on
 * the project list still holds what it loaded in the editor before.
 *
 * The refresh makes mounted screens read again, and the server answers those
 * reads for its active project, whatever project this tab shows. So while another
 * project is the active one, or the server can't say, the update waits: refreshing
 * at once would show that other project's pages here, or nothing. It is tried again
 * when the active project changes and when the tab regains focus.
 */
export function useThemeUpdateSync() {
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
      if (!cancelled && waiting.delete(projectId)) dropThemeDerivedData(projectId);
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
