import { useState, useEffect, useCallback, useRef } from "react";
import { getCollectionSchemas } from "../queries/collectionManager";
import { reportThemeRefreshFailed } from "../lib/themeUpdateListeners.js";
import useProjectStore from "../stores/projectStore";

/**
 * Loads the active project's collection schemas. Plain useState + useEffect with
 * a per-project module-level cache (readSchemas), the project-keyed counterpart
 * of useAppSettings.js. Schemas are
 * project-scoped, so the cache is keyed by project id and a project switch
 * transparently fetches fresh data.
 *
 * @returns {{ schemas: Array|null, loading: boolean, error: Error|null, refetch: () => Promise<void> }}
 */

const CACHE_DURATION = 60000; // 1 minute
const schemasCache = new Map(); // projectId -> { data, time }
const inflight = new Map(); // projectId -> Promise
const listeners = new Set(); // every mounted hook: (projectId) => void

/**
 * Drop a project's schemas because they changed on the server outside this
 * editor's own writes (a theme update replaces the collection types). Every
 * mounted screen of that project, the sidebar included, reads them again.
 * @param {string} projectId
 */
export function invalidateCollectionSchemas(projectId) {
  schemasCache.delete(projectId);
  inflight.delete(projectId);
  for (const listener of listeners) listener(projectId);
}

/** A project's schemas, from the cache or the server (shared with any request already running). Sets no state. */
function readSchemas(projectId, force) {
  const cached = schemasCache.get(projectId);
  if (!force && cached && Date.now() - cached.time < CACHE_DURATION) return Promise.resolve(cached.data);
  let promise = force ? null : inflight.get(projectId);
  if (!promise) {
    // Only the project's current read may fill the cache: one an invalidation
    // or a forced read replaced may hold older schemas.
    promise = (async () => {
      try {
        const data = await getCollectionSchemas();
        if (inflight.get(projectId) === promise) schemasCache.set(projectId, { data, time: Date.now() });
        return data;
      } finally {
        if (inflight.get(projectId) === promise) inflight.delete(projectId);
      }
    })();
    inflight.set(projectId, promise);
  }
  return promise;
}

/**
 * Show a read's answer, unless a later read was started (or the screen moved on)
 * since. `background`: the project read for, and `shown` once its schemas are on
 * screen; a later read that fails leaves them there.
 */
async function applyRead(promise, latestRead, { setSchemas, setError, setLoading }, background = {}) {
  const readId = ++latestRead.current;
  const isLatest = () => readId === latestRead.current;
  try {
    const data = await promise;
    if (isLatest()) {
      setSchemas(data);
      setError(null);
      background.shown = true;
    }
  } catch (err) {
    if (!isLatest()) return;
    if (background.projectId) reportThemeRefreshFailed(background.projectId);
    if (!background.shown) {
      setError(err);
      setSchemas([]);
    }
  } finally {
    if (isLatest()) setLoading(false);
  }
}

export default function useCollections() {
  const activeProjectId = useProjectStore((state) => state.activeProject?.id);
  const [schemas, setSchemas] = useState(() => (activeProjectId ? null : []));
  const [loading, setLoading] = useState(Boolean(activeProjectId));
  const [error, setError] = useState(null);

  // Without a project there are no schemas. When the project changes, the
  // loading and error state are reset while rendering, so nothing reads the
  // previous project's state as current while the new schemas load.
  const [loadedFor, setLoadedFor] = useState(activeProjectId);
  if (loadedFor !== activeProjectId) {
    setLoadedFor(activeProjectId);
    setError(null);
    if (activeProjectId) {
      setLoading(true);
    } else {
      setSchemas([]);
      setLoading(false);
    }
  }

  // Every read (the first, one after an invalidation, a manual refetch) takes a
  // number, and only the latest is applied, so an older one answering late can't
  // replace newer schemas. A project change or unmount also supersedes them.
  const latestRead = useRef(0);

  // Whose schemas the reads below are for, and whether they are on screen.
  const background = useRef({});

  // An invalidation reads again while the current schemas stay on screen.
  useEffect(() => {
    if (!activeProjectId) return;
    background.current = { projectId: activeProjectId, shown: false };
    const read = () =>
      applyRead(readSchemas(activeProjectId, false), latestRead, { setSchemas, setError, setLoading }, background.current);
    read();
    const onInvalidate = (projectId) => {
      if (projectId === activeProjectId) read();
    };
    listeners.add(onInvalidate);
    return () => {
      latestRead.current += 1;
      listeners.delete(onInvalidate);
    };
  }, [activeProjectId]);

  const refetch = useCallback(async () => {
    if (!activeProjectId) return;
    setLoading(true);
    setError(null);
    background.current.shown = false; // a failure here is shown
    await applyRead(readSchemas(activeProjectId, true), latestRead, { setSchemas, setError, setLoading }, background.current);
  }, [activeProjectId]);

  return { schemas, loading, error, refetch };
}
