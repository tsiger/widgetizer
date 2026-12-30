import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "widgetizer-web-mode-"));
process.env.DATA_ROOT = dataRoot;
process.env.EXPORT_VIEWER_PORT = "off";
delete process.env.PORT;
delete process.env.SERVER_URL;
delete process.env.HOST;
process.env.AUTH_PASSWORD = "a long enough password";

const { startOssServer } = await import("../../server-common.js");
const { closeDb } = await import("@widgetizer/builder-server");

// The self-run server: no assistant, and the optional login keeps working.
describe("a server without the assistant", () => {
  let started;
  let base;

  beforeAll(async () => {
    started = await startOssServer({ defaultPort: 0 });
    base = `http://127.0.0.1:${started.server.address().port}`;
  });

  afterAll(async () => {
    await started?.shutdown();
    closeDb();
    delete process.env.AUTH_PASSWORD;
    delete process.env.EXPORT_VIEWER_PORT;
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  const signIn = async () => {
    const response = await fetch(`${base}/login`, {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: process.env.AUTH_PASSWORD }),
    });
    return response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; ");
  };

  it("has no assistant routes and publishes no connection file", async () => {
    const cookie = await signIn();
    for (const route of ["/api/assistant/status", "/api/assistant/events", "/api/assistant/bridge/hello"]) {
      expect((await fetch(`${base}${route}`)).status, route).toBe(401);
      expect((await fetch(`${base}${route}`, { headers: { cookie } })).status, route).toBe(404);
    }
    expect(started.assistant).toBeNull();
    expect(fs.readdirSync(dataRoot).filter((name) => /connection|owner/.test(name))).toEqual([]);
  });

  it("answers requests addressed to another name, as a container behind a domain gets them", async () => {
    const cookie = await signIn();
    const http = await import("node:http");
    const { port } = started.server.address();
    const status = await new Promise((resolve, reject) => {
      http
        .get({ host: "127.0.0.1", port, path: "/api/projects", headers: { host: "widgetizer.lan", cookie } }, (res) => {
          res.resume();
          resolve(res.statusCode);
        })
        .on("error", reject);
    });
    expect(status).toBe(200);
  });

  it("won't start the assistant behind a login", async () => {
    const { buildOssApp } = await import("../../server-common.js");
    await expect(buildOssApp({ assistant: true })).rejects.toThrow(/login/);
  });
});
