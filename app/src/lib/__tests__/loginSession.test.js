// @vitest-environment jsdom
/**
 * The editor's view of the optional server login: whether it is on (for Sign
 * out) and whether the server has refused a request for want of a session
 * (for the banner).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The hooks the shell registers, and what the server answers the session check
// with; apiFetch reports every answer to the hooks, as the real one does.
let hooks = null;
let sessionStatus;
const observe = (response) => hooks?.observeResponse?.({ method: "GET", getHeader: () => null, ...response });

vi.mock("@widgetizer/editor-ui", () => ({
  setRequestHooks: (next) => {
    hooks = next;
    return () => {
      hooks = null;
    };
  },
}));
vi.mock("@widgetizer/editor-ui/lib/apiFetch", () => ({
  apiFetch: async (path) => {
    const status = sessionStatus;
    observe({ status, path });
    return { ok: status === 200, json: async () => ({ enabled: true }) };
  },
}));

let session;
let stop;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function start() {
  session = await import("../loginSession");
  stop = session.initLoginSession();
  await settle();
}

/** Another request the server refused: the sign-in has ended. */
function refusedRequest() {
  observe({ status: 401, path: "/api/pages/about/content", method: "POST" });
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  stop?.();
});

describe("loginSession", () => {
  it("offers Sign out when the server says login is on", async () => {
    sessionStatus = 200;
    await start();
    expect(session.getLoginSession()).toEqual({ enabled: true, expired: false });
  });

  it("offers Sign out after signing in again, when the first check met an ended session", async () => {
    sessionStatus = 401;
    await start();
    expect(session.getLoginSession()).toEqual({ enabled: false, expired: true });

    // The user signs in again in another tab and comes back to this one.
    sessionStatus = 200;
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(session.getLoginSession()).toEqual({ enabled: true, expired: false });
  });

  it("keeps the banner and Sign out when the user comes back still signed out", async () => {
    sessionStatus = 200;
    await start();
    sessionStatus = 401;
    refusedRequest();
    expect(session.getLoginSession()).toEqual({ enabled: true, expired: true });

    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(session.getLoginSession()).toEqual({ enabled: true, expired: true });
  });
});
