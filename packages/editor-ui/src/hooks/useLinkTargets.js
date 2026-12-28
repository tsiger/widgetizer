import { useState, useEffect, useRef } from "react";
import { getAllPages } from "../queries/pageManager";
import { getCollectionSchemas, getCollectionItems } from "../queries/collectionManager";
import { reportThemeRefreshFailed } from "../lib/themeUpdateListeners.js";
import useProjectStore, { useDefaultLanguage, useExtraLanguages } from "../stores/projectStore";

/**
 * Loads the link-target options for the active project — all pages plus the items
 * of every `hasItemPages` collection — as a flat, grouped option list the shared
 * <Combobox> renders (a "Pages" group + one group per collection). Each option
 * carries a stable `value` (uuid) so a stored reference survives renames (#11);
 * collection-item options also carry `collectionType`/`slugPrefix`/`slug`.
 *
 * Module-cached per project (mirrors useCollections) so the many LinkInputs a page
 * can host don't each refetch. The cache only affects the picker's freshness — the
 * stored ref is a uuid and the rendered href is re-derived at render time, so a
 * briefly-stale label never produces a wrong link.
 *
 * A load that couldn't read everything (the page list, or some collection's
 * items) reports `failed`, keeps what it did read, and isn't cached, so the next
 * picker asks again; `retry` asks again now. A picker that already shows a list
 * keeps it for whatever a reload couldn't read; `stale` says that list was complete
 * once, so it may be out of date rather than short.
 *
 * @returns {{ options: Array, loading: boolean, failed: boolean, stale: boolean, retry: () => void }}
 */

const CACHE_DURATION = 60000; // 1 minute
const cache = new Map(); // cacheKey -> { data, time }
const inflight = new Map(); // cacheKey -> Promise
// Bumped by every invalidation. A load started before one may have read the old
// pages and items, so it must not refill the cache, or the change it missed stays
// out of the pickers until the TTL runs out.
let generation = 0;

// The languages are part of the identity, not just the project: adding or removing
// one, or changing the default, keeps the same project id while changing every
// answer this hook gives.
const KEY_SEPARATOR = "\n";
const cacheKey = (projectId, languageKey) => `${projectId}${KEY_SEPARATOR}${languageKey}`;

const invalidateListeners = new Set(); // every mounted picker: (projectId) => void

/**
 * Drop cached link targets so the next load refetches, and have the mounted
 * pickers of that project load again, keeping their options on screen meanwhile.
 * Call after creating, renaming, or deleting a page or collection item, or after
 * a theme update, so a new target shows immediately instead of after the cache TTL.
 * @param {string} [projectId] - Clear only this project, or all when omitted.
 */
export function invalidateLinkTargetsCache(projectId) {
  generation += 1;
  if (projectId) {
    const prefix = `${projectId}${KEY_SEPARATOR}`;
    for (const map of [cache, inflight]) {
      for (const key of map.keys()) {
        if (key.startsWith(prefix)) map.delete(key);
      }
    }
  } else {
    cache.clear();
    inflight.clear();
  }
  for (const listener of invalidateListeners) listener(projectId);
}

// Every mounted picker, so Try again in one refreshes them all: they share one
// load, and a failed load isn't cached for the others to pick up.
const retryListeners = new Set();
function retryAll() {
  for (const listener of retryListeners) listener();
}

/** Case-insensitive label sort for a predictable, human-friendly picker. */
const byLabel = (a, b) => String(a.label).localeCompare(String(b.label), undefined, { sensitivity: "base" });

const groupLabel = (schema) => schema.displayNamePlural || schema.displayName || schema.type;

const listKey = (type, language) => `${language}/${type}`;

/**
 * @returns {Promise<{ options: Array, complete: boolean, types: string[]|null, missing: Set<string> }>}
 *   `types`: the collections in picker order, null when they couldn't be listed;
 *   `missing`: the listKey of each list that couldn't be read. Rejects when the page
 *   list can't be read.
 */
async function loadTargets(languages, defaultLanguage) {
  // Every language, because a page may exist in only one of them (§4a) — grouped
  // language-major so a picker showing them all reads as one block per language.
  const pages = await getAllPages();

  const missing = new Set();
  let schemas = null;
  try {
    // Collection groups by display name A–Z, items A–Z within each group.
    schemas = (await getCollectionSchemas())
      .filter((s) => s.hasItemPages)
      .sort((a, b) => byLabel({ label: groupLabel(a) }, { label: groupLabel(b) }));
  } catch (err) {
    console.error("Failed to load collection schemas for link targets:", err);
  }

  const options = [];
  for (const language of languages) {
    // Pages group, A–Z. The picker order is independent of any collection's own
    // `defaultSort` — link targets read best alphabetically.
    options.push(
      ...pages
        .filter((p) => (p.language || defaultLanguage) === language)
        .map((p) => ({ value: p.uuid, label: p.name, slug: p.slug, isPage: true, group: "Pages", language }))
        .sort(byLabel),
    );

    for (const schema of schemas ?? []) {
      try {
        // The listing is per language, so ask once per language rather than
        // changing what every other caller of it receives.
        const items = await getCollectionItems(schema.type, {
          language: language === defaultLanguage ? undefined : language,
        });
        options.push(
          ...items
            .filter((it) => it.uuid)
            .map((it) => ({
              value: it.uuid,
              label: it.title || it.slug,
              isCollectionItem: true,
              collectionType: schema.type,
              slugPrefix: schema.slugPrefix,
              slug: it.slug,
              group: groupLabel(schema),
              language,
            }))
            .sort(byLabel),
        );
      } catch (err) {
        console.error(`Failed to load ${schema.type} items for link targets:`, err);
        missing.add(listKey(schema.type, language));
      }
    }
  }

  return {
    options,
    complete: Boolean(schemas) && missing.size === 0,
    types: schemas && schemas.map((schema) => schema.type),
    missing,
  };
}

/** A reload's targets, with what a picker already shows for the lists that couldn't be read. */
function keepMissing(result, shown, languages) {
  if (result.complete) return result.options;
  const items = (options, type, language) =>
    options.filter((o) => o.collectionType === type && o.language === language);
  const types = result.types ?? [...new Set(shown.filter((o) => o.isCollectionItem).map((o) => o.collectionType))];
  return languages.flatMap((language) => [
    ...result.options.filter((o) => o.isPage && o.language === language),
    ...types.flatMap((type) =>
      items(!result.types || result.missing.has(listKey(type, language)) ? shown : result.options, type, language),
    ),
  ]);
}

/**
 * One project's targets in these languages, from the cache or a load (shared
 * with any load already running for them). Sets no state, so the load effect
 * can call it.
 */
function readTargets(projectId, languageKey) {
  const key = cacheKey(projectId, languageKey);
  const cached = cache.get(key);
  if (cached && Date.now() - cached.time < CACHE_DURATION) {
    return Promise.resolve({ options: cached.data, complete: true });
  }
  let promise = inflight.get(key);
  if (!promise) {
    const startedIn = generation;
    const load = (async () => {
      try {
        const languages = languageKey.split(",");
        const result = await loadTargets(languages, languages[0]);
        if (result.complete && generation === startedIn) cache.set(key, { data: result.options, time: Date.now() });
        return result;
      } finally {
        // An invalidation may have dropped this load and a newer one taken its key.
        if (inflight.get(key) === load) inflight.delete(key);
      }
    })();
    inflight.set(key, load);
    promise = load;
  }
  return promise;
}

export default function useLinkTargets() {
  const activeProjectId = useProjectStore((state) => state.activeProject?.id);
  const defaultLanguage = useDefaultLanguage();
  const extraLanguages = useExtraLanguages();
  // A string, so the effect re-runs on a language change without depending on the
  // identity of the array the store happens to hold.
  const languageKey = [defaultLanguage, ...extraLanguages].join(",");

  const [options, setOptions] = useState([]);
  const [loading, setLoading] = useState(Boolean(activeProjectId));
  const [failed, setFailed] = useState(false);
  const [stale, setStale] = useState(false);
  // The options on screen and whose they are, for a reload that fails. `whole`: they
  // were complete once, so what a failed reload leaves is out of date, not missing.
  const shown = useRef({ key: null, options: [], whole: false });
  const [attempt, setAttempt] = useState(0);
  // Bumped by an invalidation. Not part of loadKey below: the reload it starts
  // isn't shown as loading.
  const [refresh, setRefresh] = useState(0);

  // Another project, language set or Try again loads anew; without a project
  // there is nothing to offer. Reset while rendering, so loading shows as soon
  // as one of them changes.
  const loadKey = JSON.stringify([activeProjectId, languageKey, attempt]);
  const [loadedFor, setLoadedFor] = useState(loadKey);
  if (loadedFor !== loadKey) {
    setLoadedFor(loadKey);
    if (activeProjectId) {
      setLoading(true);
    } else {
      setOptions([]);
      setFailed(false);
      setLoading(false);
    }
  }

  useEffect(() => {
    const listener = () => setAttempt((n) => n + 1);
    retryListeners.add(listener);
    return () => retryListeners.delete(listener);
  }, []);

  useEffect(() => {
    const listener = (projectId) => {
      if (!projectId || projectId === activeProjectId) setRefresh((n) => n + 1);
    };
    invalidateListeners.add(listener);
    return () => invalidateListeners.delete(listener);
  }, [activeProjectId]);

  useEffect(() => {
    if (!activeProjectId) return undefined;
    let cancelled = false;
    const key = cacheKey(activeProjectId, languageKey);
    if (shown.current.key !== key) shown.current = { key, options: [], whole: false };
    const show = (next, complete) => {
      shown.current = { key, options: next, whole: shown.current.whole || complete };
      setOptions(next);
      setFailed(!complete);
      setStale(!complete && shown.current.whole);
      if (!complete) reportThemeRefreshFailed(activeProjectId);
    };

    readTargets(activeProjectId, languageKey)
      .then((result) => {
        if (cancelled) return;
        show(keepMissing(result, shown.current.options, languageKey.split(",")), result.complete);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error("Failed to load link targets:", err);
        show(shown.current.options, false);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeProjectId, languageKey, attempt, refresh]);

  return { options, loading, failed, stale, retry: retryAll };
}
