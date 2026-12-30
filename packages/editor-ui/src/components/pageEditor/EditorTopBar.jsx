import { useState, useEffect, useRef, useCallback } from "react";
import { Save, ChevronDown, Monitor, Smartphone, Eye, ArrowLeft, Undo2, Redo2, CirclePlus } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { getAllPages, createPageLanguageVersion } from "../../queries/pageManager";
import { createLoadOrder } from "../../lib/loadOrder";
import useOnThemeUpdate from "../../hooks/useOnThemeUpdate";
import useAutoSave from "../../stores/saveStore";
import useToastStore from "../../stores/toastStore";
import usePageStore from "../../stores/pageStore";
import { useDefaultLanguage, useIsMultilang } from "../../stores/projectStore";
import useTranslationVersions from "../../hooks/useTranslationVersions";
import LanguageMenu from "../content/LanguageMenu";
import { pageEditorHref, pageAddHref, pagesListHref } from "../../lib/contentRoutes";
import { useEditorPath } from "../../lib/routeBase.jsx";
import { openPagePreview } from "../../lib/openSitePreview.js";
import { SlotOutlet } from "../../extension/PluginProvider.jsx";
import { isEditorLocked } from "../../lib/editorLock";
import { saveFailureMessageKey } from "../../utils/saveFailureMessage.js";

export default function EditorTopBar({
  pageName,
  pageId,
  pageLanguage,
  onPreviewModeChange, // Callback to notify parent of preview mode changes
  children,
}) {
  const { t } = useTranslation();
  const { hasUnsavedChanges, hasUnsavedPageChanges, isSaving, save, stopAutoSave } = useAutoSave();

  // A manual save that the server refused. The refused part wrote nothing and the
  // editor still holds its edits (the page may already be saved when the site
  // settings are the part refused), so the one thing that must not happen is
  // failing silently — the refusal the user can act on is an image that has left
  // the library.
  const saveAndReport = useCallback(() => {
    save(false)
      .then((result) => {
        // Saving was switched off (the language being edited was removed). The
        // banner normally says so, but a click that does nothing must not rely on it.
        if (result?.status === "suspended") {
          useToastStore.getState().showToast(t("pageEditor.toolbar.saveSuspended"), "error");
        }
      })
      .catch((err) => {
        useToastStore.getState().showToast(t(saveFailureMessageKey(err)), "error");
        console.error("Failed to save:", err);
      });
  }, [save, t]);
  const [allPages, setAllPages] = useState([]);
  // Whether `allPages` is the real list yet: the language menu must not offer to
  // create a version that may already exist.
  const [allPagesState, setAllPagesState] = useState("loading");
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [isLanguageMenuOpen, setIsLanguageMenuOpen] = useState(false);
  const [previewMode, setPreviewMode] = useState(() => {
    return localStorage.getItem("editorPreviewMode") || "desktop";
  });
  const dropdownRef = useRef(null);
  const languageMenuRef = useRef(null);
  const navigate = useNavigate();
  const editorPath = useEditorPath();

  const isMultilang = useIsMultilang();
  const defaultLanguage = useDefaultLanguage();
  const currentPage = usePageStore((state) => state.page);
  const currentLanguage = pageLanguage || defaultLanguage;

  // Force re-render when undo/redo happens
  const [, forceUpdate] = useState(0);

  // Subscribe to temporal store changes
  useEffect(() => {
    const unsubscribe = usePageStore.temporal.subscribe(() => {
      forceUpdate((c) => c + 1);
    });
    return unsubscribe;
  }, []);

  // Get undo/redo state
  const { pastStates, futureStates } = usePageStore.temporal.getState();
  const canUndo = pastStates.length > 0 && pastStates[pastStates.length - 1]?.page;
  const canRedo = futureStates.length > 0;

  // Safe undo - only undo if the previous state has a valid page
  const safeUndo = useCallback(() => {
    const { pastStates, undo } = usePageStore.temporal.getState();
    if (pastStates.length > 0 && pastStates[pastStates.length - 1]?.page) {
      undo();
      // Push the restored theme snapshot back to themeStore (canonical owner)
      usePageStore.getState().syncThemeStoreFromSnapshot();
      useAutoSave.getState().reconcileModifiedWidgets();
    }
  }, []);

  const safeRedo = useCallback(() => {
    const { redo } = usePageStore.temporal.getState();
    redo();
    // Push the restored theme snapshot back to themeStore (canonical owner)
    usePageStore.getState().syncThemeStoreFromSnapshot();
    useAutoSave.getState().reconcileModifiedWidgets();
  }, []);

  const [pageLoads] = useState(createLoadOrder);
  useEffect(() => {
    const loadPages = async () => {
      const isNewest = pageLoads.start();
      try {
        const pages = await getAllPages();
        if (!isNewest()) return;
        setAllPages(pages);
        setAllPagesState("ready");
      } catch (error) {
        if (isNewest.superseded()) return;
        console.error("Failed to load pages:", error);
        setAllPagesState("unknown");
      }
    };
    loadPages();
  }, [pageLoads]);

  // A theme update can add pages. The list stays as it is if this read fails.
  useOnThemeUpdate(async () => {
    const isNewest = pageLoads.start();
    try {
      const pages = await getAllPages();
      if (!isNewest()) return;
      setAllPages(pages);
      setAllPagesState("ready");
    } catch (error) {
      console.error("Failed to load pages after a theme update:", error);
      return false;
    }
  });

  // Cleanup auto-save timer when component unmounts
  useEffect(() => {
    return () => stopAutoSave();
  }, [stopAutoSave]);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (isEditorLocked()) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        // Prevent multiple simultaneous saves if one is already in progress
        if (hasUnsavedChanges() && !isSaving) {
          saveAndReport();
        }
      }

      // Don't hijack undo/redo while the user is editing a text field — let the
      // browser's native input undo handle it (page-level history would otherwise
      // run instead and leave the field value stale). Ctrl/Cmd+S above still works.
      const el = e.target;
      const isEditableTarget =
        !!el &&
        (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
      if (isEditableTarget) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        if (e.shiftKey) {
          e.preventDefault();
          safeRedo();
        } else {
          e.preventDefault();
          safeUndo();
        }
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        safeRedo();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [safeUndo, safeRedo, saveAndReport, hasUnsavedChanges, isSaving]);

  // Handle click outside to close dropdown
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setIsDropdownOpen(false);
      }
      if (languageMenuRef.current && !languageMenuRef.current.contains(event.target)) {
        setIsLanguageMenuOpen(false);
      }
    };

    if (isDropdownOpen || isLanguageMenuOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }

    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [isDropdownOpen, isLanguageMenuOpen]);

  // A slug is unique per language, so switching pages stays inside the one being
  // edited — the other languages are reached from the language menu.
  const pages = pageLanguage ? allPages.filter((page) => page.language === pageLanguage) : allPages;

  const openPage = (page) => {
    navigate(editorPath(pageEditorHref(page, isMultilang)));
    setIsDropdownOpen(false);
    setIsLanguageMenuOpen(false);
  };

  const { siblingsOf, createIn, pendingKey } = useTranslationVersions({
    entries: allPages,
    defaultLanguage,
    createVersion: (page, targetLanguage) =>
      createPageLanguageVersion(page.id, { targetLanguage, sourceLanguage: page.language }),
    onCreated: openPage,
  });

  const handlePreviewModeChange = (mode) => {
    setPreviewMode(mode);
    localStorage.setItem("editorPreviewMode", mode);
    onPreviewModeChange?.(mode);
  };

  const handleOpenPreview = useCallback(() => {
    if (!pageId) return;
    // Resolve the page's standalone preview route and dispatch it (Electron preview
    // window in the desktop app, shared browser tab on the web; an embedding host can
    // override the route via setStandalonePreviewPath). That page hosts PreviewPanel
    // in an iframe and handles in-preview link navigation (NAVIGATE_PREVIEW).
    openPagePreview(pageId, isMultilang ? currentLanguage : undefined);
  }, [pageId, isMultilang, currentLanguage]);

  const handleNewPage = () => {
    navigate(editorPath(pageAddHref(isMultilang ? currentLanguage : undefined)));
    setIsDropdownOpen(false);
  };

  const languageMenu = (
    <LanguageMenu
      entry={currentPage}
      language={currentLanguage}
      siblings={siblingsOf(currentPage)}
      onOpen={openPage}
      onCreate={createIn}
      pendingKey={pendingKey}
      siblingsState={allPagesState}
      label={t("pageEditor.languages.menuLabel")}
    />
  );

  return (
    <div className="bg-white text-slate-900 border-b border-slate-200 p-2 flex justify-between items-center">
      <div className="flex items-center gap-3">
        <button
          onClick={() => navigate(editorPath(pagesListHref(isMultilang ? currentLanguage : undefined)))}
          className="flex items-center gap-2 px-3 h-9 rounded-sm text-sm bg-slate-200 hover:bg-slate-300 text-slate-800"
          title={t("pageEditor.toolbar.backToPages")}
        >
          <ArrowLeft size={18} />
          {t("pageEditor.toolbar.backToPages")}
        </button>
      </div>

      <div className="flex items-center gap-3">
        <span className="text-sm font-medium text-slate-500">{t("navigation.pages")}:</span>
        <div className="relative" ref={dropdownRef}>
          <button
            onClick={() => setIsDropdownOpen(!isDropdownOpen)}
            className="font-medium px-4 py-2 rounded-md border border-slate-200 hover:bg-slate-100 flex items-center gap-2"
          >
            {pageName} {hasUnsavedPageChanges() && <div className="w-2 h-2 bg-pink-500 rounded-full"></div>}
            <ChevronDown size={16} className={`transform transition-transform ${isDropdownOpen ? "rotate-180" : ""}`} />
          </button>
          {isDropdownOpen && (
            <div className="absolute top-full left-0 mt-1 w-64 max-h-96 overflow-y-auto bg-white border border-slate-200 rounded-md shadow-lg z-50">
              {pages.map((page) => (
                <button
                  key={page.id}
                  onClick={() => openPage(page)}
                  className={`w-full px-4 py-2 text-left flex items-center justify-between ${
                    page.id === pageId
                      ? "bg-pink-600 text-white hover:bg-pink-700"
                      : "text-slate-800 hover:bg-slate-100"
                  }`}
                >
                  <span>{page.name}</span>
                  {page.id === pageId && hasUnsavedPageChanges() && (
                    <div className="w-2 h-2 bg-pink-500 rounded-full border border-white"></div>
                  )}
                </button>
              ))}
              <button
                onClick={handleNewPage}
                className="w-full px-4 py-2 text-left flex items-center gap-2 border-t border-slate-100 text-slate-800 hover:bg-slate-100"
              >
                <CirclePlus size={16} /> {t("pages.newPage")}
              </button>
            </div>
          )}
        </div>
        {languageMenu}
      </div>

      <div className="flex items-center gap-3">
        {children}

        {/* Desktop/Mobile switcher */}
        <div className="flex gap-1 p-1 h-9 bg-slate-200 rounded-md items-center">
          <button
            onClick={() => handlePreviewModeChange("desktop")}
            title={t("pageEditor.toolbar.desktopView")}
            className={`p-1.5 rounded ${
              previewMode === "desktop" ? "bg-white text-pink-600 shadow-sm" : "text-slate-500 hover:text-slate-800"
            }`}
          >
            <Monitor size={18} />
          </button>
          <button
            onClick={() => handlePreviewModeChange("mobile")}
            title={t("pageEditor.toolbar.mobileView")}
            className={`p-1.5 rounded ${
              previewMode === "mobile" ? "bg-white text-pink-600 shadow-sm" : "text-slate-500 hover:text-slate-800"
            }`}
          >
            <Smartphone size={18} />
          </button>
        </div>

        <button
          onClick={handleOpenPreview}
          className="flex items-center gap-2 px-3 h-9 rounded-sm text-sm bg-slate-200 hover:bg-slate-300 text-slate-800"
        >
          <Eye size={18} />
          {t("pageEditor.toolbar.preview")}
        </button>

        {/* Vertical divider */}
        <div className="h-6 w-px bg-slate-300"></div>

        {/* Undo/Redo buttons */}
        <div className="flex gap-1 p-1 h-9 bg-slate-200 rounded-md items-center">
          <button
            onClick={safeUndo}
            disabled={!canUndo}
            title={`${t("pageEditor.toolbar.undo")} (Ctrl+Z)`}
            className={`p-1.5 rounded ${
              canUndo ? "text-slate-600 hover:bg-white hover:text-slate-800" : "text-slate-400 cursor-not-allowed"
            }`}
          >
            <Undo2 size={18} />
          </button>
          <button
            onClick={safeRedo}
            disabled={!canRedo}
            title={`${t("pageEditor.toolbar.redo")} (Ctrl+Shift+Z)`}
            className={`p-1.5 rounded ${
              canRedo ? "text-slate-600 hover:bg-white hover:text-slate-800" : "text-slate-400 cursor-not-allowed"
            }`}
          >
            <Redo2 size={18} />
          </button>
        </div>

        <button
          onClick={() => saveAndReport()}
          disabled={!hasUnsavedChanges() || isSaving}
          title={`${t("pageEditor.toolbar.save")} (Ctrl+S)`}
          className={`flex items-center justify-center gap-2 px-3 h-9 min-w-24 rounded-sm text-sm ${
            hasUnsavedChanges() && !isSaving
              ? "bg-pink-600 hover:bg-pink-700 text-white"
              : "bg-slate-200 text-slate-500 cursor-not-allowed"
          }`}
        >
          <Save size={18} />
          {isSaving ? t("pageEditor.toolbar.saving") : t("pageEditor.toolbar.save")}
        </button>

        {/* Shell-provided actions (e.g. hosted's Publish button). Sits at the
            far right as the primary action. Empty in the OSS app — the desktop
            shell provides no node for this slot. */}
        <SlotOutlet name="pageEditorActions" />
      </div>
    </div>
  );
}
