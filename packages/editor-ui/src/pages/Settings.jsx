import { useEffect } from "react";
import { useTranslation } from "react-i18next";

import PageLayout from "../components/layout/PageLayout";
import LoadingSpinner from "../components/ui/LoadingSpinner";
import Button from "../components/ui/Button";
import { SettingsPanel } from "../components/settings";

import useToastStore from "../stores/toastStore";
import useThemeStore from "../stores/themeStore";
import useProjectStore from "../stores/projectStore";
import useGuardedFormPage from "../hooks/useGuardedFormPage";
import { useThemeLocale } from "../hooks/useThemeLocale";
import { describeThemeSaveWarning } from "../utils/themeSaveWarnings";

// Refusals that trying again can't fix.
const SAVE_REFUSALS = {
  MEDIA_REFERENCE_MISSING: "themeSettings.toasts.mediaMissing",
  THEME_SETTINGS_TOO_LARGE: "themeSettings.toasts.tooLarge",
};

export default function Settings() {
  const { t } = useTranslation();
  const { tTheme } = useThemeLocale();

  const settings = useThemeStore((s) => s.settings);
  const loading = useThemeStore((s) => s.loading);
  const loadError = useThemeStore((s) => s.error);
  const saving = useThemeStore((s) => s.saving);
  const hasChanges = useThemeStore((s) => s.hasUnsavedThemeChanges());
  const { loadSettings, updateThemeSetting, resetThemeSettings, saveSettings, clearConflict, discardDraft } =
    useThemeStore.getState();

  // The draft lives in themeStore and outlives this page; left in place, the page
  // editor's next save would send the edits the user just discarded.
  const { getDirtyTitle } = useGuardedFormPage(hasChanges, { onDiscard: discardDraft });
  const showToast = useToastStore((state) => state.showToast);
  const activeProject = useProjectStore((state) => state.activeProject);

  // The project-scoped boundary in RequireActiveProject remounts this
  // component on project switch. The loadedProjectId check preserves
  // in-flight drafts when navigating Settings -> Editor -> Settings
  // within the same project. A failed load leaves this project's id with no
  // settings, so coming back tries again — once per visit: the store is read
  // here, not subscribed to, or a load that keeps failing would retry in a loop.
  useEffect(() => {
    const { loadedProjectId, settings: loaded, loading: inFlight } = useThemeStore.getState();
    if (loadedProjectId !== activeProject?.id || (!loaded && !inFlight)) {
      loadSettings(activeProject?.id);
    }
  }, [activeProject?.id, loadSettings]);

  /**
   * Converts nested settings structure to a flat object of values.
   * Needed for the SettingsPanel component which expects a flat values object.
   */
  const extractSettingsValues = (data) => {
    if (!data?.settings?.global) return {};

    const values = {};
    const { global } = data.settings;

    Object.keys(global).forEach((groupKey) => {
      global[groupKey].forEach((setting) => {
        values[setting.id] = setting.value !== undefined ? setting.value : setting.default;
      });
    });

    return values;
  };

  const handleSettingChange = (id, value) => {
    if (!settings) return;

    // Find which group this setting belongs to
    const { global } = settings.settings;
    for (const groupKey of Object.keys(global)) {
      const settingIndex = global[groupKey].findIndex((s) => s.id === id);
      if (settingIndex !== -1) {
        updateThemeSetting(groupKey, id, value);
        return;
      }
    }
  };

  const handleSave = async () => {
    const projectAtSaveStart = useProjectStore.getState().activeProject;
    if (!projectAtSaveStart?.id) return;

    try {
      const result = await saveSettings(projectAtSaveStart.id);

      // Drop the response if the active project changed during the save
      if (useProjectStore.getState().activeProject?.id !== projectAtSaveStart.id) return;

      if (!result || result.skipped || result.stale) return;
      if (result.conflict) {
        // The edits are kept on top of the current settings, still unsaved —
        // except any for a setting the theme no longer has, which the warnings name.
        const extra = (result.warnings ?? []).map((warning) => describeThemeSaveWarning(warning, t, tTheme));
        showToast([t("themeSettings.toasts.conflict"), ...extra].join(" "), "warning");
        clearConflict();
      } else if (result.warnings?.length) {
        showToast(result.warnings.map((warning) => describeThemeSaveWarning(warning, t, tTheme)).join(" "), "warning");
      } else {
        showToast(t("themeSettings.toasts.saveSuccess"), "success");
      }
    } catch (error) {
      if (useProjectStore.getState().activeProject?.id !== projectAtSaveStart.id) return;
      console.error("Failed to save theme settings:", error);
      showToast(t(SAVE_REFUSALS[error?.code] ?? "themeSettings.toasts.saveError"), "error");
    }
  };

  const handleCancel = () => {
    resetThemeSettings();
  };

  if (loading) {
    return (
      <PageLayout title={t("themeSettings.title")}>
        <LoadingSpinner message={t("themeSettings.loading")} />
      </PageLayout>
    );
  }

  return (
    <PageLayout
      title={getDirtyTitle(t("themeSettings.title"))}
      additionalButtons={
        <Button onClick={handleCancel} variant="secondary" disabled={!hasChanges}>
          {t("common.reset")}
        </Button>
      }
      buttonProps={{
        onClick: handleSave,
        disabled: loading || saving || !settings || !hasChanges,
        variant: hasChanges ? "dark" : "primary",
        children: (
          <>
            {t("common.save")}
            {hasChanges && <span className="w-2 h-2 bg-pink-500 rounded-full -mt-2" />}
          </>
        ),
      }}
    >
      <>
        {/* Settings panel container */}
        <div className="bg-white border border-t-0 border-slate-200">
          {settings ? (
            <SettingsPanel
              schema={settings.settings.global}
              values={extractSettingsValues(settings)}
              onChange={handleSettingChange}
            />
          ) : loadError ? (
            <div className="p-6 text-center text-slate-500">
              <p className="mb-4">{t("themeSettings.toasts.loadError")}</p>
              <Button onClick={() => loadSettings(activeProject?.id)} variant="secondary">
                {t("themeSettings.retry")}
              </Button>
            </div>
          ) : (
            <div className="p-6 text-center text-slate-500">{t("themeSettings.noSettings")}</div>
          )}
        </div>

        <div className="flex justify-end gap-2 mt-6">
          <Button onClick={handleCancel} variant="secondary" disabled={!hasChanges}>
            {t("common.reset")}
          </Button>
          <Button
            onClick={handleSave}
            disabled={loading || saving || !settings || !hasChanges}
            variant={hasChanges ? "dark" : "primary"}
          >
            {t("common.save")}
            {hasChanges && <span className="w-2 h-2 bg-pink-500 rounded-full -mt-2" />}
          </Button>
        </div>
      </>
    </PageLayout>
  );
}
