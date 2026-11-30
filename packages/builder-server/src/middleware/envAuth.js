/**
 * Optional single-user authentication driven by environment variables for the
 * OSS web / Docker server.
 *
 * Disabled by default (returns null when AUTH_PASSWORD is unset or blank), so
 * local development, Electron, and hosted deployments are completely unaffected.
 *
 * Environment variables:
 *  - AUTH_PASSWORD          (required to enable auth)
 *  - AUTH_USERNAME          (optional; when set, login requires both username and password)
 *  - AUTH_SECRET            (optional; base signing secret; defaults to a random one kept
 *                            in the `secretFile` the shell names, so sessions survive restarts)
 *  - AUTH_SESSION_TTL_HOURS (optional; session lifetime in hours, default 168 = 7 days)
 *
 * The signing key mixes the base secret with the credentials: changing the
 * username or password ends every session, and a cookie alone gives nothing to
 * test password guesses against. Sessions are stateless, so signing out only
 * removes the cookie from that browser; a copied cookie works until it expires
 * or the credentials (or the secret) change.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import express from "express";

const COOKIE_NAME = "widgetizer_session";
// Set on the export viewer's origin by the handoff. A name and purpose of its
// own, so what the viewer hands out never opens the editor.
const VIEWER_COOKIE_NAME = "widgetizer_viewer";
/** Reserved on the viewer origin: signing out of the editor passes through it when the viewer has a host of its own. */
export const VIEWER_SIGN_OUT_PATH = "/__widgetizer/sign-out";
const DEFAULT_TTL_HOURS = 168; // 7 days
const VIEWER_TOKEN_TTL_MS = 60 * 1000; // 60 seconds
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const RATE_LIMIT_MAX_ATTEMPTS = 10;
// Across all clients. The per-client key is the request's address, which a
// client can make up when the app trusts a proxy that isn't there, so this is
// the limit that always holds.
const RATE_LIMIT_MAX_ATTEMPTS_GLOBAL = 100;
const GLOBAL_KEY = "*";
const SECRET_BYTES = 32;

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function sha256(value) {
  return crypto.createHash("sha256").update(String(value), "utf8").digest();
}

function safeEqual(a, b) {
  // Hashing both values first guarantees equal buffer length so timingSafeEqual
  // never throws and never leaks the configured secret's length.
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

/**
 * The base secret: AUTH_SECRET when set, else random bytes kept in
 * `secretFile` (created on first use), else random bytes for this process only
 * (every restart then ends the sessions).
 */
function loadBaseSecret(explicitSecret, secretFile) {
  if (typeof explicitSecret === "string" && explicitSecret.trim().length > 0) {
    return Buffer.from(explicitSecret, "utf8");
  }
  if (!secretFile) return crypto.randomBytes(SECRET_BYTES);

  try {
    const stored = fs.readFileSync(secretFile);
    if (stored.length >= SECRET_BYTES) return stored;
  } catch (error) {
    if (error.code !== "ENOENT") {
      console.warn(`Could not read the login secret (${secretFile}): ${error.message}`);
    }
  }

  const created = crypto.randomBytes(SECRET_BYTES);
  try {
    fs.mkdirSync(path.dirname(secretFile), { recursive: true });
    fs.writeFileSync(secretFile, created, { mode: 0o600 });
  } catch (error) {
    console.warn(`Could not save the login secret (${secretFile}); sign-ins will end on restart: ${error.message}`);
  }
  return created;
}

function deriveSecret(username, password, baseSecret) {
  return crypto
    .createHmac("sha256", baseSecret)
    .update(`widgetizer-env-auth-v2\0${username}\0${password}`, "utf8")
    .digest();
}

function signToken(payload, secret) {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(body, "utf8").digest("base64url");
  return `${body}.${sig}`;
}

function verifyToken(token, secret, expectedPurpose, now = Date.now()) {
  if (typeof token !== "string") return null;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot !== token.lastIndexOf(".")) return null;

  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!body || !sig) return null;

  const expectedSig = crypto.createHmac("sha256", secret).update(body, "utf8").digest("base64url");
  const sigBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }

  if (!payload || typeof payload !== "object") return null;
  if (payload.p !== expectedPurpose) return null;
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || payload.exp <= now) {
    return null;
  }
  return payload;
}

function parseCookies(header) {
  const cookies = {};
  if (typeof header !== "string" || !header) return cookies;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (name) cookies[name] = value;
  }
  return cookies;
}

function isSecureRequest(req) {
  if (req.secure) return true;
  const proto = req.get?.("x-forwarded-proto");
  if (typeof proto === "string" && proto.split(",")[0].trim().toLowerCase() === "https") {
    return true;
  }
  return false;
}

function formatCookie(name, value, { maxAgeSeconds, secure }) {
  const parts = [
    `${name}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

/**
 * Only allow relative paths on this origin (no `//evil.com`, no `/\evil.com`,
 * no control characters, no redirect loop back to `/login` or `/logout`).
 */
export function safeNextPath(next) {
  if (typeof next !== "string" || !next || CONTROL_CHARS.test(next)) return "/";
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return "/";
  if (next === "/login" || next.startsWith("/login?") || next === "/logout" || next.startsWith("/logout?")) {
    return "/";
  }
  return next;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderLoginPage({ hasUsername, next, error = "", usernameValue = "" }) {
  const errorBlock = error
    ? `<div class="error" role="alert">${escapeHtml(error)}</div>`
    : "";
  const usernameField = hasUsername
    ? `<div class="field">
        <label for="username">Username</label>
        <input id="username" name="username" type="text" autocomplete="username" value="${escapeHtml(usernameValue)}" required autofocus />
      </div>`
    : "";
  const passwordAutofocus = hasUsername ? "" : " autofocus";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>Sign in — Widgetizer</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #f5f5f7;
      --card: #ffffff;
      --border: #e2e4e9;
      --text: #18181b;
      --muted: #64748b;
      --accent: #2563eb;
      --accent-hover: #1d4ed8;
      --input-bg: #ffffff;
      --error-bg: #fef2f2;
      --error-border: #fecaca;
      --error-text: #b91c1c;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0f1115;
        --card: #181b21;
        --border: #2a2f3a;
        --text: #f4f4f5;
        --muted: #94a3b8;
        --accent: #3b82f6;
        --accent-hover: #2563eb;
        --input-bg: #111318;
        --error-bg: #2d1215;
        --error-border: #7f1d1d;
        --error-text: #fca5a5;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 24px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
    }
    .card {
      width: 100%;
      max-width: 380px;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 28px;
      box-shadow: 0 8px 30px rgba(0, 0, 0, 0.08);
    }
    h1 {
      margin: 0 0 6px;
      font-size: 20px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }
    .subtitle {
      margin: 0 0 22px;
      font-size: 14px;
      color: var(--muted);
    }
    .error {
      margin-bottom: 16px;
      padding: 10px 12px;
      border-radius: 8px;
      font-size: 13px;
      background: var(--error-bg);
      border: 1px solid var(--error-border);
      color: var(--error-text);
    }
    .field {
      margin-bottom: 16px;
    }
    label {
      display: block;
      margin-bottom: 6px;
      font-size: 13px;
      font-weight: 500;
    }
    input[type="text"],
    input[type="password"] {
      width: 100%;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--input-bg);
      color: var(--text);
      font-size: 14px;
      outline: none;
    }
    input:focus {
      border-color: var(--accent);
      box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.18);
    }
    button {
      width: 100%;
      margin-top: 4px;
      padding: 10px 14px;
      border: 0;
      border-radius: 8px;
      background: var(--accent);
      color: #ffffff;
      font-size: 14px;
      font-weight: 500;
      cursor: pointer;
    }
    button:hover {
      background: var(--accent-hover);
    }
  </style>
</head>
<body>
  <main class="card">
    <h1>Widgetizer</h1>
    <p class="subtitle">Sign in to continue</p>
    ${errorBlock}
    <form method="post" action="/login">
      <input type="hidden" name="next" value="${escapeHtml(next)}" />
      ${usernameField}
      <div class="field">
        <label for="password">Password</label>
        <input id="password" name="password" type="password" autocomplete="current-password" required${passwordAutofocus} />
      </div>
      <button type="submit">Sign in</button>
    </form>
  </main>
</body>
</html>`;
}

function renderViewerUnauthorizedPage() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>Sign in required — Widgetizer</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 24px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #f5f5f7;
      color: #18181b;
    }
    .box {
      max-width: 420px;
      background: #ffffff;
      border: 1px solid #e2e4e9;
      border-radius: 12px;
      padding: 24px;
      text-align: center;
    }
    h1 { margin: 0 0 8px; font-size: 18px; }
    p { margin: 0; font-size: 14px; color: #64748b; line-height: 1.5; }
  </style>
</head>
<body>
  <main class="box">
    <h1>Sign in required</h1>
    <p>Please sign in to Widgetizer and open this preview from the Export page.</p>
  </main>
</body>
</html>`;
}

function createRateLimiter({ maxAttempts, windowMs = RATE_LIMIT_WINDOW_MS }) {
  const attempts = new Map();

  return {
    isBlocked(key, now = Date.now()) {
      const entry = attempts.get(key);
      if (!entry) return false;
      if (now >= entry.resetAt) {
        attempts.delete(key);
        return false;
      }
      return entry.count >= maxAttempts;
    },
    recordFailure(key, now = Date.now()) {
      for (const [other, entry] of attempts) {
        if (now >= entry.resetAt) attempts.delete(other);
      }
      const entry = attempts.get(key);
      if (!entry) {
        attempts.set(key, { count: 1, resetAt: now + windowMs });
      } else {
        entry.count += 1;
      }
    },
    reset(key) {
      attempts.delete(key);
    },
  };
}

/**
 * Create the optional env-based authentication helper, or return null when
 * AUTH_PASSWORD is not configured.
 *
 * @param {Record<string, string|undefined>} [env=process.env]
 * @param {{ now?: () => number, secretFile?: string }} [options] - `secretFile`
 *   is where the random base secret is kept when AUTH_SECRET is unset.
 */
export function createEnvAuth(env = process.env, { now = () => Date.now(), secretFile } = {}) {
  const rawPassword = env?.AUTH_PASSWORD;
  if (typeof rawPassword !== "string" || rawPassword.trim().length === 0) {
    return null;
  }

  const password = rawPassword;
  const username = typeof env?.AUTH_USERNAME === "string" ? env.AUTH_USERNAME.trim() : "";
  const hasUsername = username.length > 0;

  const parsedTtl = Number(env?.AUTH_SESSION_TTL_HOURS);
  const ttlHours = Number.isFinite(parsedTtl) && parsedTtl > 0 ? parsedTtl : DEFAULT_TTL_HOURS;
  const ttlMs = ttlHours * 60 * 60 * 1000;
  const ttlSeconds = Math.floor(ttlMs / 1000);

  const secret = deriveSecret(username, password, loadBaseSecret(env?.AUTH_SECRET, secretFile));
  const clientLimiter = createRateLimiter({ maxAttempts: RATE_LIMIT_MAX_ATTEMPTS });
  // Never more keys than the global limit lets through in one window, so the
  // per-client map stays small without a cap of its own.
  const globalLimiter = createRateLimiter({ maxAttempts: RATE_LIMIT_MAX_ATTEMPTS_GLOBAL });
  // Handoff tokens handed out and not yet exchanged, by id. Kept in memory
  // only, so a restart ends them all although the signing key survives it.
  const pendingViewerTokens = new Map();

  function createSessionToken() {
    return signToken({ p: "session", exp: now() + ttlMs }, secret);
  }

  function createViewerToken() {
    for (const [pending, exp] of pendingViewerTokens) {
      if (exp <= now()) pendingViewerTokens.delete(pending);
    }
    const id = crypto.randomBytes(16).toString("base64url");
    const exp = now() + VIEWER_TOKEN_TTL_MS;
    pendingViewerTokens.set(id, exp);
    return signToken({ p: "viewer", id, exp }, secret);
  }

  function hasValidCookie(req, name, purpose) {
    const cookies = parseCookies(req.headers?.cookie);
    return Boolean(verifyToken(cookies[name], secret, purpose, now()));
  }

  function verifySessionCookie(req) {
    return hasValidCookie(req, COOKIE_NAME, "session");
  }

  /** A handoff token works once: a copy of the URL it came in opens nothing. */
  function redeemViewerToken(token) {
    const payload = verifyToken(token, secret, "viewer", now());
    if (!payload || typeof payload.id !== "string") return false;
    return pendingViewerTokens.delete(payload.id);
  }

  function setSessionCookie(res, req) {
    res.append("Set-Cookie", formatCookie(COOKIE_NAME, createSessionToken(), {
      maxAgeSeconds: ttlSeconds,
      secure: isSecureRequest(req),
    }));
  }

  function setViewerCookie(res, req) {
    const token = signToken({ p: "viewer-session", exp: now() + ttlMs }, secret);
    res.append("Set-Cookie", formatCookie(VIEWER_COOKIE_NAME, token, {
      maxAgeSeconds: ttlSeconds,
      secure: isSecureRequest(req),
    }));
  }

  function clearCookie(res, req, name) {
    res.append("Set-Cookie", formatCookie(name, "", { maxAgeSeconds: 0, secure: isSecureRequest(req) }));
  }

  /**
   * Where signing out goes next. A viewer on another host keeps its own
   * cookie, which only that host can clear, so signing out ends on the
   * viewer's sign-out page. The token shows the editor sent the browser there:
   * without it, any link to that page would sign a visitor out.
   */
  function signOutDestination(req, viewerBaseFor) {
    let base;
    try {
      base = viewerBaseFor?.(req) ?? null;
      if (!base || new URL(base).hostname === req.hostname) return "/login";
    } catch {
      return "/login";
    }
    const token = signToken({ p: "sign-out", exp: now() + VIEWER_TOKEN_TTL_MS }, secret);
    return `${base}${VIEWER_SIGN_OUT_PATH}?token=${encodeURIComponent(token)}`;
  }

  /**
   * @param {{ viewerBaseFor?: (req: import('express').Request) => string | null }} [options] -
   *   `viewerBaseFor` gives the export viewer's public address for a request, when there is one.
   */
  function createEditorMiddleware({ viewerBaseFor } = {}) {
    const router = express.Router();
    const parseForm = express.urlencoded({ extended: false, limit: "4kb" });
    const parseJson = express.json({ limit: "4kb" });

    router.get("/login", (req, res) => {
      const next = safeNextPath(typeof req.query.next === "string" ? req.query.next : "/");
      if (verifySessionCookie(req)) {
        return res.redirect(302, next);
      }
      res.setHeader("Cache-Control", "no-store");
      return res.status(200).type("html").send(renderLoginPage({ hasUsername, next }));
    });

    router.post("/login", parseForm, parseJson, (req, res) => {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const next = safeNextPath(typeof body.next === "string" ? body.next : "/");
      const submittedPassword = typeof body.password === "string" ? body.password : "";
      const submittedUsername = typeof body.username === "string" ? body.username.trim() : "";
      const clientKey = req.ip || req.socket?.remoteAddress || "unknown";

      res.setHeader("Cache-Control", "no-store");

      if (clientLimiter.isBlocked(clientKey, now()) || globalLimiter.isBlocked(GLOBAL_KEY, now())) {
        return res
          .status(429)
          .type("html")
          .send(
            renderLoginPage({
              hasUsername,
              next,
              usernameValue: submittedUsername,
              error: "Too many failed sign-in attempts. Please wait a few minutes and try again.",
            }),
          );
      }

      const passwordMatches = safeEqual(submittedPassword, password);
      const usernameMatches = hasUsername ? safeEqual(submittedUsername, username) : true;

      if (!passwordMatches || !usernameMatches) {
        clientLimiter.recordFailure(clientKey, now());
        globalLimiter.recordFailure(GLOBAL_KEY, now());
        return res
          .status(401)
          .type("html")
          .send(
            renderLoginPage({
              hasUsername,
              next,
              usernameValue: submittedUsername,
              error: hasUsername ? "Invalid username or password." : "Invalid password.",
            }),
          );
      }

      clientLimiter.reset(clientKey);
      setSessionCookie(res, req);
      return res.redirect(303, next);
    });

    router.post("/logout", (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      // Both cookies: on one host the viewer's cookie is the editor's to
      // clear too (cookies ignore the port), and signing out locks the viewer as well.
      clearCookie(res, req, COOKIE_NAME);
      clearCookie(res, req, VIEWER_COOKIE_NAME);
      return res.redirect(303, signOutDestination(req, viewerBaseFor));
    });

    router.use((req, res, next) => {
      // Keep the container liveness probe accessible without credentials.
      if (req.path === "/health" && (req.method === "GET" || req.method === "HEAD")) {
        return next();
      }

      if (verifySessionCookie(req)) {
        return next();
      }

      if (req.path === "/api" || req.path.startsWith("/api/")) {
        res.setHeader("Cache-Control", "no-store");
        return res.status(401).json({ error: "Unauthorized", message: "Authentication required" });
      }

      const target = safeNextPath(req.originalUrl || "/");
      const query = target && target !== "/" ? `?next=${encodeURIComponent(target)}` : "";
      return res.redirect(302, `/login${query}`);
    });

    // Tells the editor that login is on (it then offers Sign out). Without
    // login this route doesn't exist, and the editor reads that as "off".
    router.get("/api/auth/session", (_req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.json({ enabled: true });
    });

    return router;
  }

  /**
   * Middleware for the separate export viewer server.
   *
   * Same-host setups (e.g. :3001 -> :3002) already share the session cookie.
   * Separate-host setups (EXPORT_VIEWER_URL=https://view.example.com) receive
   * a short-lived, single-use `?auth=<token>` on the start path, exchanged for
   * a viewer-only cookie on the viewer's own origin.
   *
   * The start page sends no referrer: its URL carries the token, and the
   * export it moves on to runs scripts the app doesn't control.
   */
  function createViewerMiddleware({ startPath }) {
    return (req, res, next) => {
      if (req.path === VIEWER_SIGN_OUT_PATH) {
        res.setHeader("Cache-Control", "no-store");
        if (!verifyToken(req.query?.token, secret, "sign-out", now())) {
          return res.status(400).type("text/plain").send("Bad request");
        }
        clearCookie(res, req, VIEWER_COOKIE_NAME);
        return res.status(200).type("text/plain").send("You have been signed out of Widgetizer.");
      }

      if (req.path === startPath) {
        res.setHeader("Referrer-Policy", "no-referrer");
        if (typeof req.query?.auth === "string" && redeemViewerToken(req.query.auth)) {
          setViewerCookie(res, req);
          return next();
        }
      }

      if (verifySessionCookie(req) || hasValidCookie(req, VIEWER_COOKIE_NAME, "viewer-session")) {
        return next();
      }

      res.setHeader("Cache-Control", "no-store");
      return res.status(401).type("html").send(renderViewerUnauthorizedPage());
    };
  }

  return {
    enabled: true,
    hasUsername,
    cookieName: COOKIE_NAME,
    isAuthenticated: verifySessionCookie,
    createViewerToken,
    createEditorMiddleware,
    createViewerMiddleware,
  };
}
