import { useState, useEffect, useCallback, useRef } from "react";
import { getCollectionItems } from "../queries/collectionManager";
import useOnThemeUpdate from "./useOnThemeUpdate";
import useProjectStore, { useDefaultLanguage, useExtraLanguages } from "../stores/projectStore";

/**
 * One collection's items in every language, joined in language order. Sets no
 * state, so the load effect can call it. Returns null once `superseded()` says
 * a newer load has started.
 */
async function readItems(type, paramsKey, languageKey, superseded) {
  const base = paramsKey ? JSON.parse(paramsKey) : undefined;
  const languages = languageKey.split(",");
  const merged = [];
  for (const language of languages) {
    const data = await getCollectionItems(type, {
      ...base,
      ...(language === languages[0] ? {} : { language }),
    });
    if (superseded()) return null;
    if (Array.isArray(data)) merged.push(...data);
  }
  return merged;
}

/**
 * Loads the items of a single collection type for the active project. Plain
 * useState + useEffect, mirroring useCollections. Unlike schemas, item lists are
 * not cached across navigations — list pages mutate them frequently, so each
 * mount fetches fresh and exposes refetch() for after-write refreshes.
 *
 * The listing is per language, so on a multilingual site every language is asked
 * for and the results merged — the tabs, the count and the translation chips all
 * come from that one list, the way `getAllPages` already answers for pages. Each
 * language keeps its own order, which is what its `_order.json` records.
 *
 * @param {string} type - Collection type slug
 * @param {Object} [params] - Optional query params (sort, invalid, limit, offset)
 * @returns {{ items: Array, loading: boolean, error: Error|null, refetch: () => Promise<void> }}
 */
export default function useCollectionItems(type, params) {
  const activeProjectId = useProjectStore((state) => state.activeProject?.id);
  const defaultLanguage = useDefaultLanguage();
  const extraLanguages = useExtraLanguages();
  const languageKey = [defaultLanguage, ...extraLanguages].join(",");
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(Boolean(activeProjectId && type));
  const [error, setError] = useState(null);
  // Only the newest load may write. The list screen stays mounted when the user
  // switches collection, so a slower load for the previous one would otherwise
  // land last and show its items under the new collection's name, where Delete,
  // Duplicate and Reorder act on the new collection by the old items' slugs.
  const latestLoad = useRef(0);
  const unmounted = useRef(false);

  // Serialize params so the callback identity only changes on real param changes.
  const paramsKey = params ? JSON.stringify(params) : "";

  const fetchItems = useCallback(async () => {
    const load = ++latestLoad.current;
    const superseded = () => load !== latestLoad.current;

    if (!activeProjectId || !type) {
      setItems([]);
      setLoading(false);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const merged = await readItems(type, paramsKey, languageKey, superseded);
      // Checked again after the await: a newer load may have started meanwhile.
      if (merged === null || superseded()) return;
      setItems(merged);
    } catch (err) {
      if (superseded()) return;
      setError(err);
      setItems([]);
    } finally {
      if (!superseded()) setLoading(false);
    }
  }, [activeProjectId, type, paramsKey, languageKey]);

  // A new collection, project or language set loads behind the spinner; without
  // a project or a collection there is nothing to load. Reset while rendering,
  // so the spinner shows as soon as one of them changes.
  const loadKey = JSON.stringify([activeProjectId, type, paramsKey, languageKey]);
  const [loadedFor, setLoadedFor] = useState(loadKey);
  if (loadedFor !== loadKey) {
    setLoadedFor(loadKey);
    setError(null);
    if (activeProjectId && type) {
      setLoading(true);
    } else {
      setItems([]);
      setLoading(false);
    }
  }

  // The load runs here rather than through fetchItems: an effect may not call a
  // function of this hook that sets state (react-hooks/set-state-in-effect).
  useEffect(() => {
    const load = ++latestLoad.current;
    const superseded = () => load !== latestLoad.current;
    if (activeProjectId && type) {
      (async () => {
        try {
          const merged = await readItems(type, paramsKey, languageKey, superseded);
          // Checked again after the await: a newer load may have started meanwhile.
          if (merged === null || superseded()) return;
          setItems(merged);
        } catch (err) {
          if (superseded()) return;
          setError(err);
          setItems([]);
        } finally {
          if (!superseded()) setLoading(false);
        }
      })();
    }
    // Leaving the screen, or a new collection, project or language set, makes
    // any load still running stale.
    return () => {
      latestLoad.current += 1;
    };
  }, [activeProjectId, type, paramsKey, languageKey]);

  // Titles and the invalid mark come from the collection's schema, which a theme
  // update can change. This read stays in the background: the items on screen
  // stay until it answers, and if it fails, and a load already running carries on.
  const latestRefresh = useRef(0);
  useOnThemeUpdate(async () => {
    if (!type) return;
    const refresh = ++latestRefresh.current;
    const load = latestLoad.current;
    const superseded = () => refresh !== latestRefresh.current || load !== latestLoad.current;
    try {
      const merged = await readItems(type, paramsKey, languageKey, superseded);
      if (merged === null || superseded()) return;
      latestLoad.current += 1; // a load still running read the items before this
      setItems(merged);
      setError(null);
      setLoading(false);
    } catch (err) {
      console.error("Failed to load the items after a theme update:", err);
      return false;
    }
  });

  // `refetch` keeps one identity and always loads for the current collection,
  // project and languages: a caller holding it from an earlier render (an edit
  // that finishes after the user moved on) must not load what that render saw.
  // Once the screen is gone there is nothing left to refresh.
  const currentFetch = useRef(fetchItems);
  useEffect(() => {
    currentFetch.current = fetchItems;
  }, [fetchItems]);
  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
    };
  }, []);
  const refetch = useCallback(() => (unmounted.current ? Promise.resolve() : currentFetch.current()), []);

  return { items, loading, error, refetch };
}
