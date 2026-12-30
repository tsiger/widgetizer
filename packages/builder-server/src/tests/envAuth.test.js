/**
 * Optional env-var authentication (middleware/envAuth.js) for the OSS editor
 * and export viewer.
 *
 * Run with: node --test packages/builder-server/src/tests/envAuth.test.js
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import fs from "fs-extra";
import crypto from "node:crypto";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const TEST_ROOT = path.join(os.tmpdir(), `widgetizer-envauth-test-${Date.now()}`);
process.env.DATA_ROOT = path.join(TEST_ROOT, "data");
process.env.THEMES_ROOT = path.join(TEST_ROOT, "themes");
process.env.NODE_ENV = "test";

const { createEnvAuth, safeNextPath, VIEWER_SIGN_OUT_PATH } = await import("../middleware/envAuth.js");
const { createExportSiteApp, START_PATH } = await import("../services/exportSite.js");

const servers = [];

async function serve(app) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
}

function buildMiniEditor(auth) {
  const app = express();
  if (auth) app.use(auth.createEditorMiddleware());
  app.get("/health", (_req, res) => res.status(200).json({ status: "ok" }));
  app.get("/api/projects", (_req, res) => res.status(200).json([{ id: "p1" }]));
  app.get("/projects", (_req, res) => res.status(200).type("html").send("<h1>Projects</h1>"));
  app.get("/", (_req, res) => res.status(200).type("html").send("<h1>Editor</h1>"));
  return app;
}

/** The `name=value` pair of the cookie `name` that a response sets, or "". */
function cookieNamed(res, name) {
  const set = res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
  return set ? set.split(";")[0] : "";
}

function extractCookiePair(res) {
  const raw = res.headers.get("set-cookie");
  if (!raw) return "";
  return raw.split(";")[0];
}

const EXPORT_DIR = path.join(TEST_ROOT, "export-v1");

before(async () => {
  await fs.ensureDir(EXPORT_DIR);
  await fs.writeFile(path.join(EXPORT_DIR, "index.html"), "<!doctype html><h1>Exported Home</h1>");
});

after(async () => {
  await Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve))));
  await fs.remove(TEST_ROOT);
});

describe("createEnvAuth configuration", () => {
  it("returns null when AUTH_PASSWORD is unset or blank", () => {
    assert.equal(createEnvAuth({}), null);
    assert.equal(createEnvAuth({ AUTH_PASSWORD: "" }), null);
    assert.equal(createEnvAuth({ AUTH_PASSWORD: "   " }), null);
  });

  it("flags a password shorter than 12 characters, for the startup warning", () => {
    assert.equal(createEnvAuth({ AUTH_PASSWORD: "short-pass1" }).passwordIsShort, true);
    assert.equal(createEnvAuth({ AUTH_PASSWORD: "long-enough-1" }).passwordIsShort, false);
  });

  it("blocks open redirects in safeNextPath", () => {
    assert.equal(safeNextPath("/projects"), "/projects");
    assert.equal(safeNextPath("/editor/123?tab=pages"), "/editor/123?tab=pages");
    assert.equal(safeNextPath("//evil.com/phish"), "/");
    assert.equal(safeNextPath("/\\evil.com"), "/");
    assert.equal(safeNextPath("https://evil.com"), "/");
    assert.equal(safeNextPath("/login"), "/");
    assert.equal(safeNextPath("/login?next=/"), "/");
    assert.equal(safeNextPath("/logout"), "/");
    assert.equal(safeNextPath("/bad\r\nheader"), "/");
  });
});

describe("signing secret", () => {
  const SECRET_FILE = path.join(TEST_ROOT, "secrets", "auth-secret");

  async function sessionCookie(auth) {
    const base = await serve(buildMiniEditor(auth));
    const res = await fetch(`${base}/login`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "password=pw",
      redirect: "manual",
    });
    return { base, cookie: extractCookiePair(res) };
  }

  const accepts = async (auth, cookie) => {
    const base = await serve(buildMiniEditor(auth));
    return (await fetch(`${base}/api/projects`, { headers: { cookie } })).status === 200;
  };

  it("keeps a random secret in the secret file, so sessions survive a restart", async () => {
    const { cookie } = await sessionCookie(createEnvAuth({ AUTH_PASSWORD: "pw" }, { secretFile: SECRET_FILE }));
    assert.equal((await fs.readFile(SECRET_FILE)).length, 32);

    assert.equal(await accepts(createEnvAuth({ AUTH_PASSWORD: "pw" }, { secretFile: SECRET_FILE }), cookie), true);
    // Another installation with the same password signs with another key.
    const other = path.join(TEST_ROOT, "secrets-other", "auth-secret");
    assert.equal(await accepts(createEnvAuth({ AUTH_PASSWORD: "pw" }, { secretFile: other }), cookie), false);
  });

  it("does not sign with a key that the password alone gives away", async () => {
    const { cookie } = await sessionCookie(createEnvAuth({ AUTH_PASSWORD: "pw" }, { secretFile: SECRET_FILE }));
    const [body, sig] = cookie.slice("widgetizer_session=".length).split(".");
    for (const label of ["widgetizer-env-auth-v1", "widgetizer-env-auth-v2"]) {
      const key = crypto.createHmac("sha256", label).update("\0pw", "utf8").digest();
      assert.notEqual(crypto.createHmac("sha256", key).update(body, "utf8").digest("base64url"), sig);
    }
  });

  it("ends sessions on a password change even with AUTH_SECRET set", async () => {
    const { cookie } = await sessionCookie(createEnvAuth({ AUTH_PASSWORD: "pw", AUTH_SECRET: "my-secret" }));
    assert.equal(await accepts(createEnvAuth({ AUTH_PASSWORD: "pw", AUTH_SECRET: "my-secret" }), cookie), true);
    assert.equal(await accepts(createEnvAuth({ AUTH_PASSWORD: "pw2", AUTH_SECRET: "my-secret" }), cookie), false);
  });
});

describe("password-only login flow", () => {
  let base;

  before(async () => {
    const auth = createEnvAuth({ AUTH_PASSWORD: "top-secret-password" });
    base = await serve(buildMiniEditor(auth));
  });

  it("keeps /health public for Docker healthchecks", async () => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: "ok" });
  });

  it("returns 401 JSON for unauthenticated /api requests", async () => {
    const res = await fetch(`${base}/api/projects`);
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.equal(body.error, "Unauthorized");
  });

  it("redirects unauthenticated page visits to /login with next param", async () => {
    const res = await fetch(`${base}/projects`, { redirect: "manual" });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "/login?next=%2Fprojects");
  });

  it("renders a password-only login form when AUTH_USERNAME is unset", async () => {
    const res = await fetch(`${base}/login`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /name="password"/);
    assert.doesNotMatch(html, /name="username"/);
  });

  it("rejects wrong password with 401 and sets no cookie", async () => {
    const res = await fetch(`${base}/login`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "password=wrong&next=%2Fprojects",
      redirect: "manual",
    });
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("set-cookie"), null);
    assert.match(await res.text(), /Invalid password/);
  });

  it("sets HttpOnly session cookie on valid login, unlocks routes, and supports logout", async () => {
    const loginRes = await fetch(`${base}/login`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "password=top-secret-password&next=%2Fprojects",
      redirect: "manual",
    });
    assert.equal(loginRes.status, 303);
    assert.equal(loginRes.headers.get("location"), "/projects");

    const setCookie = loginRes.headers.get("set-cookie") || "";
    assert.match(setCookie, /^widgetizer_session=/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Lax/);
    const cookie = extractCookiePair(loginRes);

    const apiRes = await fetch(`${base}/api/projects`, { headers: { cookie } });
    assert.equal(apiRes.status, 200);
    assert.deepEqual(await apiRes.json(), [{ id: "p1" }]);

    const pageRes = await fetch(`${base}/projects`, { headers: { cookie } });
    assert.equal(pageRes.status, 200);
    assert.match(await pageRes.text(), /Projects/);

    const sessionRes = await fetch(`${base}/api/auth/session`, { headers: { cookie } });
    assert.deepEqual(await sessionRes.json(), { enabled: true });
    assert.equal((await fetch(`${base}/api/auth/session`)).status, 401);

    const logoutRes = await fetch(`${base}/logout`, {
      method: "POST",
      headers: { cookie },
      redirect: "manual",
    });
    assert.equal(logoutRes.status, 303);
    assert.equal(logoutRes.headers.get("location"), "/login");
    assert.match(logoutRes.headers.get("set-cookie") || "", /Max-Age=0/);
  });

  it("ignores a sign-out without a session, such as a form another site submits", async () => {
    const res = await fetch(`${base}/logout`, { method: "POST", redirect: "manual" });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get("location"), "/login");
    assert.deepEqual(res.headers.getSetCookie(), []);
  });

  it("ignores a sign-out with an expired or altered session", async () => {
    let clock = 1_700_000_000_000;
    const auth = createEnvAuth({ AUTH_PASSWORD: "pw", AUTH_SESSION_TTL_HOURS: "1" }, { now: () => clock });
    const own = await serve(buildMiniEditor(auth));
    const loginRes = await fetch(`${own}/login`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "password=pw",
      redirect: "manual",
    });
    const cookie = cookieNamed(loginRes, "widgetizer_session");
    const signOut = (c) => fetch(`${own}/logout`, { method: "POST", headers: { cookie: c }, redirect: "manual" });

    const altered = cookie.slice(0, -1) + (cookie.endsWith("A") ? "B" : "A");
    assert.deepEqual((await signOut(altered)).headers.getSetCookie(), []);

    clock += 61 * 60 * 1000;
    const expired = await signOut(cookie);
    assert.equal(expired.headers.get("location"), "/login");
    assert.deepEqual(expired.headers.getSetCookie(), []);
  });
});

describe("username + password login flow", () => {
  let base;

  before(async () => {
    const auth = createEnvAuth({ AUTH_USERNAME: "admin", AUTH_PASSWORD: "secret" });
    base = await serve(buildMiniEditor(auth));
  });

  it("shows username field and requires both username and password", async () => {
    const page = await (await fetch(`${base}/login`)).text();
    assert.match(page, /name="username"/);
    assert.match(page, /name="password"/);

    const badUser = await fetch(`${base}/login`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "username=wrong&password=secret",
      redirect: "manual",
    });
    assert.equal(badUser.status, 401);

    const ok = await fetch(`${base}/login`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "username=admin&password=secret",
      redirect: "manual",
    });
    assert.equal(ok.status, 303);
    assert.ok(extractCookiePair(ok).startsWith("widgetizer_session="));
  });
});

describe("rate limiting, expiration, and credential rotation", () => {
  it("rate-limits repeated failed login attempts with 429", async () => {
    const auth = createEnvAuth({ AUTH_PASSWORD: "real-password" });
    const base = await serve(buildMiniEditor(auth));

    for (let i = 0; i < 10; i++) {
      const res = await fetch(`${base}/login`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "password=nope",
        redirect: "manual",
      });
      assert.equal(res.status, 401);
    }

    const blocked = await fetch(`${base}/login`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "password=real-password",
      redirect: "manual",
    });
    assert.equal(blocked.status, 429);
  });

  it("blocks sign-in for everyone once failures from many addresses pass the global limit", async () => {
    const auth = createEnvAuth({ AUTH_PASSWORD: "real-password" });
    const app = express();
    // What a directly exposed server with `trust proxy` on sees: any address the client names.
    app.set("trust proxy", 1);
    app.use(auth.createEditorMiddleware());
    const base = await serve(app);

    const attempt = (address, password) =>
      fetch(`${base}/login`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": address },
        body: `password=${password}`,
        redirect: "manual",
      });

    for (let i = 0; i < 100; i++) {
      assert.equal((await attempt(`10.0.${Math.floor(i / 250)}.${(i % 250) + 1}`, "nope")).status, 401);
    }
    assert.equal((await attempt("10.9.9.9", "real-password")).status, 429);
  });

  describe("a browser that has signed in before", () => {
    const signIn = (base, { address, password, cookie = "" }) =>
      fetch(`${base}/login`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-forwarded-for": address,
          ...(cookie ? { cookie } : {}),
        },
        body: `password=${password}`,
        redirect: "manual",
      });

    async function serveBehindTrustedProxy(auth) {
      const app = express();
      app.set("trust proxy", 1);
      app.use(auth.createEditorMiddleware());
      return serve(app);
    }

    it("is marked with a cookie sent to /login only, which signing out keeps", async () => {
      const auth = createEnvAuth({ AUTH_PASSWORD: "real-password" });
      const base = await serve(buildMiniEditor(auth));
      const res = await signIn(base, { address: "10.1.0.1", password: "real-password" });
      const device = res.headers.getSetCookie().find((c) => c.startsWith("widgetizer_device="));
      assert.match(device, /Path=\/login;/);
      assert.match(device, /HttpOnly/);
      assert.match(device, /SameSite=Lax/);

      const logout = await fetch(`${base}/logout`, {
        method: "POST",
        headers: { cookie: cookieNamed(res, "widgetizer_session") },
        redirect: "manual",
      });
      assert.ok(!logout.headers.getSetCookie().some((c) => c.startsWith("widgetizer_device=")));
    });

    it("still signs in after strangers use up the global limit", async () => {
      const auth = createEnvAuth({ AUTH_PASSWORD: "real-password" });
      const base = await serveBehindTrustedProxy(auth);
      const known = cookieNamed(await signIn(base, { address: "10.1.0.1", password: "real-password" }), "widgetizer_device");

      for (let i = 0; i < 100; i++) {
        assert.equal((await signIn(base, { address: `10.2.0.${i + 1}`, password: "nope" })).status, 401);
      }
      assert.equal((await signIn(base, { address: "10.3.0.1", password: "real-password" })).status, 429);
      assert.equal((await signIn(base, { address: "10.3.0.1", password: "real-password", cookie: known })).status, 303);
    });

    it("has a guess limit of its own, which does not count against anyone else", async () => {
      const auth = createEnvAuth({ AUTH_PASSWORD: "real-password" });
      const base = await serveBehindTrustedProxy(auth);
      const known = cookieNamed(await signIn(base, { address: "10.1.0.1", password: "real-password" }), "widgetizer_device");

      for (let i = 0; i < 10; i++) {
        assert.equal((await signIn(base, { address: "10.1.0.1", password: "nope", cookie: known })).status, 401);
      }
      assert.equal((await signIn(base, { address: "10.1.0.1", password: "real-password", cookie: known })).status, 429);
      // The same address without the cookie has failed nothing.
      assert.equal((await signIn(base, { address: "10.1.0.1", password: "real-password" })).status, 303);
    });

    async function serveLockedOut(auth) {
      const base = await serveBehindTrustedProxy(auth);
      for (let i = 0; i < 100; i++) {
        await signIn(base, { address: `10.2.0.${i + 1}`, password: "nope" });
      }
      return base;
    }

    it("is still known when another cookie of the same name comes before or after it", async () => {
      const auth = createEnvAuth({ AUTH_PASSWORD: "real-password" });
      const known = cookieNamed(
        await signIn(await serve(buildMiniEditor(auth)), { address: "10.1.0.1", password: "real-password" }),
        "widgetizer_device",
      );
      const base = await serveLockedOut(auth);
      for (const cookie of [`widgetizer_device=junk; ${known}`, `${known}; widgetizer_device=junk`]) {
        assert.equal((await signIn(base, { address: "10.3.0.1", password: "real-password", cookie })).status, 303, cookie);
      }
    });

    it("is a stranger again after the password changes", async () => {
      // One AUTH_SECRET throughout, so only the password differs between the servers.
      const env = (password) => ({ AUTH_PASSWORD: password, AUTH_SECRET: "shared-secret" });
      const known = cookieNamed(
        await signIn(await serve(buildMiniEditor(createEnvAuth(env("password-v1")))), {
          address: "10.1.0.1",
          password: "password-v1",
        }),
        "widgetizer_device",
      );

      const restarted = await serveLockedOut(createEnvAuth(env("password-v1")));
      assert.equal((await signIn(restarted, { address: "10.3.0.1", password: "password-v1", cookie: known })).status, 303);

      const changed = await serveLockedOut(createEnvAuth(env("password-v2")));
      assert.equal((await signIn(changed, { address: "10.3.0.1", password: "password-v2", cookie: known })).status, 429);
    });

    it("is not recognised from a signed cookie made for something else", async () => {
      const auth = createEnvAuth({ AUTH_PASSWORD: "real-password" });
      const session = cookieNamed(
        await signIn(await serve(buildMiniEditor(auth)), { address: "10.1.0.1", password: "real-password" }),
        "widgetizer_session",
      );
      assert.ok(session);
      // A session token, and a handoff token, which carries an id like a device token does.
      const tokens = [session.slice(session.indexOf("=") + 1), auth.createViewerToken({ headers: { cookie: session } })];
      const base = await serveLockedOut(auth);
      for (const token of tokens) {
        const cookie = `widgetizer_device=${token}`;
        assert.equal((await signIn(base, { address: "10.3.0.1", password: "real-password", cookie })).status, 429);
      }
    });

    it("does not count its wrong passwords toward the limit for everyone", async () => {
      const auth = createEnvAuth({ AUTH_PASSWORD: "real-password" });
      const base = await serveBehindTrustedProxy(auth);
      // Ten known browsers, ten wrong passwords each: 100 failures, all from known browsers.
      for (let b = 0; b < 10; b++) {
        const known = cookieNamed(
          await signIn(base, { address: `10.1.0.${b + 1}`, password: "real-password" }),
          "widgetizer_device",
        );
        for (let i = 0; i < 10; i++) {
          assert.equal((await signIn(base, { address: `10.1.0.${b + 1}`, password: "nope", cookie: known })).status, 401);
        }
      }
      assert.equal((await signIn(base, { address: "10.3.0.1", password: "real-password" })).status, 303);
    });
  });

  it("rejects expired session cookies and sessions from a previous password", async () => {
    let clock = 1_700_000_000_000;
    // One AUTH_SECRET throughout, so only the password differs between the servers.
    const auth1 = createEnvAuth(
      { AUTH_PASSWORD: "password-v1", AUTH_SECRET: "shared-secret", AUTH_SESSION_TTL_HOURS: "1" },
      { now: () => clock },
    );
    const base1 = await serve(buildMiniEditor(auth1));

    const loginRes = await fetch(`${base1}/login`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "password=password-v1",
      redirect: "manual",
    });
    const cookie = extractCookiePair(loginRes);

    // Valid right after login
    assert.equal((await fetch(`${base1}/api/projects`, { headers: { cookie } })).status, 200);

    // A restart with the same password keeps it; changing the password ends it
    const restarted = createEnvAuth({ AUTH_PASSWORD: "password-v1", AUTH_SECRET: "shared-secret" }, { now: () => clock });
    assert.equal((await fetch(`${await serve(buildMiniEditor(restarted))}/api/projects`, { headers: { cookie } })).status, 200);
    const auth2 = createEnvAuth({ AUTH_PASSWORD: "password-v2", AUTH_SECRET: "shared-secret" }, { now: () => clock });
    const base2 = await serve(buildMiniEditor(auth2));
    assert.equal((await fetch(`${base2}/api/projects`, { headers: { cookie } })).status, 401);

    // Advancing clock past 1-hour TTL expires the cookie
    clock += 61 * 60 * 1000;
    assert.equal((await fetch(`${base1}/api/projects`, { headers: { cookie } })).status, 401);
  });
});

describe("export viewer single-login protection", () => {
  let clock = 1_700_000_000_000;
  let auth;
  let editorBase;
  let viewerBase;

  before(async () => {
    auth = createEnvAuth({ AUTH_PASSWORD: "viewer-password" }, { now: () => clock });
    editorBase = await serve(buildMiniEditor(auth));
    const viewerApp = createExportSiteApp({
      getCurrent: () => ({ exportRoot: EXPORT_DIR, sitePath: "/" }),
      auth,
    });
    viewerBase = await serve(viewerApp);
  });

  it("blocks unauthenticated requests to the export viewer", async () => {
    const res = await fetch(`${viewerBase}/`);
    assert.equal(res.status, 401);
    assert.match(await res.text(), /Sign in required/);
  });

  it("allows same-host session cookie without a second login", async () => {
    const loginRes = await fetch(`${editorBase}/login`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "password=viewer-password",
      redirect: "manual",
    });
    const cookie = extractCookiePair(loginRes);

    const res = await fetch(`${viewerBase}/`, { headers: { cookie } });
    assert.equal(res.status, 200);
    assert.match(await res.text(), /Exported Home/);
  });

  it("exchanges a handoff token once, for a cookie that opens the viewer but not the editor", async () => {
    const token = auth.createViewerToken({ headers: { cookie: await sessionCookie() } });
    const startUrl = `${viewerBase}${START_PATH}?to=${encodeURIComponent("/")}&auth=${encodeURIComponent(token)}`;
    const startRes = await fetch(startUrl);
    assert.equal(startRes.status, 200);
    // The token is in this page's URL, and the export it opens runs its own scripts.
    assert.equal(startRes.headers.get("referrer-policy"), "no-referrer");
    const viewerCookie = extractCookiePair(startRes);
    assert.ok(viewerCookie.startsWith("widgetizer_viewer="));

    const pageRes = await fetch(`${viewerBase}/`, { headers: { cookie: viewerCookie } });
    assert.equal(pageRes.status, 200);
    assert.match(await pageRes.text(), /Exported Home/);

    assert.equal((await fetch(`${editorBase}/api/projects`, { headers: { cookie: viewerCookie } })).status, 401);
    // Even under the session cookie's name, a viewer cookie is not a session.
    const renamed = viewerCookie.replace("widgetizer_viewer=", "widgetizer_session=");
    assert.equal((await fetch(`${editorBase}/api/projects`, { headers: { cookie: renamed } })).status, 401);

    assert.equal((await fetch(startUrl)).status, 401);
  });

  it("does not accept a handoff token this process never handed out", async () => {
    // Same credentials and secret, as after a restart: the signature holds, the token doesn't.
    const before = createEnvAuth({ AUTH_PASSWORD: "viewer-password", AUTH_SECRET: "s" }, { now: () => clock });
    const afterRestart = createEnvAuth({ AUTH_PASSWORD: "viewer-password", AUTH_SECRET: "s" }, { now: () => clock });
    const restarted = await serve(
      createExportSiteApp({ getCurrent: () => ({ exportRoot: EXPORT_DIR, sitePath: "/" }), auth: afterRestart }),
    );
    const login = await fetch(`${await serve(buildMiniEditor(before))}/login`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "password=viewer-password",
      redirect: "manual",
    });
    const token = before.createViewerToken({ headers: { cookie: cookieNamed(login, "widgetizer_session") } });
    assert.ok(token);
    assert.equal((await fetch(`${restarted}${START_PATH}?to=%2F&auth=${encodeURIComponent(token)}`)).status, 401);
  });

  async function sessionCookie() {
    const loginRes = await fetch(`${editorBase}/login`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "password=viewer-password",
      redirect: "manual",
    });
    return cookieNamed(loginRes, "widgetizer_session");
  }

  it("signing out clears the viewer's cookie along with the session", async () => {
    const res = await fetch(`${editorBase}/logout`, {
      method: "POST",
      headers: { cookie: await sessionCookie() },
      redirect: "manual",
    });
    const cleared = res.headers.getSetCookie();
    assert.ok(cleared.some((c) => c.startsWith("widgetizer_session=;") && c.includes("Max-Age=0")));
    assert.ok(cleared.some((c) => c.startsWith("widgetizer_viewer=;") && c.includes("Max-Age=0")));
    assert.equal(res.headers.get("location"), "/login");
  });

  it("ends signing out on a viewer on another host, which clears its own cookie", async () => {
    const app = express();
    app.use(auth.createEditorMiddleware({ viewerBaseFor: () => "http://view.test:9" }));
    const editor = await serve(app);

    const res = await fetch(`${editor}/logout`, {
      method: "POST",
      headers: { cookie: await sessionCookie() },
      redirect: "manual",
    });
    const location = new URL(res.headers.get("location"));
    assert.equal(location.origin + location.pathname, `http://view.test:9${VIEWER_SIGN_OUT_PATH}`);

    const viewerRes = await fetch(`${viewerBase}${VIEWER_SIGN_OUT_PATH}${location.search}`, { redirect: "manual" });
    assert.equal(viewerRes.status, 200);
    assert.deepEqual(
      viewerRes.headers.getSetCookie().map((c) => c.split("=")[0]),
      ["widgetizer_viewer"],
    );
    assert.match(viewerRes.headers.getSetCookie()[0], /Max-Age=0/);

    // A link to the page without the editor's token signs nobody out.
    const bare = await fetch(`${viewerBase}${VIEWER_SIGN_OUT_PATH}?token=x`, { redirect: "manual" });
    assert.equal(bare.status, 400);
    assert.deepEqual(bare.headers.getSetCookie(), []);
  });

  it("rejects invalid or expired handoff tokens", async () => {
    const badRes = await fetch(`${viewerBase}${START_PATH}?to=%2F&auth=not-a-valid-token`);
    assert.equal(badRes.status, 401);

    const token = auth.createViewerToken({ headers: { cookie: await sessionCookie() } });
    clock += 61 * 1000; // past 60s handoff TTL
    const expiredRes = await fetch(
      `${viewerBase}${START_PATH}?to=%2F&auth=${encodeURIComponent(token)}`,
    );
    assert.equal(expiredRes.status, 401);
  });

  it("hands out no handoff token without a session", async () => {
    assert.equal(auth.createViewerToken({ headers: {} }), null);
    assert.equal(auth.createViewerToken({ headers: { cookie: "widgetizer_session=forged.token" } }), null);
  });

  it("ends the viewer's own cookie with the session that opened it", async () => {
    const cookie = await sessionCookie();
    const halfSession = 84 * 60 * 60 * 1000; // half the default 7 days
    clock += halfSession;
    const token = auth.createViewerToken({ headers: { cookie } });
    const startRes = await fetch(`${viewerBase}${START_PATH}?to=%2F&auth=${encodeURIComponent(token)}`);
    assert.equal(startRes.status, 200);
    assert.match(startRes.headers.getSetCookie()[0], new RegExp(`Max-Age=${halfSession / 1000}(;|$)`));
    const viewerCookie = cookieNamed(startRes, "widgetizer_viewer");
    assert.equal((await fetch(`${viewerBase}/`, { headers: { cookie: viewerCookie } })).status, 200);

    clock += halfSession;
    assert.equal((await fetch(`${editorBase}/api/projects`, { headers: { cookie } })).status, 401);
    assert.equal((await fetch(`${viewerBase}/`, { headers: { cookie: viewerCookie } })).status, 401);
  });

  it("refuses a handoff token once the session that asked for it has ended", async () => {
    const shortAuth = createEnvAuth({ AUTH_PASSWORD: "pw", AUTH_SESSION_TTL_HOURS: "0.01" }, { now: () => clock });
    const login = await fetch(`${await serve(buildMiniEditor(shortAuth))}/login`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "password=pw",
      redirect: "manual",
    });
    const token = shortAuth.createViewerToken({ headers: { cookie: cookieNamed(login, "widgetizer_session") } });
    const viewer = await serve(
      createExportSiteApp({ getCurrent: () => ({ exportRoot: EXPORT_DIR, sitePath: "/" }), auth: shortAuth }),
    );
    clock += 37 * 1000; // the 36-second session has ended; the 60-second token has not
    const res = await fetch(`${viewer}${START_PATH}?to=%2F&auth=${encodeURIComponent(token)}`);
    assert.equal(res.status, 401);
    assert.deepEqual(res.headers.getSetCookie(), []);
  });

  it("opens the viewer when another cookie of the same name comes before or after the real one", async () => {
    const cookie = await sessionCookie();
    for (const header of [`widgetizer_session=junk; ${cookie}`, `${cookie}; widgetizer_session=junk`]) {
      assert.equal((await fetch(`${viewerBase}/`, { headers: { cookie: header } })).status, 200, header);
      assert.equal((await fetch(`${editorBase}/api/projects`, { headers: { cookie: header } })).status, 200, header);
    }

    const token = auth.createViewerToken({ headers: { cookie } });
    const viewerCookie = cookieNamed(await fetch(`${viewerBase}${START_PATH}?to=%2F&auth=${encodeURIComponent(token)}`), "widgetizer_viewer");
    for (const header of [`widgetizer_viewer=junk; ${viewerCookie}`, `${viewerCookie}; widgetizer_viewer=junk`]) {
      assert.equal((await fetch(`${viewerBase}/`, { headers: { cookie: header } })).status, 200, header);
    }
  });
});

describe("the real editor app with login on", () => {
  const PROJECT_ID = "auth-project";
  const PROJECT_FOLDER = "auth-site";
  const VIEWER_BASE = "http://view.test:9";
  let base;
  let cookie;
  let viewer;
  let closeDb;

  before(async () => {
    const { createEditorApp } = await import("../createApp.js");
    const db = await import("../db/index.js");
    const { DATA_DIR, getProjectDir, getPublishDir } = await import("../config.js");
    const projectRepo = await import("../db/repositories/projectRepository.js");
    const local = await import("@widgetizer/adapters-local");
    closeDb = db.closeDb;

    await projectRepo.writeProjectsData({
      projects: [{ id: PROJECT_ID, folderName: PROJECT_FOLDER, name: "Auth", theme: "arch", created: new Date().toISOString() }],
      activeProjectId: PROJECT_ID,
    });
    await fs.ensureDir(getProjectDir(PROJECT_FOLDER));
    await fs.outputFile(path.join(getPublishDir(), `${PROJECT_FOLDER}-v1`, "index.html"), "<script>1</script>");
    await fs.outputFile(path.join(getPublishDir(), "other-site-v1", "index.html"), "<p>other</p>");

    const database = db.getDb();
    const auth = createEnvAuth({ AUTH_PASSWORD: "app-password" });
    const app = await createEditorApp({
      auth,
      adapters: {
        scopeResolver: new local.LocalScopeResolver(database),
        previewScopeResolver: new local.LocalPreviewScopeResolver(database),
        storage: new local.LocalStorageAdapter({ dataRoot: DATA_DIR }),
        assetStorage: new local.LocalAssetStorageAdapter({ dataRoot: DATA_DIR }),
        publish: new local.LocalPublishAdapter({ dataRoot: DATA_DIR, db: database }),
        limits: new local.LocalLimitsAdapter(database),
        get exportViewer() {
          return viewer;
        },
      },
    });
    base = await serve(app);

    const loginRes = await fetch(`${base}/login`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "password=app-password",
      redirect: "manual",
    });
    cookie = extractCookiePair(loginRes);
  });

  after(() => closeDb());

  it("guards the API, theme assets and previews, and leaves /health open", async () => {
    assert.equal((await fetch(`${base}/health`)).status, 200);
    for (const guarded of ["/api/projects", "/themes/arch/screenshot.png", "/runtime/previewRuntime.js", "/render/some-token"]) {
      const res = await fetch(`${base}${guarded}`, { redirect: "manual" });
      assert.ok(res.status === 401 || res.status === 302, `${guarded} answered ${res.status}`);
    }
    assert.equal((await fetch(`${base}/api/projects`, { headers: { cookie } })).status, 200);
  });

  it("sends View to the viewer with a handoff token", async () => {
    viewer = { isReady: () => true, show: () => {}, baseUrlFor: () => VIEWER_BASE };
    const res = await fetch(`${base}/api/export/view/${PROJECT_FOLDER}-v1`, { headers: { cookie } });
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /view\.test:9\/__widgetizer\/view-start\?to=%2Findex\.html&amp;auth=[\w-]+\.[\w-]+"/);
  });

  it("refuses to serve an export from the editor's own origin when the viewer is unavailable", async () => {
    for (const unusable of [undefined, { isReady: () => false }, { isReady: () => true, baseUrlFor: () => null }]) {
      viewer = unusable;
      const res = await fetch(`${base}/api/export/view/${PROJECT_FOLDER}-v1`, { headers: { cookie } });
      assert.equal(res.status, 503);
      assert.doesNotMatch(await res.text(), /<script>/);
    }
    // Another project's export stays a plain 404.
    assert.equal((await fetch(`${base}/api/export/view/other-site-v1`, { headers: { cookie } })).status, 404);
  });
});
