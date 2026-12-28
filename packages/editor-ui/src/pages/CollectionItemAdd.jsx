import { useState, useEffect, useRef } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";

import PageLayout from "../components/layout/PageLayout";
import LoadingSpinner from "../components/ui/LoadingSpinner";
import CollectionItemForm from "../components/collections/CollectionItemForm";
import useToastStore from "../stores/toastStore";
import useProjectStore from "../stores/projectStore";
import { getCollectionSchema, createCollectionItem } from "../queries/collectionManager";
import { invalidateMediaCache } from "../queries/mediaManager";
import { invalidateLinkTargetsCache } from "../hooks/useLinkTargets";
import useGuardedFormPage from "../hooks/useGuardedFormPage";
import useOnThemeUpdate from "../hooks/useOnThemeUpdate";
import { createLoadOrder } from "../lib/loadOrder";
import { useEditorPath } from "../lib/routeBase.jsx";
import { itemsListHref } from "../lib/contentRoutes";

export default function CollectionItemAdd() {
  const { t } = useTranslation();
  const { type } = useParams();
  const [searchParams] = useSearchParams();
  // A new item belongs to the language tab it was started from.
  const language = searchParams.get("language") || undefined;
  const [schema, setSchema] = useState(null);
  const [loading, setLoading] = useState(true);
  // The route can move to another collection while this page stays mounted;
  // its form waits for that collection's schema. Set while rendering, so the
  // previous collection's form never shows for a moment first.
  const [loadingFor, setLoadingFor] = useState(type);
  if (loadingFor !== type) {
    setLoadingFor(type);
    setLoading(true);
  }
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isDirty, setIsDirty] = useState(false);

  const showToast = useToastStore((state) => state.showToast);
  const { navigateSafely, getDirtyTitle } = useGuardedFormPage(isDirty);
  const editorPath = useEditorPath();

  const [schemaLoads] = useState(createLoadOrder);
  useEffect(() => {
    let cancelled = false;
    const isNewestSchema = schemaLoads.start();
    getCollectionSchema(type)
      .then((data) => {
        if (!cancelled && isNewestSchema()) setSchema(data);
      })
      .catch((err) => {
        if (!cancelled && !isNewestSchema.superseded()) showToast(err.message || t("collectionsForm.loadError"), "error");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type]);

  const currentType = useRef(type);
  useEffect(() => {
    currentType.current = type;
  }, [type]);
  // A theme update can change the collection's fields. The form keeps what was
  // typed, and keeps the schema it has if this read fails.
  useOnThemeUpdate(() => {
    const isNewestSchema = schemaLoads.start();
    return getCollectionSchema(type)
      .then((data) => {
        if (currentType.current !== type || !isNewestSchema()) return;
        setSchema(data);
        setLoading(false);
      })
      .catch((err) => {
        // Gone from the theme: nothing typed here can be saved any more.
        if (err?.status !== 404) return false;
        if (currentType.current === type && !isNewestSchema.superseded()) {
          showToast(err.message || t("collectionsForm.loadError"), "error");
        }
      });
  });

  const handleSubmit = async (formData) => {
    setIsSubmitting(true);
    try {
      await createCollectionItem(type, { ...formData, ...(language ? { language } : {}) });
      showToast(t("collectionsForm.toasts.createSuccess", { name: schema?.displayName || type }), "success");

      const activeProject = useProjectStore.getState().activeProject;
      invalidateMediaCache(activeProject?.id);
      invalidateLinkTargetsCache(activeProject?.id);

      navigateSafely(editorPath(itemsListHref(type, language)));
      return true;
    } catch (err) {
      showToast(err.message || t("collectionsForm.toasts.createError"), "error");
      return false;
    } finally {
      setIsSubmitting(false);
    }
  };

  const title = schema ? t("collectionsForm.addTitle", { name: schema.displayName }) : t("collectionsForm.loading");

  if (loading) {
    return (
      <PageLayout title={t("collectionsForm.loading")}>
        <LoadingSpinner message={t("collectionsForm.loading")} />
      </PageLayout>
    );
  }

  return (
    <PageLayout title={getDirtyTitle(title)}>
      {schema && (
        <CollectionItemForm
          schema={schema}
          // Not saved yet, so the form has nothing to read its language from —
          // without this its link pickers would open in the default language.
          initialData={{ slug: "", settings: {}, language }}
          onSubmit={handleSubmit}
          isSubmitting={isSubmitting}
          submitLabel={t("collectionsForm.create")}
          onCancel={() => navigateSafely(editorPath(itemsListHref(type, language)))}
          onDirtyChange={setIsDirty}
          isDirty={isDirty}
        />
      )}
    </PageLayout>
  );
}
