import { useEffect, useRef } from "react";
import useProjectStore from "../stores/projectStore";
import { onThemeUpdated } from "../lib/themeUpdateListeners.js";

/**
 * Runs `onUpdate(projectId)` while mounted, each time a theme update was applied
 * to the open project, in this tab or another (useThemeUpdateSync). A screen uses
 * it to read again what the update can change. The refresh is a background one:
 * keep what is on screen until the answer arrives, and if the read fails.
 *
 * @param {(projectId: string) => void} onUpdate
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
      onThemeUpdated((projectId) => {
        if (anyProject || projectId === useProjectStore.getState().activeProject?.id) latest.current(projectId);
      }),
    [anyProject],
  );
}
