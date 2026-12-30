// The optional server login (AUTH_PASSWORD), as the OSS shell sees it: whether
// it is on, and whether the server has just refused a request for want of a
// session. Without login the server never answers 401, so nothing here shows.
import { setRequestHooks } from "@widgetizer/editor-ui";
import { apiFetch } from "@widgetizer/editor-ui/lib/apiFetch";
import { API_URL } from "@widgetizer/editor-ui/lib/config";

let state = { enabled: false, expired: false };
const listeners = new Set();

function update(patch) {
  const next = { ...state, ...patch };
  if (next.enabled === state.enabled && next.expired === state.expired) return;
  state = next;
  listeners.forEach((listener) => listener());
}

export function subscribeLoginSession(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getLoginSession() {
  return state;
}

export const LOGIN_URL = API_URL("/login");
export const LOGOUT_URL = API_URL("/logout");

const SESSION_PATH = "/api/auth/session";

function checkSession() {
  return apiFetch(SESSION_PATH)
    .then((response) => (response.ok ? response.json() : null))
    .catch(() => null);
}

/**
 * Watch every API reply and ask the server once whether login is on. A 401
 * marks the session as ended. Only the session check itself clears the mark:
 * another reply may come from a request sent before the session ended. The
 * check runs again when the tab comes back, which is where the user returns
 * from signing in, and its answer also says whether login is on: a first check
 * that met an ended session could not.
 */
export function initLoginSession() {
  const removeHooks = setRequestHooks({
    observeResponse: ({ status, path }) => {
      if (status === 401) update({ expired: true });
      else if (path === SESSION_PATH && status === 200) update({ expired: false });
    },
  });

  checkSession().then((data) => update({ enabled: data?.enabled === true }));

  const recheck = () => {
    if (!state.expired || document.visibilityState !== "visible") return;
    checkSession().then((data) => {
      if (data) update({ enabled: data.enabled === true });
    });
  };
  window.addEventListener("focus", recheck);
  document.addEventListener("visibilitychange", recheck);

  return () => {
    removeHooks();
    window.removeEventListener("focus", recheck);
    document.removeEventListener("visibilitychange", recheck);
  };
}
