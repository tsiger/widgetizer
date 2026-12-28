import { useState, useEffect, useRef } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Palette, Pencil, Trash2, Copy, Search, Check, FileText, CirclePlus, MoreVertical } from "lucide-react";
import {
  getAllPages,
  deletePage,
  duplicatePage,
  bulkDeletePages,
  createPageLanguageVersion,
} from "../queries/pageManager";
import { serverErrorMessage } from "../lib/apiFetch";
import { invalidateMediaCache } from "../queries/mediaManager";
import { hasIncompleteReferenceCleanup } from "../lib/referenceCleanupWarning";
import { invalidateLinkTargetsCache } from "../hooks/useLinkTargets";
import { usePageSelection } from "../hooks/usePageSelection";
import useConfirmationAction from "../hooks/useConfirmationAction";
import useFormatDate from "../hooks/useFormatDate";
import useToastStore from "../stores/toastStore";
import useProjectStore, { useDefaultLanguage, useIsMultilang } from "../stores/projectStore";
import useTranslationVersions from "../hooks/useTranslationVersions";
import useOnThemeUpdate from "../hooks/useOnThemeUpdate";
import { createLoadOrder } from "../lib/loadOrder";
import LanguageTabs from "../components/content/LanguageTabs";
import useListLanguage from "../hooks/useListLanguage";
import TranslationChips from "../components/content/TranslationChips";
import { pageEditorHref, pageSettingsHref, pageAddHref } from "../lib/contentRoutes";
import usePageListStore from "../stores/pageListStore";
import PageLayout from "../components/layout/PageLayout";
import Button, { IconButton } from "../components/ui/Button";
import Table from "../components/ui/Table";
import { sortItemsByCopyName } from "../utils/copyNameSort";
import LoadingSpinner from "../components/ui/LoadingSpinner";
import { useEditorPath } from "../lib/routeBase.jsx";

// Before the first render no project's list has been asked for.
const NOT_LOADED = Symbol("not loaded");

export default function Pages() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const editorPath = useEditorPath();
  const [pages, setPages] = useState([]);
  // A list that failed to load must not read as a site without pages.
  const [loadFailed, setLoadFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState("");
  const [openMenuId, setOpenMenuId] = useState(null);
  const menuRef = useRef(null);
  const {
    selectedPages,
    togglePageSelection,
    selectAllPages,
    deselectPage,
    deselectPages,
    clearSelection,
    isAllSelected,
  } = usePageSelection();
  const { formatDate } = useFormatDate();
  const showToast = useToastStore((state) => state.showToast);
  const activeProject = useProjectStore((state) => state.activeProject);
  const isMultilang = useIsMultilang();
  const defaultLanguage = useDefaultLanguage();
  const [activeLanguage, setActiveLanguage] = useListLanguage();

  // Reloads the list (Retry, after a create or a delete). The load when the
  // project changes, in the effect below, does the same and must stay in step.
  const [loads] = useState(createLoadOrder);
  const loadPages = async () => {
    const isNewest = loads.start();
    try {
      setLoading(true);
      const data = await getAllPages();
      if (!isNewest()) return;
      setPages(data);
      setLoadFailed(false);
      // Signal components that derive state from the page list (e.g. the Sidebar's
      // Site-preview gate) so they re-check after an in-place create/delete.
      usePageListStore.getState().notifyPagesChanged();
    } catch (error) {
      if (isNewest.superseded()) return;
      console.error("Error loading pages:", error);
      setLoadFailed(true);
      showToast(t("pages.toasts.loadError"), "error");
    } finally {
      setLoading(false);
    }
  };

  // Handle page deletion with confirmation
  const handleDelete = async (data) => {
    try {
      if (data.isBulkDelete) {
        const result = await bulkDeletePages(data.pageIds, data.language);
        deselectPages(data.pageIds);
        // Deleted either way; the warning is about links elsewhere that still
        // point at them, not about the deletion having failed.
        showToast(
          hasIncompleteReferenceCleanup(result)
            ? t("pages.toasts.deleteBulkLinksIncomplete", { count: data.pageIds.length })
            : t("pages.toasts.deleteBulkSuccess", { count: data.pageIds.length }),
          hasIncompleteReferenceCleanup(result) ? "warning" : "success",
        );
      } else {
        const result = await deletePage(data.pageId, data.language);
        // The deleted page may also be checkbox-selected; drop it so the
        // selection count and bulk actions don't keep referencing a gone id.
        deselectPage(data.pageId);
        showToast(
          hasIncompleteReferenceCleanup(result)
            ? t("pages.toasts.deleteLinksIncomplete")
            : t("pages.toasts.deleteSuccess"),
          hasIncompleteReferenceCleanup(result) ? "warning" : "success",
        );
      }
      if (activeProject) {
        invalidateMediaCache(activeProject.id);
        invalidateLinkTargetsCache(activeProject.id);
      }
      loadPages();
    } catch (error) {
      console.error("Error deleting page(s):", error);
      showToast(t("pages.toasts.deleteError"), "error");
    }
  };

  const handleNewPage = () => {
    // A new page belongs to the language being looked at.
    navigate(editorPath(pageAddHref(isMultilang ? activeLanguage : undefined)));
  };

  const pageEditorPath = (page) => editorPath(pageEditorHref(page, isMultilang));

  // Every language comes back in one request, so a row's siblings are already
  // in hand: no lookup per row, and the chips stay right after any change.
  const { siblingsOf, createIn, pendingKey } = useTranslationVersions({
    entries: pages,
    defaultLanguage,
    createVersion: (page, targetLanguage) =>
      createPageLanguageVersion(page.id, { targetLanguage, sourceLanguage: page.language }),
    // The list changes wherever the user is now, a language tab included; only a
    // user still here is taken to the new version.
    afterCreate: () => loadPages(),
    onCreated: (created) => navigate(pageEditorPath(created)),
  });

  const { confirm, confirmationModal } = useConfirmationAction(handleDelete);

  // Another project (or none) starts with nothing selected; its list loads
  // behind the spinner, and without a project there is nothing to load. Reset
  // while rendering, so the previous project's rows are hidden as soon as the
  // project changes (a failed load still shows them, marked out of date).
  const projectId = activeProject?.id;
  const [loadedFor, setLoadedFor] = useState(NOT_LOADED);
  if (loadedFor !== projectId) {
    setLoadedFor(projectId);
    clearSelection();
    if (projectId) {
      setLoading(true);
    } else {
      setPages([]);
      setLoadFailed(false);
      setLoading(false);
    }
  }

  // The load runs here rather than through loadPages: the lint rule
  // react-hooks/set-state-in-effect flags an effect that calls a function of
  // this component that sets state.
  useEffect(() => {
    if (!projectId) return;
    const isNewest = loads.start();
    (async () => {
      try {
        const data = await getAllPages();
        if (!isNewest()) return;
        setPages(data);
        setLoadFailed(false);
        usePageListStore.getState().notifyPagesChanged();
      } catch (error) {
        if (isNewest.superseded()) return;
        console.error("Error loading pages:", error);
        setLoadFailed(true);
        showToast(t("pages.toasts.loadError"), "error");
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  // A theme update can add pages. The list stays as it is if this read fails.
  useOnThemeUpdate(async () => {
    const isNewest = loads.start();
    try {
      const data = await getAllPages();
      if (!isNewest()) return;
      setPages(data);
      setLoadFailed(false);
      setLoading(false);
    } catch (error) {
      console.error("Error loading pages after a theme update:", error);
      return false;
    }
  });

  useEffect(() => {
    function handleClickOutside(event) {
      if (menuRef.current && !menuRef.current.contains(event.target)) {
        setOpenMenuId(null);
      }
    }

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    function handleKeyDown(event) {
      if (event.key === "Escape") {
        setOpenMenuId(null);
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, []);

  const handleDeletePage = (pageId, pageName, language) => {
    confirm({
      title: t("pages.deleteModal.title"),
      message: t("pages.deleteModal.message", { name: pageName }),
      confirmText: t("pages.deleteModal.confirm"),
      cancelText: t("pages.deleteModal.cancel"),
      variant: "danger",
      data: { pageId, pageName, language, isBulkDelete: false },
      // Opened from the row menu, which closes on the same click — hand focus
      // back to its trigger, not to the menu item that is about to unmount.
      returnFocusTo: menuRef.current?.querySelector('[aria-haspopup="menu"]'),
    });
  };

  const handleBulkDelete = () => {
    const selectedCount = selectedPages.length;
    confirm({
      title: t("pages.deleteModal.titleBulk"),
      message: t("pages.deleteModal.messageBulk", { count: selectedCount }),
      confirmText: t("pages.deleteModal.confirmBulk", { count: selectedCount }),
      cancelText: t("pages.deleteModal.cancel"),
      variant: "danger",
      data: { pageIds: selectedPages, language: activeLanguage, isBulkDelete: true },
    });
  };

  const handleDuplicatePage = async (pageId, language) => {
    try {
      await duplicatePage(pageId, language);
      showToast(t("pages.toasts.duplicateSuccess"), "success");
      loadPages();
      // Invalidate media cache since the duplicate may reference the same images
      if (activeProject) {
        invalidateMediaCache(activeProject.id);
        invalidateLinkTargetsCache(activeProject.id);
      }
    } catch (error) {
      console.error("Error duplicating page:", error);
      showToast(serverErrorMessage(error) || t("pages.toasts.duplicateError"), "error");
    }
  };

  const handleSelectAll = () => {
    if (isAllSelected(filteredPages)) {
      clearSelection();
    } else {
      selectAllPages(filteredPages.map((page) => page.id));
    }
  };

  const pagesInLanguage = isMultilang
    ? pages.filter((page) => (page.language || defaultLanguage) === activeLanguage)
    : pages;

  // Filter pages based on search term
  const filteredPages = sortItemsByCopyName(
    pagesInLanguage.filter(
      (page) =>
        page.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
        page.slug.toLowerCase().includes(searchTerm.toLowerCase()),
    ),
  );

  const languageTabs = (
    <LanguageTabs
      value={activeLanguage}
      label={t("pages.languages.tabsLabel")}
      onChange={(code) => {
        setActiveLanguage(code);
        clearSelection();
      }}
    />
  );

  if (loading) {
    return (
      <PageLayout title={t("pages.title")}>
        <LoadingSpinner message={t("pages.loading")} />
      </PageLayout>
    );
  }

  const hasPages = pages.length > 0;

  return (
    <PageLayout
      title={hasPages ? t("pages.title") : undefined}
      buttonProps={
        hasPages
          ? {
              onClick: handleNewPage,
              children: t("pages.newPage"),
              icon: <CirclePlus size={18} />,
            }
          : undefined
      }
    >
      {languageTabs}
      {hasPages && loadFailed && (
        <div className="mb-4 flex items-center justify-between gap-4 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{t("pages.loadFailedStale")}</span>
          <Button variant="secondary" size="sm" onClick={loadPages}>
            {t("pages.retry")}
          </Button>
        </div>
      )}
      {hasPages && (
        <>
          {/* Toolbar */}
          <div className="flex flex-wrap justify-between mb-4 items-center">
            <div className="flex items-center mb-2 sm:mb-0">
              <div className="flex items-center space-x-2">
                <span className="text-sm text-slate-600">{t("pages.count", { count: pagesInLanguage.length })}</span>
                {selectedPages.length > 0 && (
                  <>
                    <span className="text-sm text-slate-600">
                      • {t("pages.selected", { count: selectedPages.length })}
                    </span>
                    <Button
                      onClick={handleBulkDelete}
                      variant="danger"
                      size="sm"
                      icon={<Trash2 size={18} />}
                      title={t("pages.deleteSelected")}
                    >
                      {t("pages.delete")}
                    </Button>
                  </>
                )}
              </div>
            </div>

            <div className="relative">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-slate-400" size={16} />
              <input
                type="text"
                placeholder={t("pages.searchPlaceholder")}
                className="form-input pl-10"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
          </div>

          <Table
            className="[&_th:first-child]:w-12 [&_th:first-child]:!pl-4 [&_th:first-child]:!pr-1 [&_td:first-child]:w-12 [&_td:first-child]:!pl-4 [&_td:first-child]:!pr-1 [&_th:nth-child(2)]:!pl-[11px] [&_td:nth-child(2)]:!pl-[11px]"
            headers={[
              <IconButton
                onClick={handleSelectAll}
                variant="neutral"
                size="sm"
                key="select-all"
                className="border border-transparent bg-white/80 hover:border-slate-200 hover:bg-white"
              >
                {isAllSelected(filteredPages) && filteredPages.length > 0 ? (
                  <div className="w-4 h-4 bg-pink-500 text-white flex items-center justify-center rounded-sm">
                    <Check size={12} />
                  </div>
                ) : (
                  <div className="w-4 h-4 border border-slate-400 rounded-sm"></div>
                )}
              </IconButton>,
              t("pages.headers.title"),
              t("pages.headers.updated"),
              ...(isMultilang ? [t("pages.languages.header")] : []),
              t("pages.headers.actions"),
            ]}
            data={filteredPages}
            emptyMessage={
              searchTerm ? (
                <div className="text-center py-4">
                  <FileText className="mx-auto mb-2 text-slate-400" size={32} />
                  <div className="font-medium">{t("pages.noPagesFound")}</div>
                  <div className="text-sm text-slate-500">{t("pages.noPagesMatch", { term: searchTerm })}</div>
                </div>
              ) : (
                t("pages.noPagesAvailable")
              )
            }
            renderRow={(page) => {
              const isSelected = selectedPages.includes(page.id);
              const menuButtonClass = "w-full px-3 py-2 text-left text-sm flex items-center gap-2 transition-colors";

              return (
                <>
                  <td className={`py-3 px-4 ${isSelected ? "bg-pink-50" : ""}`}>
                    <IconButton
                      onClick={() => togglePageSelection(page.id)}
                      variant="neutral"
                      size="sm"
                      className="border border-transparent bg-white/80 hover:border-slate-200 hover:bg-white"
                    >
                      {isSelected ? (
                        <div className="w-4 h-4 bg-pink-500 text-white flex items-center justify-center rounded-sm">
                          <Check size={12} />
                        </div>
                      ) : (
                        <div className="w-4 h-4 border border-slate-400 rounded-sm"></div>
                      )}
                    </IconButton>
                  </td>
                  <td className={`py-3 px-4 ${isSelected ? "bg-pink-50" : ""}`}>
                    <Link
                      to={pageEditorPath(page)}
                      className="block w-full min-w-0 rounded-sm font-medium text-slate-900 transition-colors hover:text-pink-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink-500 focus-visible:ring-offset-2"
                    >
                      <span className="block truncate">{page.name}</span>
                    </Link>
                  </td>
                  <td className={`py-3 px-4 whitespace-nowrap ${isSelected ? "bg-pink-50" : ""}`}>
                    <div className="text-slate-600 text-sm">{formatDate(page.updated)}</div>
                  </td>
                  {isMultilang && (
                    <td className={`py-3 px-4 whitespace-nowrap ${isSelected ? "bg-pink-50" : ""}`}>
                      <TranslationChips
                        entry={page}
                        siblings={siblingsOf(page)}
                        hrefOf={pageEditorPath}
                        onCreate={createIn}
                        pendingKey={pendingKey}
                      />
                    </td>
                  )}
                  <td className={`py-3 px-4 text-right ${isSelected ? "bg-pink-50" : ""}`}>
                    <div className="relative inline-flex items-center justify-end" ref={openMenuId === page.id ? menuRef : null}>
                      <IconButton
                        onClick={() => setOpenMenuId(openMenuId === page.id ? null : page.id)}
                        variant="neutral"
                        size="sm"
                        className={`border transition-all ${
                          openMenuId === page.id
                            ? "border-pink-200 bg-pink-50 text-pink-600"
                            : "border-transparent bg-white/80 hover:border-slate-200 hover:bg-white hover:text-slate-900"
                        }`}
                        aria-label={t("pages.actions.menu", "Page actions")}
                        aria-haspopup="menu"
                        aria-expanded={openMenuId === page.id}
                      >
                        <MoreVertical size={18} />
                      </IconButton>

                      {openMenuId === page.id && (
                        <div className="absolute right-0 top-full z-10 mt-1 w-56 rounded-md border border-slate-200 bg-white py-1 shadow-lg">
                          <Link
                            to={pageEditorPath(page)}
                            onClick={() => setOpenMenuId(null)}
                            className={`${menuButtonClass} text-slate-700 hover:bg-slate-50`}
                          >
                            <Palette size={14} />
                            {t("pages.actions.design")}
                          </Link>
                          <Link
                            to={editorPath(pageSettingsHref(page, isMultilang))}
                            onClick={() => setOpenMenuId(null)}
                            className={`${menuButtonClass} text-slate-700 hover:bg-slate-50`}
                          >
                            <Pencil size={14} />
                            {t("pages.actions.edit")}
                          </Link>
                          <button
                            type="button"
                            onClick={() => {
                              setOpenMenuId(null);
                              handleDuplicatePage(page.id, page.language);
                            }}
                            className={`${menuButtonClass} text-slate-700 hover:bg-slate-50`}
                          >
                            <Copy size={14} />
                            {t("pages.actions.duplicate")}
                          </button>
                          <div className="my-1 border-t border-slate-200" />
                          <button
                            type="button"
                            onClick={() => {
                              setOpenMenuId(null);
                              handleDeletePage(page.id, page.name, page.language);
                            }}
                            className={`${menuButtonClass} text-red-600 hover:bg-red-50`}
                          >
                            <Trash2 size={14} />
                            {t("pages.actions.delete")}
                          </button>
                        </div>
                      )}
                    </div>
                  </td>
                </>
              );
            }}
          />
        </>
      )}

      {!hasPages && loadFailed && (
        <div className="p-8 text-center">
          <p className="text-slate-600 mb-4">{t("pages.loadFailed")}</p>
          <Button variant="secondary" onClick={loadPages}>
            {t("pages.retry")}
          </Button>
        </div>
      )}

      {!hasPages && !loadFailed && (
        <div className="p-8 text-center">
          <FileText className="mx-auto mb-4 text-slate-400" size={48} />
          <h2 className="text-xl font-semibold mb-2">{t("pages.noPagesYet")}</h2>
          <p className="text-slate-600 mb-4">{t("pages.createFirstPage")}</p>
          <Button variant="primary" icon={<CirclePlus size={18} />} onClick={handleNewPage}>
            {t("pages.newPage")}
          </Button>
        </div>
      )}

      {confirmationModal}
    </PageLayout>
  );
}
