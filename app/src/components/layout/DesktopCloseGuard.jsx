import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useConfirm } from "@widgetizer/editor-ui/components/ui/ConfirmProvider.jsx";

/**
 * Desktop app: when the window is closed, or the app quit, with unsaved edits,
 * the main process asks here (electron/closeGuard.js). The answer comes from the
 * app's own dialog; saying it is asking first tells the main process the page
 * is alive, so it waits for the user instead of closing.
 */
export default function DesktopCloseGuard() {
  const confirm = useConfirm();
  const { t } = useTranslation();

  useEffect(() => {
    const bridge = window.electronCloseGuard;
    if (!bridge) return;
    return bridge.onCloseRequested(async () => {
      bridge.asking();
      const discard = await confirm({
        title: t("common.closeConfirm.title"),
        message: t("common.closeConfirm.message"),
        confirmText: t("common.closeConfirm.confirm"),
        cancelText: t("common.closeConfirm.cancel"),
        variant: "warning",
      });
      bridge.answer(discard);
    });
  }, [confirm, t]);

  return null;
}
