const listeners = new Set();

/**
 * Listen for "this project's theme was updated", whichever tab applied it.
 * @param {(projectId: string) => void} listener
 * @returns {() => void} stops listening
 */
export function onThemeUpdated(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tell this tab's mounted screens that a project's theme was updated. */
export function notifyThemeUpdated(projectId) {
  for (const listener of [...listeners]) listener(projectId);
}
