import { useState, useEffect, useRef, useCallback } from "react";
import { useParams, useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";

import PageLayout from "../components/layout/PageLayout";
import MenuEditor from "../components/menus/MenuEditor";
import { ensureIds } from "../components/menus/MenuEditor/utils/menuUtils";
import { EditingLanguageProvider } from "../lib/editingLanguage.jsx";
import LoadingSpinner from "../components/ui/LoadingSpinner";
import Button from "../components/ui/Button";

import { getMenu, updateMenu } from "../queries/menuManager";

import useToastStore from "../stores/toastStore";
import useGuardedFormPage from "../hooks/useGuardedFormPage";
import { useEditorPath } from "../lib/routeBase.jsx";
import { menusListHref } from "../lib/contentRoutes";

// The editor finds items by id, so every item has to have one.
const withItemIds = (menu) => ({ ...menu, items: ensureIds(menu.items) });

const isSameItems = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Returns the items without the given one, wherever it is nested
function removeItem(items, id) {
  const filtered = items.filter((item) => item.id !== id);
  if (filtered.length < items.length) return filtered;
  return items.map((item) => (item.items?.length > 0 ? { ...item, items: removeItem(item.items, id) } : item));
}

export default function MenuStructure() {
  const { t } = useTranslation();
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  // An id is unique per language; saving needs nothing, the loaded menu carries
  // its own `language` and the whole object goes back.
  const language = searchParams.get("language") || undefined;
  const navigate = useNavigate();
  const editorPath = useEditorPath();
  // The only copy of the menu being edited: MenuEditor shows it and sends changes.
  const [menu, setMenu] = useState(null);
  // The items as last loaded or saved, to tell whether there are unsaved changes.
  const [savedItems, setSavedItems] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // Counts the menus opened, so a late reply about an earlier one is ignored.
  const loadCountRef = useRef(0);
  const showToast = useToastStore((state) => state.showToast);

  const isDirty = menu !== null && !isSameItems(menu.items, savedItems);
  const { getDirtyTitle } = useGuardedFormPage(isDirty);

  // Takes an updater, not items, so changes that arrive together all count.
  const handleItemsChange = useCallback((updateItems) => {
    setMenu((current) => ({ ...current, items: updateItems(current.items) }));
  }, []);

  // Handle item deletion directly (no confirmation)
  const handleDeleteItem = (itemToDelete) => {
    handleItemsChange((items) => removeItem(items, itemToDelete.id));

    // Show success message with subtle feedback
    showToast(
      t("menuStructure.toasts.itemDeleted", {
        label: itemToDelete.label || t("menuStructure.toasts.defaultItemLabel"),
      }),
      "success",
    );
  };

  // Load menu data
  useEffect(() => {
    const load = ++loadCountRef.current;
    const isCurrent = () => load === loadCountRef.current;

    async function loadMenu() {
      try {
        setLoading(true);
        const data = withItemIds(await getMenu(id, language));
        if (!isCurrent()) return;
        setMenu(data);
        setSavedItems(data.items);
      } catch (err) {
        if (isCurrent()) showToast(err.message || t("menuStructure.toasts.loadError"), "error");
      } finally {
        if (isCurrent()) setLoading(false);
      }
    }

    loadMenu();
  }, [id, language, showToast, t]);

  // Save menu
  const handleSave = async () => {
    const load = loadCountRef.current;
    try {
      setSaving(true);
      const savedMenu = withItemIds(await updateMenu(menu.id, menu));
      if (load === loadCountRef.current) {
        setSavedItems(savedMenu.items);
        // Take the saved data (including the new timestamp), but keep items
        // edited since the save started: they are the next unsaved changes.
        setMenu((current) =>
          isSameItems(current.items, menu.items) ? savedMenu : { ...savedMenu, items: current.items },
        );
      }
      showToast(t("menuStructure.toasts.saveSuccess"), "success");
    } catch (err) {
      showToast(err.message || t("menuStructure.toasts.saveError"), "error");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <PageLayout title={t("menuStructure.title")}>
        <LoadingSpinner message={t("menuStructure.loading")} />
      </PageLayout>
    );
  }

  if (!menu) {
    showToast(t("menuStructure.toasts.notFound"), "error");
    return <PageLayout title={t("menuStructure.title")}>{t("menuStructure.notFound")}</PageLayout>;
  }

  return (
    <PageLayout
      title={getDirtyTitle(menu.name)}
      description={t("menuStructure.description")}
      additionalButtons={
        <Button variant="secondary" onClick={() => navigate(editorPath(menusListHref(language)))}>
          {t("forms.common.cancel")}
        </Button>
      }
      buttonProps={{
        onClick: handleSave,
        children: (
          <>
            {saving ? t("menuStructure.saving") : t("menuStructure.save")}
            {isDirty && <span className="w-2 h-2 bg-pink-500 rounded-full -mt-2" />}
          </>
        ),
        disabled: saving || !isDirty,
        variant: isDirty ? "dark" : "primary",
      }}
    >
      <EditingLanguageProvider language={menu.language}>
        <MenuEditor items={menu.items} onChange={handleItemsChange} onDeleteItem={handleDeleteItem} />
      </EditingLanguageProvider>
    </PageLayout>
  );
}
