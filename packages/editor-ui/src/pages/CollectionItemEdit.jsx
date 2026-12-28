import { useState, useEffect, useRef } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ChevronLeft } from "lucide-react";

import PageLayout from "../components/layout/PageLayout";
import LoadingSpinner from "../components/ui/LoadingSpinner";
import Button from "../components/ui/Button";
import CollectionItemForm from "../components/collections/CollectionItemForm";
import useToastStore from "../stores/toastStore";
import useProjectStore from "../stores/projectStore";
import { getCollectionSchema, getCollectionItem, updateCollectionItem } from "../queries/collectionManager";
import { invalidateMediaCache } from "../queries/mediaManager";
import { invalidateLinkTargetsCache } from "../hooks/useLinkTargets";
import useGuardedFormPage from "../hooks/useGuardedFormPage";
import useOnThemeUpdate from "../hooks/useOnThemeUpdate";
import { createLoadOrder } from "../lib/loadOrder";
import { itemEditHref, itemsListHref } from "../lib/contentRoutes";
import { useEditorPath } from "../lib/routeBase.jsx";

export default function CollectionItemEdit() {
  const { t } = useTranslation();
  const { type, slug } = useParams();
  const [searchParams] = useSearchParams();
  // A slug is unique per language, so which item is open travels in the URL —
  // and back out on save. Unlike a page, the form submits its own fields rather
  // than the whole item, so the language has to be put back on the way out.
  const language = searchParams.get("language") || undefined;
  const navigate = useNavigate();

  const [schema, setSchema] = useState(null);
  const [item, setItem] = useState(null);
  const [loading, setLoading] = useState(true);
  // The route can move to another item while this page stays mounted (a slug
  // changed on save, another language); the form waits for that item. Set
  // while rendering, so the previous item's form never shows for a moment.
  const itemKey = JSON.stringify([type, slug, language]);
  const [loadingFor, setLoadingFor] = useState(itemKey);
  if (loadingFor !== itemKey) {
    setLoadingFor(itemKey);
    setItem(null);
    setLoading(true);
  }
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showBackAction, setShowBackAction] = useState(false);
  const [isDirty, setIsDirty] = useState(false);

  const showToast = useToastStore((state) => state.showToast);
  const { navigateSafely, getDirtyTitle } = useGuardedFormPage(isDirty);
  const editorPath = useEditorPath();

  const [schemaLoads] = useState(createLoadOrder);
  useEffect(() => {
    let cancelled = false;
    const isNewestSchema = schemaLoads.start();
    const schemaRead = getCollectionSchema(type).then(
      (schemaData) => {
        if (!cancelled && isNewestSchema()) setSchema(schemaData);
      },
      (err) => {
        // A theme update's own read already brought a newer schema.
        if (!isNewestSchema.superseded()) throw err;
      },
    );
    const itemRead = getCollectionItem(type, slug, language).then((itemData) => {
      if (!cancelled) setItem(itemData);
    });
    Promise.all([schemaRead, itemRead])
      .catch((err) => {
        if (!cancelled) showToast(err.message || t("collectionsForm.loadError"), "error");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, slug, language]);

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
        if (currentType.current === type && isNewestSchema()) setSchema(data);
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
      const itemLanguage = item?.language || language;
      const updated = await updateCollectionItem(type, slug, {
        ...formData,
        ...(itemLanguage ? { language: itemLanguage } : {}),
      });

      const savedName = updated?.title || schema?.displayName || type;
      const activeProject = useProjectStore.getState().activeProject;
      invalidateMediaCache(activeProject?.id);
      invalidateLinkTargetsCache(activeProject?.id);

      if (updated.slug !== slug) {
        navigateSafely(editorPath(itemEditHref(type, updated, !!language)), { replace: true });
        showToast(t("collectionsForm.toasts.updateSuccessUrlChanged", { name: savedName }), "success");
      } else {
        showToast(t("collectionsForm.toasts.updateSuccess", { name: savedName }), "success");
      }
      setItem(updated);
      setIsDirty(false);
      setShowBackAction(true);
      return true;
    } catch (err) {
      showToast(err.message || t("collectionsForm.toasts.updateError"), "error");
      return false;
    } finally {
      setIsSubmitting(false);
    }
  };

  if (loading) {
    return (
      <PageLayout title={t("collectionsForm.loading")}>
        <LoadingSpinner message={t("collectionsForm.loading")} />
      </PageLayout>
    );
  }

  const title = schema ? t("collectionsForm.editTitle", { name: schema.displayName }) : t("collectionsForm.editTitle");

  return (
    <PageLayout title={getDirtyTitle(title)}>
      {showBackAction && (
        <div className="mb-4 flex flex-wrap gap-3">
          <Button variant="secondary" onClick={() => navigate(editorPath(itemsListHref(type, language)))} icon={<ChevronLeft size={18} />}>
            {t("collectionsForm.backToList")}
          </Button>
        </div>
      )}

      {schema && item && (
        <CollectionItemForm
          schema={schema}
          initialData={item}
          onSubmit={handleSubmit}
          isSubmitting={isSubmitting}
          submitLabel={t("collectionsForm.saveChanges")}
          onCancel={() => navigateSafely(editorPath(itemsListHref(type, language)))}
          onDirtyChange={setIsDirty}
          isDirty={isDirty}
        />
      )}
    </PageLayout>
  );
}
