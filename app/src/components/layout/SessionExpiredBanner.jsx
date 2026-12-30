import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { LogIn } from "lucide-react";
import { getLoginSession, subscribeLoginSession, LOGIN_URL } from "../../lib/loginSession";

// Shown when the server refuses a request because the sign-in has ended. The
// link opens in a new tab on purpose: leaving this page would drop unsaved work.
export default function SessionExpiredBanner() {
  const { t } = useTranslation();
  const { expired } = useSyncExternalStore(subscribeLoginSession, getLoginSession);

  if (!expired) return null;

  return (
    <div
      role="alert"
      className="bg-amber-500 text-slate-900 px-4 min-h-10 py-2 flex items-center justify-center gap-3 text-sm flex-wrap"
    >
      <span>{t("auth.sessionExpired")}</span>
      <a
        href={LOGIN_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 rounded px-3 py-1 text-xs font-medium text-white transition-colors"
      >
        <LogIn size={14} />
        {t("auth.signInAgain")}
      </a>
    </div>
  );
}
