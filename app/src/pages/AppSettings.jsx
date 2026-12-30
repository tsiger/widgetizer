import PageLayout from "@widgetizer/editor-ui/components/layout/PageLayout.jsx";
import LoadingSpinner from "@widgetizer/editor-ui/components/ui/LoadingSpinner.jsx";
import Button from "@widgetizer/editor-ui/components/ui/Button.jsx";
import AppSettingsPanel from "../components/settings/AppSettingsPanel.jsx";
import { AssistantAccess, useAssistantAvailable } from "@widgetizer/assistant/editor";
import useAppSettings from "@widgetizer/editor-ui/hooks/useAppSettings";
import useGuardedFormPage from "@widgetizer/editor-ui/hooks/useGuardedFormPage";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { readThemeImageSizes, themeDisplayName } from "@widgetizer/core/themeManifest";
import { getThemeSettings } from "@widgetizer/editor-ui/queries/themeManager";
import useProjectStore from "@widgetizer/editor-ui/stores/projectStore";

export default function AppSettings() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const activeProject = useProjectStore((state) => state.activeProject);
  const assistantAvailable = useAssistantAvailable();
  const projectLoading = useProjectStore((state) => state.loading);
  const [projectTheme, setProjectTheme] = useState(undefined);
  const { settings, loading, isSaving, hasChanges, schema, handleInputChange, handleSave, handleCancel } =
    useAppSettings();

  const { getDirtyTitle } = useGuardedFormPage(hasChanges);

  // The project's own copy of the theme, because that is what its uploads use.
  // Undefined while it loads, null when there is no project or no readable copy.
  useEffect(() => {
    let isCancelled = false;

    const loadTheme = async () => {
      setProjectTheme(undefined);
      let theme = null;
      if (activeProject?.id) {
        try {
          theme = await getThemeSettings(activeProject.id);
        } catch (error) {
          console.error("Failed to load the project's theme for app settings:", error);
        }
      }
      if (!isCancelled) setProjectTheme(theme);
    };

    loadTheme();

    return () => {
      isCancelled = true;
    };
  }, [activeProject?.id]);

  // Nothing until it is known whose sizes the open project uses.
  let imageSizesNote = null;
  if (projectTheme !== undefined && (activeProject || !projectLoading)) {
    imageSizesNote = readThemeImageSizes(projectTheme).sizes ? (
      <p className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        {t("appSettings.messages.imageSizesFromTheme", {
          themeName: themeDisplayName(projectTheme, activeProject?.theme),
        })}
      </p>
    ) : (
      <p className="form-description mt-1">{t("appSettings.messages.imageSizesScope")}</p>
    );
  }

  if (loading) {
    return (
      <PageLayout title={t("navigation.appSettings")}>
        <LoadingSpinner message={t("common.loading")} />
      </PageLayout>
    );
  }

  if (!settings) {
    return (
      <PageLayout title={t("navigation.appSettings")}>
        <div className="text-center py-8">
          <p className="text-red-500">{t("common.error")}</p>
        </div>
      </PageLayout>
    );
  }

  return (
    <PageLayout
      title={getDirtyTitle(t("navigation.appSettings"))}
    >
      <>
        {/* App Settings panel */}
        <div className="bg-white border border-t-0 border-slate-200">
          <AppSettingsPanel
            schema={schema}
            settings={settings}
            onChange={handleInputChange}
            tabExtras={assistantAvailable ? { assistant: <AssistantAccess /> } : {}}
            groupNotes={{ "appSettings.groups.imageSizes": imageSizesNote }}
          />
        </div>

        {/* Save/Cancel buttons */}
        <div className="mt-6 flex justify-end gap-3">
          <Button onClick={() => navigate(-1)} variant="secondary">
            {t("forms.common.cancel")}
          </Button>
          {hasChanges && (
            <Button onClick={handleCancel} disabled={isSaving} variant="secondary">
              {t("common.reset")}
            </Button>
          )}

          <Button onClick={handleSave} disabled={isSaving || !hasChanges} variant={hasChanges ? "dark" : "primary"}>
            {isSaving ? t("common.loading") : t("common.save")}
            {hasChanges && <span className="w-2 h-2 bg-pink-500 rounded-full -mt-2" />}
          </Button>
        </div>
      </>
    </PageLayout>
  );
}
