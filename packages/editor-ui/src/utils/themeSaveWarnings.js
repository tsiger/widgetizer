/**
 * A theme-settings save warning as text, in the editor's own words: each
 * carries a `code`. Site settings and the page editor both show them. A
 * corrected value names its setting the way the field is labelled (the theme's
 * label, translated); while the theme's words are not loaded yet the setting
 * goes unnamed rather than showing its key. A correction that names no
 * setting keeps the server's sentence when it sent one.
 */
export function describeThemeSaveWarning(warning, t, tTheme) {
  switch (warning.code) {
    case "MEDIA_USAGE_STALE":
      return t("themeSettings.toasts.mediaUsageStale");
    case "SETTING_REMOVED":
    case "SETTING_AMBIGUOUS":
      return t("themeSettings.toasts.settingRemoved");
    case "VALUE_CORRECTED": {
      const label = warning.label || warning.id;
      if (!label) return warning.message || t("themeSettings.toasts.valueCorrectedUnnamed");
      const name = tTheme(label);
      if (label.startsWith("tTheme:") && name === label.slice("tTheme:".length)) {
        return t("themeSettings.toasts.valueCorrectedUnnamed");
      }
      return t("themeSettings.toasts.valueCorrected", { label: name });
    }
    default:
      return warning.message || t("themeSettings.toasts.valueCorrectedUnnamed");
  }
}
