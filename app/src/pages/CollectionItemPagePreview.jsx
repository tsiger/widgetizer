import { useEffect, useMemo, useRef } from "react";
import { useParams, useOutletContext } from "react-router-dom";

import useCollections from "@widgetizer/editor-ui/hooks/useCollections";
import { getCollectionItem, previewCollectionItem } from "@widgetizer/editor-ui/queries/collectionManager";
import { buildPreviewUrl } from "@widgetizer/editor-ui/lib/previewBase";

/**
 * Standalone site preview for a collection item page, reached by navigating to
 * `/preview/collection/:prefix/:slug` — from the editor's item Preview button or
 * by clicking a nested item link while browsing the site preview. A thin child of
 * SitePreviewLayout: it resolves the URL slugPrefix to a collection type via
 * useCollections (only hasItemPages collections qualify), loads the saved item,
 * requests a render token through previewCollectionItem -> /render/:token, and
 * reports the iframe src up to the layout. All chrome lives in the layout.
 */
export default function CollectionItemPagePreview() {
  const { prefix, slug, lang } = useParams();
  const { setPreview } = useOutletContext();
  const { schemas, loading: schemasLoading } = useCollections();

  // Resolve the URL slugPrefix (e.g. "rooms") to a collection type (e.g.
  // "accommodation"). Only collections that actually produce item pages qualify.
  const schema = useMemo(
    () => (schemas || []).find((s) => s.slugPrefix === prefix && s.hasItemPages),
    [schemas, prefix],
  );

  // The item on show. The collections are read again after a theme update: the item
  // is then rendered again, and stays on show until that answers, or if it fails.
  const shown = useRef(null);
  const showing = `${lang ?? ""}/${prefix}/${slug}`;

  useEffect(() => {
    if (schemasLoading) {
      shown.current = null;
      setPreview({ src: null, loading: true, notFound: false });
      return undefined;
    }
    if (!schema) {
      shown.current = null;
      setPreview({ src: null, loading: false, notFound: true });
      return undefined;
    }

    let cancelled = false;
    if (shown.current !== showing) setPreview({ src: null, loading: true, notFound: false });
    (async () => {
      try {
        const item = await getCollectionItem(schema.type, slug, lang);
        const { token } = await previewCollectionItem({
          collectionType: schema.type,
          slug: item.slug,
          settings: item.settings || {},
          // The render needs it too: it decides which globals and menus the item
          // page is wrapped in, and where its own links point.
          ...(item.language ? { language: item.language } : {}),
        });
        if (cancelled) return;
        shown.current = showing;
        setPreview({ src: buildPreviewUrl(token), loading: false, notFound: false });
      } catch {
        if (!cancelled && shown.current !== showing) setPreview({ src: null, loading: false, notFound: true });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [schema, schemasLoading, slug, lang, showing, setPreview]);

  return null;
}
