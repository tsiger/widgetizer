import { useEffect, useRef, useState } from "react";
import { getAllPages } from "../queries/pageManager";
import { getCollectionSchemas, getCollectionItems } from "../queries/collectionManager";
import { reportThemeRefreshFailed } from "../lib/themeUpdateListeners.js";
import useOnThemeUpdate from "./useOnThemeUpdate";
import { buildUsageTitleMap } from "../utils/mediaUsageDisplay";

/**
 * The titles the media library's "Used in" labels show, keyed by usage source
 * (`page:<uuid>`, `collection:<uuid>`, `global:…`).
 *
 * When the page list can't be loaded the map keeps only the global labels, so
 * pages and items show as their bare sources, and `onError` is called so the
 * screen can say why.
 *
 * @param {{ project: object|null, defaultLanguage: string, languages: string[], onError: Function }} options
 * @returns {Record<string, string>}
 */
export default function useMediaUsageTitles({ project, defaultLanguage, languages, onError }) {
  const [usageTitleMap, setUsageTitleMap] = useState({});
  // The latest callback, without making a new one reload the titles.
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  });

  // Bumped by a theme update, which can add pages and change item titles: the
  // titles load again, and stay as they are if part of that fails.
  const [refresh, setRefresh] = useState(0);
  const loadedRefresh = useRef(0);
  useOnThemeUpdate(() => setRefresh((count) => count + 1));

  useEffect(() => {
    let cancelled = false;
    const isRefresh = loadedRefresh.current !== refresh;
    loadedRefresh.current = refresh;
    async function loadUsageTitles() {
      if (!project) {
        setUsageTitleMap({});
        return;
      }

      const failed = [];
      const orNone = (error) => {
        failed.push(error);
        return [];
      };
      try {
        // Pages + collections feed the "Used in" labels. A collections failure
        // must not blank the page titles, so it degrades to [] independently.
        // Pages come back in every language at once; items are listed one
        // language at a time, so each language is asked for.
        const itemsIn = (type, language) =>
          getCollectionItems(type, language ? { language } : undefined)
            .then((items) =>
              Array.isArray(items) ? items.map((item) => ({ ...item, language: item.language || language })) : [],
            )
            .catch(orNone);
        const [pages, schemas] = await Promise.all([getAllPages(), getCollectionSchemas().catch(orNone)]);
        const collections = await Promise.all(
          schemas.map(async (schema) => ({
            schema,
            items: (
              await Promise.all([itemsIn(schema.type), ...languages.map((code) => itemsIn(schema.type, code))])
            ).flat(),
          })),
        );
        if (isRefresh && failed.length) throw failed[0];
        if (!cancelled) setUsageTitleMap(buildUsageTitleMap({ pages, collections, defaultLanguage }));
      } catch (error) {
        if (cancelled) return;
        if (isRefresh) {
          console.error("Failed to load usage titles after a theme update:", error);
          reportThemeRefreshFailed(project.id);
          return;
        }
        setUsageTitleMap(buildUsageTitleMap());
        onErrorRef.current?.(error);
      }
    }

    loadUsageTitles();
    return () => {
      cancelled = true;
    };
  }, [project, defaultLanguage, languages, refresh]);

  return usageTitleMap;
}
