import { useEffect, useRef } from "react";
import useProjectStore from "../stores/projectStore";
import { onThemeUpdated, reportThemeRefreshFailed } from "../lib/themeUpdateListeners.js";

/**
 * Runs `onUpdate(projectId)` while mounted, each time a theme update was applied
 * to the open project, in this tab or another (useThemeUpdateSync). A screen uses
 * it to read again what the update can change. The refresh is a background one:
 * keep what is on screen until the answer arrives, and if the read fails. A callback
 * whose read failed returns (or resolves to) `false`, and is run again when the tab
 * regains focus.
 *
 * @param {(projectId: string) => (void | boolean | Promise<void | boolean>)} onUpdate
 * @param {{ anyProject?: boolean }} [options] - `anyProject` for a screen that
 *   lists every project.
 */
export default function useOnThemeUpdate(onUpdate, { anyProject = false } = {}) {
  const latest = useRef(onUpdate);
  useEffect(() => {
    latest.current = onUpdate;
  });
  useEffect(
    () =>
      onThemeUpdated(async (projectId) => {
        if (!anyProject && projectId !== useProjectStore.getState().activeProject?.id) return;
        if ((await latest.current(projectId)) === false) reportThemeRefreshFailed(projectId);
      }),
    [anyProject],
  );
}
