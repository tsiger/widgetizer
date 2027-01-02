/**
 * Very long lists and deeply nested data in one request, through the real app.
 *
 * The time limits are far above what the work takes and far below what it took when
 * each entry was compared with, or searched for among, all the others.
 *
 * Run with: node --test packages/builder-server/src/tests/longLists.test.js
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "fs-extra";
import path from "node:path";
import os from "node:os";

const TEST_ROOT = path.join(os.tmpdir(), `widgetizer-long-lists-${Date.now()}`);
process.env.DATA_ROOT = path.join(TEST_ROOT, "data");
process.env.THEMES_ROOT = path.join(TEST_ROOT, "themes");
process.env.NODE_ENV = "test";

const original = { warn: console.warn, error: console.error, log: console.log };
console.warn = console.error = console.log = () => {};

const { DATA_DIR, getProjectDir } = await import("../config.js");
const { createEditorApp } = await import("../createApp.js");
const { closeDb, getDb } = await import("../db/index.js");
const projectRepo = await import("../db/repositories/projectRepository.js");
const mediaRepo = await import("../db/repositories/mediaRepository.js");
const { isValidLanguageCode } = await import("@widgetizer/core/languages");
const local = await import("@widgetizer/adapters-local");

const dir = getProjectDir("long");
const THEME_FILE = {
  name: "T", version: "1.0.0", settings: { global: { custom: [{ id: "script", type: "code", label: "Script" }] } },
};
const LETTERS = [..."abcdefghijklmnopqrstuvwxyz"];
const list = (length, entry) => Array.from({ length }, (_, i) => entry(i));
const readJson = (file) => fs.readJson(path.join(dir, file));
/** `value` inside `levels` lists. */
const nested = (levels, value) => list(levels, () => 0).reduce((inner) => [inner], value);

let server;
let base;

async function send(method, url, body) {
  const started = performance.now();
  const response = await fetch(`${base}${url}`, {
    method,
    headers: { "content-type": "application/json", "x-project-id": "long-uuid" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: response.status, json: await response.json(), took: performance.now() - started };
}

before(async () => {
  await fs.outputJson(path.join(process.env.THEMES_ROOT, "t", "theme.json"), { name: "T", version: "1.0.0" });
  await projectRepo.writeProjectsData({
    projects: [{ id: "long-uuid", folderName: "long", name: "Long", theme: "t", created: new Date().toISOString() }],
    activeProjectId: "long-uuid",
  });
  await fs.outputJson(path.join(dir, "theme.json"), THEME_FILE);
  await fs.outputJson(path.join(dir, "pages/about.json"), { id: "about", uuid: "u", slug: "about", name: "About", widgets: {} });
  await fs.outputJson(path.join(dir, "menus/main.json"), { id: "main", uuid: "m", name: "Main", items: [] });
  await fs.outputJson(path.join(dir, "collection-types/news/schema.json"), {
    type: "news", schemaVersion: 1, displayName: "News", displayNamePlural: "News", hasItemPages: true, slugPrefix: "news",
    defaultSort: "manual", settings: [{ type: "text", id: "title", label: "Title", usedAsTitle: true }],
  });
  for (const slug of ["one", "two", "three"]) {
    await fs.outputJson(path.join(dir, `collections/news/${slug}.json`), { id: slug, uuid: slug, slug, settings: { title: slug } });
  }
  const db = getDb();
  const app = await createEditorApp({
    adapters: {
      scopeResolver: new local.LocalScopeResolver(db),
      previewScopeResolver: new local.LocalPreviewScopeResolver(db),
      storage: new local.LocalStorageAdapter({ dataRoot: DATA_DIR }),
      assetStorage: new local.LocalAssetStorageAdapter({ dataRoot: DATA_DIR }),
      publish: new local.LocalPublishAdapter({ dataRoot: DATA_DIR, db }),
      limits: new local.LocalLimitsAdapter(db),
    },
  });
  await new Promise((resolve) => (server = app.listen(0, "127.0.0.1", resolve)));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  Object.assign(console, original);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  await fs.remove(TEST_ROOT);
});

describe("a very long list in one request", () => {
  const lists = {
    pages: ["/api/pages/bulk-delete", "pageIds"],
    "collection items": ["/api/collections/news/bulk-delete", "itemSlugs"],
    "an item order": ["/api/collections/news/reorder", "order"],
  };

  for (const [name, [url, field]] of Object.entries(lists)) {
    it(`of ${name} with wrong entries is refused at once, with one error`, async () => {
      const res = await send("POST", url, { [field]: list(40_000, () => "../x") });
      assert.equal(res.status, 400);
      assert.equal(res.json.errors.length, 1);
      assert.match(res.json.errors[0].msg, new RegExp(`${field} must`));
      assert.ok(res.took < 2000, `took ${Math.round(res.took)} ms`);
    });
  }

  for (const [name, [url, field]] of Object.entries(lists).slice(0, 2)) {
    it(`of ${name} to delete may hold 10,000, and more is refused`, async () => {
      const most = await send("POST", url, { [field]: list(10_000, (i) => `none-${i}`) });
      assert.notEqual(most.json.errors?.length, 1);
      const over = await send("POST", url, { [field]: list(10_001, (i) => `none-${i}`) });
      assert.equal(over.status, 400);
      assert.match(over.json.errors[0].msg, /at most 10,000/);
    });
  }

  it("of an item order keeps each existing item once", async () => {
    const order = ["two", ...list(200_000, (i) => `none-${i}`), "one", "two"];
    const res = await send("POST", "/api/collections/news/reorder", { order });
    assert.equal(res.status, 200);
    assert.ok(res.took < 3000, `took ${Math.round(res.took)} ms`);
    assert.deepEqual((await readJson("collections/news/_order.json")).order, ["two", "one"]);
  });

  it("of languages is answered at once", async () => {
    const languages = LETTERS.flatMap((a) => LETTERS.flatMap((b) => LETTERS.flatMap((c) => LETTERS.map((d) => `${a}${b}-${c}${d}`))));
    const res = await send("PUT", "/api/projects/long-uuid", { name: "Long", languages: languages.filter(isValidLanguageCode).slice(0, 100_000) });
    assert.equal(res.status, 400);
    assert.match(res.json.error, /one at a time/);
    assert.ok(res.took < 2000, `took ${Math.round(res.took)} ms`);
  });

  it("of images is answered at once", async () => {
    mediaRepo.writeMediaData("long-uuid", {
      files: list(15_000, (i) => ({ id: `m${i}`, filename: `${i}.jpg`, path: `/uploads/images/${i}.jpg`, type: "image/jpeg", sizes: {} })),
    });
    const res = await send("POST", "/api/media/bulk-delete", { fileIds: list(150_000, (i) => `none-${i}`) });
    assert.equal(res.status, 404);
    assert.ok(res.took < 2000, `took ${Math.round(res.took)} ms`);
  });
});

describe("deeply nested data", () => {
  const page = (value) => ({
    id: "about", slug: "about", name: "About", widgetsOrder: ["w"], widgets: { w: { type: "x", settings: { value } } },
  });

  it("is refused, and says why", async () => {
    const before = await readJson("pages/about.json");
    const requests = [
      ["POST", "/api/pages/about/content", page(nested(200, 1))],
      ["PUT", "/api/collections/news/one", { settings: { title: nested(200, 1) } }],
      ["POST", "/api/preview/global-widgets/header", { type: "header", settings: { value: nested(200, 1) } }],
      ["POST", "/api/pages/about/content", `{"a":${"[".repeat(500_000)}${"]".repeat(500_000)}}`],
    ];
    for (const [method, url, body] of requests) {
      const res = await send(method, url, body);
      assert.equal(res.status, 400, url);
      assert.equal(res.json.code, "DATA_TOO_NESTED");
      assert.match(res.json.message, /nested too deeply/);
    }
    assert.deepEqual(await readJson("pages/about.json"), before);
  });

  it("is taken at the deepest a menu may go", async () => {
    const items = list(32, () => 0).reduce((children) => [{ id: "x", label: "X", link: "#", items: children }], []);
    const res = await send("PUT", "/api/menus/main", { id: "main", name: "Main", items });
    assert.equal(res.status, 200, JSON.stringify(res.json).slice(0, 200));
  });

  for (const length of [1_000_000, 200_000]) {
    it(`doesn't grow into a huge file, with ${length.toLocaleString("en")} entries`, async () => {
      const value = nested(80, list(length, () => 1));
      assert.equal((await send("POST", "/api/pages/about/content", page(value))).status, 200);
      await fs.outputJson(path.join(dir, "theme.json"), THEME_FILE);
      const patch = { changes: [{ group: "custom", id: "script", value }] };
      assert.equal((await send("PATCH", "/api/themes/project/long-uuid", patch)).status, 200);
      for (const file of ["pages/about.json", "theme.json"]) {
        const { size } = await fs.stat(path.join(dir, file));
        assert.ok(size < 3 * 1024 * 1024, `${file} has ${Math.round(size / 1024 / 1024)} MB`);
      }
      assert.deepEqual((await readJson("pages/about.json")).widgets.w.settings.value, value);
    });
  }

  it("leaves an ordinary page indented", async () => {
    assert.equal((await send("POST", "/api/pages/about/content", page("Hello"))).status, 200);
    assert.match(await fs.readFile(path.join(dir, "pages/about.json"), "utf8"), /^\{\n {2}"/);
  });
});
