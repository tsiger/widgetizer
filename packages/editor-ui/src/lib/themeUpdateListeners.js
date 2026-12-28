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

const failureListeners = new Set();

/**
 * Listen for "something on screen could not read a project again".
 * @param {(projectId: string) => void} listener
 * @returns {() => void} stops listening
 */
export function onThemeRefreshFailed(listener) {
  failureListeners.add(listener);
  return () => failureListeners.delete(listener);
}

/**
 * Say that a screen, or a cache a screen reads, still shows what it had because
 * reading it again failed. After a theme update it is then read again later
 * (useThemeUpdateSync); without one, nobody acts on it.
 */
export function reportThemeRefreshFailed(projectId) {
  for (const listener of [...failureListeners]) listener(projectId);
}
