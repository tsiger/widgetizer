import { useState, useEffect, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";

import WidgetList from "../components/pageEditor/WidgetList";
import PreviewPanel from "../components/pageEditor/PreviewPanel";
import SettingsPanel from "../components/pageEditor/SettingsPanel";
import EditorTopBar from "../components/pageEditor/EditorTopBar";
import ThemeSelector from "../components/pageEditor/ThemeSelector";
import LoadingSpinner from "../components/ui/LoadingSpinner";
import Button from "../components/ui/Button";

import usePageStore from "../stores/pageStore";
import useThemeStore from "../stores/themeStore";
import useProjectStore, { useIsMultilang } from "../stores/projectStore";
import useWidgetStore from "../stores/widgetStore";
import useAutoSave from "../stores/saveStore";
import useToastStore from "../stores/toastStore";
import useNavigationGuard from "../hooks/useNavigationGuard";
import { EditingLanguageProvider } from "../lib/editingLanguage.jsx";
import useDeleteKeyShortcut from "../hooks/useDeleteKeyShortcut";
import { useThemeLocale } from "../hooks/useThemeLocale";
import { mediaUsageStaleMessage } from "../utils/mediaUsageDisplay";
import { describeThemeSaveWarning } from "../utils/themeSaveWarnings";
import { announceIdRepairs, dismissIdRepairs } from "../lib/idRepairNotice";
import { useEditorPath } from "../lib/routeBase.jsx";
import { pagesListHref } from "../lib/contentRoutes";

export default function PageEditor() {
  const { t } = useTranslation();
  const { tTheme } = useThemeLocale();
  const [searchParams] = useSearchParams();
  const [previewMode, setPreviewMode] = useState(() => {
    return localStorage.getItem("editorPreviewMode") || "desktop";
  });
  const previewIframeRef = useRef(null);
  const activeProject = useProjectStore((state) => state.activeProject);

  const { page, loading, error, sharedAreas, declaredAreas } = usePageStore();
  const themeSettings = useThemeStore((s) => s.settings);
  const {
    schemas: widgetSchemas,
    selectedWidgetId,
    selectedBlockId,
    selectedGlobalWidgetId,
    setSelectedWidgetId,
    setSelectedBlockId,
    setSelectedGlobalWidgetId,
    selectedThemeGroup,
  } = useWidgetStore();
  const widgetsLoadError = useWidgetStore((state) => !state.loading && state.error);
  const navigate = useNavigate();
  const editorPath = useEditorPath();
  const isMultilang = useIsMultilang();

  // Add navigation guard
  useNavigationGuard();

  // Delete / Backspace removes the selected widget or block
  useDeleteKeyShortcut();

  // Load initial data — the project-scoped boundary in RequireActiveProject
  // remounts this component on project switch, so no manual reset is needed.
  useEffect(() => {
    const pageId = searchParams.get("pageId");
    // A slug is unique per language, so which language is being edited travels
    // in the URL. Saving already targets it: the loaded page carries its own
    // language and every save sends the page back.
    // A page load is a new editing session. If the previous one ended with its
    // language removed, saving was suspended on purpose and has to be re-enabled
    // here — a suspension that outlived its session would silently stop saving a
    // page that is perfectly fine.
    useAutoSave.getState().resumeSaving();
    // A selection is an id on the page it was made on; on another page the same id
    // can name a different widget.
    useWidgetStore.getState().resetSelection();
    // The id-repair notice names the previous page's ids.
    dismissIdRepairs();
    usePageStore.getState().loadPage(pageId, searchParams.get("language") || undefined);
    if (activeProject?.id) {
      useWidgetStore.getState().loadSchemas(searchParams.get("language") || "");
    }
  }, [searchParams, activeProject?.id]);

  // The load renamed stored ids that broke the rule or clashed: say which, and
  // schedule the save that writes the repair.
  const idRepairs = usePageStore((state) => state.idRepairs);
  useEffect(() => {
    if (idRepairs) announceIdRepairs(t);
  }, [idRepairs, t]);

  // A save can move a collection's listing anchor onto this page, clearing it on
  // another. The store records that as data; announcing it belongs here, where
  // the i18n provider is — and where a failure cannot turn a completed save into
  // a reported failure.
  const listingAnchorMoved = useAutoSave((state) => state.listingAnchorMoved);
  useEffect(() => {
    if (!listingAnchorMoved?.pages?.length) return;
    useToastStore
      .getState()
      .showToast(t("pageEditor.listingAnchor.moved", { pages: listingAnchorMoved.pages.join(", ") }), "info");
    useAutoSave.getState().clearListingAnchorMoved();
  }, [listingAnchorMoved, t]);

  // The page saved, but the server could not update which images it records as
  // used. Deliberately a warning and not an error: the work IS saved, and the
  // only consequence is that the media library may call a file unused until a
  // refresh — deletion checks the content itself, so nothing is at risk.
  const mediaUsageStale = useAutoSave((state) => state.mediaUsageStale);
  useEffect(() => {
    if (!mediaUsageStale) return;
    useToastStore.getState().showToast(mediaUsageStaleMessage(mediaUsageStale, t), "warning");
    useAutoSave.getState().clearMediaUsageStale();
  }, [mediaUsageStale, t]);

  // Theme settings were changed elsewhere (another tab, or Site settings) since
  // this editor loaded them. The edits were kept on top of the current settings
  // and autosave sends them; this only says so.
  const themeConflict = useAutoSave((state) => state.themeConflict);
  useEffect(() => {
    if (!themeConflict) return;
    useToastStore.getState().showToast(t("pageEditor.themeConflict"), "info");
    // A setting a theme update removed cannot take the edit that was made to it.
    if (themeConflict.editsDropped) useToastStore.getState().showToast(t("themeSettings.toasts.settingRemoved"), "warning");
    useAutoSave.getState().clearThemeConflict();
    useThemeStore.getState().clearConflict?.();
  }, [themeConflict, t]);

  // Arriving with ?section= (after an assistant job) selects that section once, so the change is shown.
  const shownSectionRef = useRef(null);
  useEffect(() => {
    const section = searchParams.get("section");
    if (!section || loading || !page?.widgets?.[section] || shownSectionRef.current === section) return;
    shownSectionRef.current = section;
    setSelectedWidgetId(section);
  }, [searchParams, loading, page, setSelectedWidgetId]);

  // The server reset site settings it refused to their defaults. The Site
  // settings page names them on its own save; a save from here names them too.
  const themeValuesCorrected = useAutoSave((state) => state.themeValuesCorrected);
  useEffect(() => {
    if (!themeValuesCorrected) return;
    const message = themeValuesCorrected.warnings.map((warning) => describeThemeSaveWarning(warning, t, tTheme)).join(" ");
    useToastStore.getState().showToast(message, "warning");
    useAutoSave.getState().clearThemeValuesCorrected();
  }, [themeValuesCorrected, t, tTheme]);

  // Handle block selection (cross-component coordination)
  const handleBlockSelect = (blockId) => {
    setSelectedBlockId(blockId);
  };

  // Handle widget selection (cross-component coordination)
  const handleWidgetSelect = (widgetId) => {
    setSelectedWidgetId(widgetId);
  };

  // Handle global widget selection (cross-component coordination)
  const handleGlobalWidgetSelect = (widgetType) => {
    setSelectedGlobalWidgetId(widgetType);
  };

  // Get the selected widget and its schema (needed by SettingsPanel). Widget ids are
  // unique across the page and its shared areas, so the id finds it in either.
  const selectedAreaId =
    selectedWidgetId && !page?.widgets?.[selectedWidgetId]
      ? Object.keys(sharedAreas || {}).find((areaId) => sharedAreas[areaId]?.widgets?.[selectedWidgetId])
      : null;
  const selectedWidget =
    selectedWidgetId &&
    (selectedAreaId ? sharedAreas[selectedAreaId].widgets[selectedWidgetId] : page?.widgets?.[selectedWidgetId]);
  const selectedWidgetSchema = selectedWidget ? widgetSchemas[selectedWidget.type] || {} : {};
  const selectedAreaDeclaration = selectedAreaId ? (declaredAreas || []).find((area) => area.id === selectedAreaId) : null;
  const selectedArea = selectedAreaId
    ? { id: selectedAreaId, label: tTheme(selectedAreaDeclaration?.label) || selectedAreaId }
    : null;

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center">
        <LoadingSpinner message={t("pageEditor.loading")} />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-full items-center justify-center">
        <p className="text-red-500">{t("pageEditor.error", { message: error })}</p>
      </div>
    );
  }

  // Without the schemas there are no settings and nothing to insert, and the
  // editor would look as if the page had no widgets.
  if (widgetsLoadError) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4" role="alert">
        <p className="text-red-500">{t("pageEditor.widgetsLoadError")}</p>
        <div className="flex gap-2">
          <Button
            variant="secondary"
            onClick={() =>
              navigate(editorPath(pagesListHref(isMultilang ? searchParams.get("language") || undefined : undefined)))
            }
          >
            {t("pageEditor.toolbar.backToPages")}
          </Button>
          <Button variant="primary" onClick={() => useWidgetStore.getState().loadSchemas(searchParams.get("language") || "")}>
            {t("pageEditor.widgetsLoadRetry")}
          </Button>
        </div>
      </div>
    );
  }

  if (!page) {
    return (
      <div className="flex h-full items-center justify-center">
        <p>{t("pageEditor.noPageSelected")}</p>
      </div>
    );
  }

  return (
    <EditingLanguageProvider language={page.language}>
    <div className="flex flex-col h-full overflow-hidden bg-slate-900">
      <EditorTopBar pageName={page.name} pageId={page.id} pageLanguage={page.language} onPreviewModeChange={setPreviewMode}>
        <ThemeSelector />
      </EditorTopBar>

      <div className="flex flex-1 overflow-hidden">
        <WidgetList
          page={page}
          widgets={page?.widgets || {}}
          widgetSchemas={widgetSchemas}
          selectedWidgetId={selectedWidgetId}
          selectedBlockId={selectedBlockId}
          selectedGlobalWidgetId={selectedGlobalWidgetId}
          onWidgetSelect={handleWidgetSelect}
          onBlockSelect={handleBlockSelect}
          onGlobalWidgetSelect={handleGlobalWidgetSelect}
          // Theme props removed from here as they are now handled via TopBar -> SettingsPanel
          previewIframeRef={previewIframeRef}
        />

        <PreviewPanel
          ref={previewIframeRef}
          page={page}
          selectedWidgetId={selectedWidgetId}
          selectedBlockId={selectedBlockId}
          selectedGlobalWidgetId={selectedGlobalWidgetId}
          widgets={page?.widgets}
          widgetSchemas={widgetSchemas}
          themeSettings={themeSettings}
          previewMode={previewMode}
          onWidgetSelect={handleWidgetSelect}
          onBlockSelect={handleBlockSelect}
          onGlobalWidgetSelect={handleGlobalWidgetSelect}
        />

        <SettingsPanel
          selectedWidget={selectedWidget}
          selectedWidgetSchema={selectedWidgetSchema}
          selectedWidgetId={selectedWidgetId}
          selectedBlockId={selectedBlockId}
          selectedGlobalWidgetId={selectedGlobalWidgetId}
          selectedThemeGroup={selectedThemeGroup}
          themeSettings={themeSettings}
          widgetSchemas={widgetSchemas}
          onBackToWidget={() => setSelectedBlockId(null)}
          selectedArea={selectedArea}
        />
      </div>
    </div>
    </EditingLanguageProvider>
  );
}
