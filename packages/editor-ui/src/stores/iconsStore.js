import { create } from "zustand";
import { editorFetch } from "../lib/apiFetch";
import { reportThemeRefreshFailed } from "../lib/themeUpdateListeners.js";

/**
 * Zustand store for caching project icon sets.
 * Prevents refetching icons on every IconInput mount by maintaining a per-project cache.
 *
 * @typedef {Object} IconsCache
 * @property {Object<string, string>} icons - Map of icon names to SVG content
 * @property {string} prefix - Icon prefix for the set
 * @property {number} fetchedAt - Timestamp when icons were fetched
 * @property {boolean} [stale] - Invalidated: still shown, but the next fetch reads the set again
 *
 * @typedef {Object} IconsStore
 * @property {Object<string, IconsCache>} iconsCache - Cached icons by project ID
 * @property {Object<string, boolean>} loading - Loading state by project ID
 * @property {Object<string, string|null>} error - Error messages by project ID
 * @property {Object<string, number>} generations - Bumped per project by invalidate. Mounted
 *   icon fields fetch again when it changes, and a fetch started before it may hold the
 *   old icons, so it must not put them back.
 * @property {Function} fetchIcons - Fetch icons for a project
 * @property {Function} getIcons - Get cached icons synchronously
 * @property {Function} invalidate - Have a project's icons read again
 * @property {Function} clearAllCache - Clear all cached icons
 */
const useIconsStore = create((set, get) => ({
  /** @type {Object<string, IconsCache>} */
  iconsCache: {},
  /** @type {Object<string, boolean>} */
  loading: {},
  /** @type {Object<string, string|null>} */
  error: {},
  /** @type {Object<string, number>} */
  generations: {},

  /**
   * Fetch icons for a project if not already cached.
   * Returns cached data immediately if available and not forcing refresh.
   * @param {string} projectId - The project ID to fetch icons for
   * @param {boolean} [forceRefresh=false] - Force a refresh even if cached
   * @returns {Promise<IconsCache>} Icon data with icons map and prefix
   */
  fetchIcons: async (projectId, forceRefresh = false) => {
    if (!projectId) return { icons: {} };

    const { iconsCache, loading } = get();
    const cached = iconsCache[projectId];

    // Return cached data if available and not forcing refresh
    if (cached && !cached.stale && !forceRefresh) {
      return cached;
    }

    // If already loading, wait for it
    if (loading[projectId]) {
      return cached || { icons: {} };
    }

    set((state) => ({
      loading: { ...state.loading, [projectId]: true },
      error: { ...state.error, [projectId]: null },
    }));

    const startedIn = get().generations[projectId] || 0;
    const superseded = () => (get().generations[projectId] || 0) !== startedIn;
    try {
      const res = await editorFetch("/icons");
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = await res.json();
      if (superseded()) return data;

      set((state) => ({
        iconsCache: {
          ...state.iconsCache,
          [projectId]: { ...data, fetchedAt: Date.now() },
        },
        loading: { ...state.loading, [projectId]: false },
      }));

      return data;
    } catch (err) {
      console.error(`Failed to fetch icons for project ${projectId}:`, err);
      if (superseded()) return { icons: {} };
      reportThemeRefreshFailed(projectId);
      set((state) => ({
        loading: { ...state.loading, [projectId]: false },
        error: { ...state.error, [projectId]: err.message },
      }));
      return { icons: {} };
    }
  },

  /**
   * Get cached icons for a project synchronously.
   * Returns empty object if no cache exists.
   * @param {string} projectId - The project ID
   * @returns {IconsCache} Cached icon data or empty object
   */
  getIcons: (projectId) => {
    return get().iconsCache[projectId] || { icons: {} };
  },

  /**
   * Have a project's icons read again, e.g. after a theme update replaced its
   * icon set. The old icons stay on screen until the new ones arrive. A fetch
   * already running is dropped when it answers, so the next one reads the new set.
   * @param {string} projectId - The project whose icons changed
   */
  invalidate: (projectId) => {
    set((state) => {
      const cached = state.iconsCache[projectId];
      const { [projectId]: _, ...stillLoading } = state.loading;
      return {
        generations: { ...state.generations, [projectId]: (state.generations[projectId] || 0) + 1 },
        iconsCache: cached ? { ...state.iconsCache, [projectId]: { ...cached, stale: true } } : state.iconsCache,
        loading: stillLoading,
      };
    });
  },

  /**
   * Clear all cached icons across all projects.
   * Useful when switching users or resetting application state.
   */
  clearAllCache: () => {
    set({ iconsCache: {} });
  },
}));

export default useIconsStore;
