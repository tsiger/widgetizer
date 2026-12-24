/**
 * End-to-end regression test for export-scoped render-context caching (#298):
 * `generateSite` loads media metadata, preprocesses theme settings and reads
 * site strings once across all pages and collection item pages, while keeping
 * root vs. nested depth prefixes isolated.
 *
 * Run with: node --test packages/builder-server/src/tests/generateSiteRenderCache.test.js
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "fs-extra";
import path from "node:path";
import os from "node:os";

const TEST_ROOT = path.join(os.tmpdir(), `widgetizer-generate-cache-test-${Date.now()}`);
process.env.DATA_ROOT = path.join(TEST_ROOT, "data");
process.env.THEMES_ROOT = path.join(TEST_ROOT, "themes");
process.env.NODE_ENV = "test";

const { generateSite } = await import("../services/generateSite.js");
const { preprocessThemeSettings } = await import("../utils/themeHelpers.js");
const { createCollectionReader } = await import("../services/collectionService.js");
const { LocalStorageAdapter } = await import("@widgetizer/adapters-local");

const PROJECT_ID = "proj-generate-cache";
const FOLDER_NAME = "site-cache";
const PROJECT_DIR = path.join(TEST_ROOT, "data", "projects", FOLDER_NAME);
const CORE_WIDGETS_DIR = path.join(TEST_ROOT, "core-widgets");
const CORE_SNIPPETS_DIR = path.join(TEST_ROOT, "core-snippets");

const storage = new LocalStorageAdapter({ dataRoot: path.join(TEST_ROOT, "data") });
const scope = { actor: "local", projectId: PROJECT_ID, folderName: FOLDER_NAME };

const projectData = {
  id: PROJECT_ID,
  name: "Cache Test Site",
  folderName: FOLDER_NAME,
  siteTitle: "Cache Test",
  siteUrl: "",
  cleanUrls: false,
  defaultLanguage: "en",
  languages: [],
};

const rawTheme = {
  settings: {
    global: {
      nav: [{ id: "cta", type: "link", value: { pageUuid: "uuid-about", href: "old.html", text: "About" } }],
    },
  },
};

function makeDeps(overrides = {}) {
  const counts = { getMediaFiles: 0, preprocessThemeSettings: 0, loadSiteStrings: 0 };
  const collectionSnapshot = new Map();
  const reader = createCollectionReader({ storage, scope, snapshot: collectionSnapshot, defaultLanguage: "en" });
  const deps = {
    projectId: PROJECT_ID,
    projectDir: PROJECT_DIR,
    coreWidgetsDir: CORE_WIDGETS_DIR,
    coreSnippetsDir: CORE_SNIPPETS_DIR,
    getProjectData: () => projectData,
    getMediaFiles: async () => {
      counts.getMediaFiles += 1;
      return {
        files: [
          {
            filename: "hero.jpg",
            path: "/uploads/images/hero.jpg",
            sizes: { large: { path: "/uploads/images/hero-large.jpg", width: 1200 } },
          },
        ],
      };
    },
    loadSiteStrings: async () => {
      counts.loadSiteStrings += 1;
      return { en: { greeting: "Hello" } };
    },
    listPages: async () => [],
    sanitizeWidgetData: () => {},
    preprocessThemeSettings: (raw) => {
      counts.preprocessThemeSettings += 1;
      return preprocessThemeSettings(raw);
    },
    buildRuntimeSiteIcons: () => ({}),
    ...overrides,
  };
  return { deps, counts, reader };
}

before(async () => {
  await fs.ensureDir(path.join(PROJECT_DIR, "pages", "global"));
  await fs.ensureDir(path.join(PROJECT_DIR, "widgets", "card"));
  await fs.ensureDir(path.join(PROJECT_DIR, "widgets", "global", "header"));
  await fs.ensureDir(path.join(PROJECT_DIR, "snippets"));
  await fs.ensureDir(path.join(PROJECT_DIR, "assets"));
  await fs.ensureDir(path.join(PROJECT_DIR, "collection-types", "blog"));
  await fs.ensureDir(path.join(PROJECT_DIR, "collections", "blog"));
  await fs.ensureDir(CORE_WIDGETS_DIR);
  await fs.ensureDir(CORE_SNIPPETS_DIR);

  await fs.writeJson(path.join(PROJECT_DIR, "theme.json"), rawTheme);
  await fs.writeJson(path.join(PROJECT_DIR, "assets", "icons.json"), {
    groups: { UI: { star: "STAR" } },
  });
  await fs.writeFile(
    path.join(PROJECT_DIR, "layout.liquid"),
    '<!doctype html><html><body data-cta="{{ theme.nav.cta.href }}" data-icon="{{ icons.star | raw }}">{{ header | raw }}{{ main_content | raw }}</body></html>',
  );
  await fs.writeJson(path.join(PROJECT_DIR, "widgets", "global", "header", "schema.json"), {
    type: "header",
    settings: [],
  });
  await fs.writeFile(
    path.join(PROJECT_DIR, "widgets", "global", "header", "widget.liquid"),
    '<header data-img="{{ imagePath }}/hero.jpg"></header>',
  );
  await fs.writeJson(path.join(PROJECT_DIR, "widgets", "card", "schema.json"), {
    type: "card",
    settings: [{ id: "body", type: "richtext", default: "" }],
  });
  await fs.writeFile(
    path.join(PROJECT_DIR, "widgets", "card", "widget.liquid"),
    '<section data-media="{{ mediaFiles[\'hero.jpg\'].filename }}">{{ widget.settings.body | raw }}</section>',
  );
  await fs.writeJson(path.join(PROJECT_DIR, "pages", "global", "header.json"), { type: "header", settings: {} });

  const makePage = (id, uuid, name) => ({
    id,
    slug: id,
    uuid,
    name,
    widgetsOrder: ["c1", "c2", "c3"],
    widgets: {
      c1: { type: "card", settings: { body: '<img src="/uploads/images/hero.jpg" alt="Hero">' } },
      c2: { type: "card", settings: { body: "<p>Second</p>" } },
      c3: { type: "card", settings: { body: "<p>Third</p>" } },
    },
  });
  await fs.writeJson(path.join(PROJECT_DIR, "pages", "index.json"), makePage("index", "uuid-index", "Home"));
  await fs.writeJson(path.join(PROJECT_DIR, "pages", "about.json"), makePage("about", "uuid-about", "About"));

  await fs.writeJson(path.join(PROJECT_DIR, "collection-types", "blog", "schema.json"), {
    type: "blog",
    slugPrefix: "blog",
    hasItemPages: true,
    settings: [
      { id: "title", type: "text", usedAsTitle: true },
      { id: "body", type: "richtext", allow_images: true },
    ],
  });
  await fs.writeFile(
    path.join(PROJECT_DIR, "collection-types", "blog", "template.liquid"),
    '<article data-item-cta="{{ theme.nav.cta.href }}">{{ item.settings.body | raw }}</article>',
  );
  for (const slug of ["first", "second"]) {
    await fs.writeJson(path.join(PROJECT_DIR, "collections", "blog", `${slug}.json`), {
      id: `blog-${slug}`,
      uuid: `uuid-${slug}`,
      slug,
      settings: { title: slug, body: '<img src="/uploads/images/hero.jpg" alt="Post">' },
    });
  }
});

after(() => fs.remove(TEST_ROOT));

describe("generateSite — export-scoped render context caching (#298)", () => {
  it("loads media, theme settings and site strings once across pages and nested item pages", async () => {
    const { deps, counts, reader } = makeDeps();
    const outputs = new Map();

    for await (const entry of generateSite(deps, {
      projectData,
      appVersion: "test",
      assetVersion: "test",
      refuse: (code) => new Error(code),
      collections: { storage, scope, reader },
      scope,
      formatPages: false,
      generateIcons: false,
    })) {
      if (entry.content !== undefined) outputs.set(entry.path, entry.content);
    }

    assert.equal(counts.getMediaFiles, 1, "getMediaFiles runs once for the whole export");
    assert.equal(counts.preprocessThemeSettings, 1, "preprocessThemeSettings runs once for the whole export");
    assert.equal(counts.loadSiteStrings, 1, "loadSiteStrings runs once for the whole export");

    const indexHtml = outputs.get("index.html");
    const postHtml = outputs.get("blog/first.html");
    assert.ok(indexHtml.includes('data-cta="about.html"'));
    assert.ok(indexHtml.includes('src="assets/images/hero-large.jpg"'));
    assert.ok(indexHtml.includes('data-icon="STAR"'));
    assert.ok(postHtml.includes('data-cta="../about.html"'));
    assert.ok(postHtml.includes('data-item-cta="../about.html"'));
    assert.ok(postHtml.includes('src="../assets/images/hero-large.jpg"'));
  });

  it("does not retry a failing getMediaFiles on every widget during export", async () => {
    let calls = 0;
    const { deps, reader } = makeDeps({
      getMediaFiles: async () => {
        calls += 1;
        throw new Error("db unavailable");
      },
    });
    const outputs = new Map();

    for await (const entry of generateSite(deps, {
      projectData,
      appVersion: "test",
      assetVersion: "test",
      refuse: (code) => new Error(code),
      collections: { storage, scope, reader },
      scope,
      formatPages: false,
      generateIcons: false,
    })) {
      if (entry.content !== undefined) outputs.set(entry.path, entry.content);
    }

    assert.equal(calls, 1, "failed media read is not repeated per widget");
    assert.ok(outputs.get("index.html").includes('src="assets/images/hero.jpg"'));
    assert.ok(outputs.get("blog/first.html").includes('src="../assets/images/hero.jpg"'));
  });

  it("uses fresh media and theme snapshots on a subsequent export", async () => {
    const first = makeDeps();
    const firstOutputs = new Map();
    for await (const entry of generateSite(first.deps, {
      projectData,
      appVersion: "test",
      assetVersion: "test-1",
      refuse: (code) => new Error(code),
      collections: { storage, scope, reader: first.reader },
      scope,
      formatPages: false,
      generateIcons: false,
    })) {
      if (entry.content !== undefined) firstOutputs.set(entry.path, entry.content);
    }

    const second = makeDeps({
      getMediaFiles: async () => ({
        files: [
          {
            filename: "hero.jpg",
            path: "/uploads/images/hero.jpg",
            sizes: { large: { path: "/uploads/images/hero-v2-large.jpg", width: 1200 } },
          },
        ],
      }),
    });
    const updatedTheme = {
      settings: {
        global: {
          nav: [{ id: "cta", type: "link", value: { href: "https://example.com/new", text: "New" } }],
        },
      },
    };
    const secondOutputs = new Map();
    for await (const entry of generateSite(second.deps, {
      projectData,
      appVersion: "test",
      assetVersion: "test-2",
      refuse: (code) => new Error(code),
      collections: { storage, scope, reader: second.reader },
      scope,
      readTheme: async () => updatedTheme,
      formatPages: false,
      generateIcons: false,
    })) {
      if (entry.content !== undefined) secondOutputs.set(entry.path, entry.content);
    }

    assert.ok(firstOutputs.get("index.html").includes('data-cta="about.html"'));
    assert.ok(firstOutputs.get("index.html").includes('src="assets/images/hero-large.jpg"'));
    assert.ok(secondOutputs.get("index.html").includes('data-cta="https://example.com/new"'));
    assert.ok(secondOutputs.get("index.html").includes('src="assets/images/hero-v2-large.jpg"'));
  });
});
