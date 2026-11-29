import { describe, it, expect, afterEach } from "vitest";
import { startBridge, json, createAccessSource, createSite } from "./helpers.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BRIDGE_BASE, BRIDGE_PROTOCOL, ERROR_CODES, RELAY_VERSION } from "../protocol.js";

let bridge;
afterEach(async () => {
  await bridge?.close();
  bridge = null;
});

async function openSession(target = bridge, body = {}) {
  const res = await json(`${target.url}${BRIDGE_BASE}/session`, {
    method: "POST",
    headers: { authorization: `Bearer ${target.token()}` },
    body: { bridge: BRIDGE_PROTOCOL, relay: { version: "1" }, client: { name: "Test", version: "1" }, ...body },
  });
  return res;
}

function sessionHeaders(session) {
  return { authorization: `Bearer ${session.sessionToken}`, "x-widgetizer-session": session.sessionId };
}

function call(session, tool, body) {
  return json(`${bridge.url}${BRIDGE_BASE}/call/${tool}`, { method: "POST", headers: sessionHeaders(session), body });
}

describe("assistant bridge", () => {
  it("answers hello with only its identity", async () => {
    bridge = await startBridge();
    const { status, data } = await json(`${bridge.url}${BRIDGE_BASE}/hello`);
    expect(status).toBe(200);
    expect(Object.keys(data).sort()).toEqual(["app", "bridge", "instanceId"]);
    expect(data.instanceId).toBe(bridge.publisher.record.instanceId);
  });

  it("refuses a session without the current installation token", async () => {
    bridge = await startBridge();
    const res = await json(`${bridge.url}${BRIDGE_BASE}/session`, {
      method: "POST",
      headers: { authorization: "Bearer nope" },
      body: { bridge: BRIDGE_PROTOCOL },
    });
    expect(res.status).toBe(401);
    expect(res.data.error.code).toBe(ERROR_CODES.TOKEN_INVALID);
  });

  it("names which side to update when bridge versions don't overlap", async () => {
    bridge = await startBridge();
    const old = await openSession(bridge, { bridge: { min: 0, max: 0 } });
    expect(old.status).toBe(409);
    expect(old.data.error.message).toMatch(/update the connection/);
    const newer = await openSession(bridge, { bridge: { min: 99, max: 99 } });
    expect(newer.data.error.message).toMatch(/update Widgetizer/);
  });

  it("serves the catalog and runs read tools for the open site", async () => {
    bridge = await startBridge();
    const { data: session } = await openSession();
    const catalog = await json(`${bridge.url}${BRIDGE_BASE}/catalog`, { headers: sessionHeaders(session) });
    expect(catalog.data.tools.map((tool) => tool.name)).toContain("read_page");
    expect(catalog.data.instructions.length).toBeGreaterThan(0);

    const status = await call(session, "widgetizer_status", { requestId: "req-status-1" });
    expect(status.data.structuredContent).toMatchObject({
      appVersion: "9.9.9",
      openSite: { id: "a", name: "Bakery", theme: "arch" },
    });

    const sites = await call(session, "list_sites", { requestId: "req-sites-1" });
    expect(sites.data.structuredContent.sites.map((site) => [site.id, site.isOpen])).toEqual([
      ["a", true],
      ["b", false],
    ]);
  });

  it("rejects unknown arguments with a fixable message", async () => {
    bridge = await startBridge();
    const { data: session } = await openSession();
    const res = await call(session, "list_sites", { requestId: "req-args-1", arguments: { page: 2 } });
    expect(res.data.isError).toBe(true);
    expect(res.data.error.message).toMatch(/Unknown argument\(s\): page/);
  });

  it("requires a request ID and echoes it, so a lost answer can be traced", async () => {
    bridge = await startBridge();
    const { data: session } = await openSession();
    expect((await call(session, "list_sites", {})).status).toBe(400);
    const res = await call(session, "list_sites", { requestId: "trace-me-123" });
    expect(res.data.requestId).toBe("trace-me-123");
  });

  it("ends every session and refuses calls when access is turned off", async () => {
    bridge = await startBridge();
    const { data: session } = await openSession();
    bridge.access.set(false);
    await bridge.assistant.settled();

    const res = await call(session, "list_sites", { requestId: "req-off-1" });
    expect(res.status).toBe(403);
    expect(res.data.error.code).toBe(ERROR_CODES.DISABLED);
    expect(bridge.publisher.record).toBeNull();

    bridge.access.set(true);
    await bridge.assistant.settled();
    const again = await call(session, "list_sites", { requestId: "req-off-2" });
    expect(again.data.error.code).toBe(ERROR_CODES.SESSION_EXPIRED);
  });

  it("issues a fresh token every time access is turned on", async () => {
    bridge = await startBridge();
    const firstToken = bridge.token();
    bridge.access.set(false);
    bridge.access.set(true);
    await bridge.assistant.settled();
    expect(bridge.token()).toBeTruthy();
    expect(bridge.token()).not.toBe(firstToken);
  });

  it("expires a session that stops sending heartbeats", async () => {
    let now = 1_000_000;
    bridge = await startBridge({ assistant: { now: () => now, heartbeatSeconds: 1 } });
    const { data: session } = await openSession();
    now += 2000;
    expect((await json(`${bridge.url}${BRIDGE_BASE}/heartbeat`, { method: "POST", headers: sessionHeaders(session) })).status).toBe(200);
    now += 3001;
    const late = await json(`${bridge.url}${BRIDGE_BASE}/heartbeat`, { method: "POST", headers: sessionHeaders(session) });
    expect(late.data.error.code).toBe(ERROR_CODES.SESSION_EXPIRED);
  });

  it("reports connected clients and real readiness on the control route", async () => {
    bridge = await startBridge();
    await openSession();
    const { data } = await json(`${bridge.url}/api/assistant/status`);
    expect(data).toMatchObject({ enabled: true, ready: true, error: null });
    expect(data.sessions.map((session) => session.client.name)).toEqual(["Test"]);
  });

  it("marks a connected relay older than the one this app ships", async () => {
    bridge = await startBridge();
    await openSession(bridge, { relay: { version: "0.0.1" } });
    const { data } = await json(`${bridge.url}/api/assistant/status`);
    expect(data.relayVersion).toBe(RELAY_VERSION);
    expect(data.sessions.map((session) => session.outdated)).toEqual([true]);
  });

  it("remembers a relay it turned away, until a session connects after it", async () => {
    let now = 1_000_000;
    bridge = await startBridge({ assistant: { now: () => now } });
    await openSession(bridge, { bridge: { min: 0, max: 0 }, relay: { version: "0.0.1" } });
    let { data } = await json(`${bridge.url}/api/assistant/status`);
    expect(data.refusal).toEqual({ update: "connection", relay: { version: "0.0.1" }, client: { name: "Test", version: "1" } });

    now += 1000;
    await openSession();
    ({ data } = await json(`${bridge.url}/api/assistant/status`));
    expect(data.refusal).toBeNull();
  });

  it("stays clear after the updated session ends, and after access is turned off", async () => {
    bridge = await startBridge();
    await openSession(bridge, { bridge: { min: 0, max: 0 } });
    const { data: session } = await openSession();
    await json(`${bridge.url}${BRIDGE_BASE}/session`, { method: "DELETE", headers: sessionHeaders(session) });
    expect((await json(`${bridge.url}/api/assistant/status`)).data.refusal).toBeNull();

    await openSession(bridge, { bridge: { min: 0, max: 0 } });
    bridge.access.set(false);
    await bridge.assistant.settled();
    bridge.access.set(true);
    await bridge.assistant.settled();
    expect((await json(`${bridge.url}/api/assistant/status`)).data.refusal).toBeNull();
  });

  it("doesn't take a malformed handshake for a version mismatch", async () => {
    bridge = await startBridge();
    expect((await openSession(bridge, { bridge: { min: 3, max: 1 } })).status).toBe(409);
    expect((await openSession(bridge, { bridge: null })).status).toBe(409);
    expect((await json(`${bridge.url}/api/assistant/status`)).data.refusal).toBeNull();
  });

  it("forgets a refusal after a while", async () => {
    let now = 1_000_000;
    bridge = await startBridge({ assistant: { now: () => now } });
    await openSession(bridge, { bridge: { min: 99, max: 99 } });
    expect((await json(`${bridge.url}/api/assistant/status`)).data.refusal.update).toBe("app");
    now += 11 * 60 * 1000;
    expect((await json(`${bridge.url}/api/assistant/status`)).data.refusal).toBeNull();
  });

  it("serves connection details without the token", async () => {
    bridge = await startBridge({
      assistant: { connect: { launch: { command: "/relay/node", args: ["/relay/widgetizer-mcp.mjs"] }, extensionPath: null, dataRoot: "/data" } },
    });
    const { data } = await json(`${bridge.url}/api/assistant/connect`);
    expect(data.details).toMatchObject({ command: "/relay/node", args: ["/relay/widgetizer-mcp.mjs"] });
    expect(data.dataRoot).toBe("/data");
    expect(data.extension).toBeNull();
    expect(JSON.stringify(data)).not.toContain(bridge.token());
    expect((await fetch(`${bridge.url}/api/assistant/extension`)).status).toBe(404);
  });

  it("hands out the Claude extension file", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "wz-mcpb-"));
    const file = path.join(dir, "widgetizer.mcpb");
    writeFileSync(file, "zip bytes");
    bridge = await startBridge({ assistant: { connect: { launch: null, extensionPath: file } } });
    const { data } = await json(`${bridge.url}/api/assistant/connect`);
    expect(data.details).toBeNull();
    expect(data.extension).toEqual({ version: RELAY_VERSION, download: "/api/assistant/extension", needsDataRoot: false });
    const res = await fetch(`${bridge.url}/api/assistant/extension`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain("widgetizer.mcpb");
    expect(await res.text()).toBe("zip bytes");
    rmSync(dir, { recursive: true, force: true });
  });

  it("reports a failed publication instead of claiming to be ready", async () => {
    bridge = await startBridge({
      publisher: {
        publish: async () => {
          throw new Error("disk full");
        },
        unpublish: async () => {},
      },
    });
    const { data } = await json(`${bridge.url}/api/assistant/status`);
    expect(data).toMatchObject({ enabled: true, ready: false, error: "disk full" });
  });

  it("withdraws a publication that finishes after access was turned off", async () => {
    let release;
    const publisher = {
      record: null,
      publish: (record) =>
        new Promise((resolve) => {
          release = () => {
            publisher.record = record;
            resolve();
          };
        }),
      unpublish: async (instanceId) => {
        if (publisher.record?.instanceId === instanceId) publisher.record = null;
      },
    };
    const access = createAccessSource(false);
    bridge = await startBridge({ access, publisher });
    access.set(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    access.set(false);
    release();
    await bridge.assistant.settled();
    expect(publisher.record).toBeNull();
  });

  it("refuses an answer about a site the user switched away from mid-read", async () => {
    let calls = 0;
    const site = createSite({ open: () => (calls++ === 0 ? "a" : "b") });
    bridge = await startBridge({
      site,
      assistant: {
        tools: [
          {
            name: "read",
            description: "",
            inputSchema: { type: "object", properties: {} },
            run: async (ctx) => {
              await ctx.openSite();
              return { data: { ok: true } };
            },
          },
        ],
      },
    });
    const { data: session } = await openSession();
    const res = await call(session, "read", { requestId: "switch-1234" });
    expect(res.data.isError).toBe(true);
    expect(res.data.error.code).toBe("SITE_CHANGED");
  });

  it("says when no site is open", async () => {
    bridge = await startBridge({ site: createSite({ open: () => null }) });
    const { data: session } = await openSession();
    const res = await call(session, "read_page", { requestId: "no-site-1234", arguments: { page: "index" } });
    expect(res.data.error).toMatchObject({ code: "NO_OPEN_SITE" });
  });

  it("returns images beside the result, within limits", async () => {
    const big = "A".repeat(2 * 1024 * 1024);
    bridge = await startBridge({
      assistant: {
        tools: [
          {
            name: "pictures",
            description: "",
            inputSchema: { type: "object", properties: {} },
            run: async () => ({
              data: { ok: true },
              images: [
                { data: "aGk=", mimeType: "image/png", mediaId: "m1", label: "small" },
                { data: big, mimeType: "image/png", mediaId: "m2" },
              ],
            }),
          },
        ],
      },
    });
    const { data: session } = await openSession();
    const res = await call(session, "pictures", { requestId: "pictures-1234" });
    expect(res.data.structuredContent).toEqual({ ok: true });
    expect(res.data.images).toEqual([{ data: "aGk=", mimeType: "image/png", mediaId: "m1", label: "small" }]);
  });

  it("splits any result still too large into parts that join back exactly", async () => {
    let version = 0;
    const bigResult = () => ({ version, rows: Array.from({ length: 3000 }, (_, i) => ({ i, text: "z".repeat(40) })) });
    bridge = await startBridge({
      assistant: {
        tools: [
          { name: "big", description: "", inputSchema: { type: "object", properties: {} }, run: async () => ({ data: bigResult() }) },
        ],
      },
    });
    const { data: session } = await openSession();
    const first = (await call(session, "big", { requestId: "split-0001" })).data.structuredContent;
    expect(first).toMatchObject({ split: true, resultPart: 1 });
    const expected = bigResult();
    version += 1;
    let json = first.json;
    for (let part = 2; part <= first.resultParts; part += 1) {
      const next = await call(session, "big", {
        requestId: `split-000${part}`,
        arguments: { resultId: first.resultId, resultPart: part },
      });
      json += next.data.structuredContent.json;
    }
    expect(JSON.parse(json)).toEqual(expected);

    const tooFar = await call(session, "big", { requestId: "split-0099", arguments: { resultId: first.resultId, resultPart: 99 } });
    expect(tooFar.data.error.message).toMatch(/resultPart must be at most/);
    const unknown = await call(session, "big", {
      requestId: "split-0098",
      arguments: { resultId: "00000000-0000-0000-0000-000000000000", resultPart: 2 },
    });
    expect(unknown.data.error.message).toMatch(/no longer available/);
  });

  it("rejects arguments that aren't an object", async () => {
    bridge = await startBridge();
    const { data: session } = await openSession();
    const res = await call(session, "list_sites", { requestId: "array-args-1", arguments: [1] });
    expect(res.data.error.message).toBe("Arguments must be an object.");
  });
});
