/**
 * Project Export Test Suite
 *
 * Tests the export pipeline: versioned exports with sitemap, robots.txt,
 * rendered pages (HTML via renderPageLayout), selective media copying,
 * widget asset copying, manifest.json, ZIP downloads, export history
 * management, cleanup, and individual version deletion.
 *
 * Also covers getExportFiles (entry file detection with path-traversal guard),
 * downloadExport (ZIP streaming via archiver), getExportHistory, deleteExport,
 * and cleanupProjectExports.
 *
 * Uses a realistic isolated project with layout.liquid, a core widget,
 * theme settings, pages (including noindex), media, and global widgets.
 *
 * Run with: node --test server/tests/export.test.js
 */

import { describe, it, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "fs-extra";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";

// ============================================================================
// Isolated test environment
// ============================================================================

const TEST_ROOT = path.join(os.tmpdir(), `widgetizer-export-test-${Date.now()}`);
const TEST_DATA_DIR = path.join(TEST_ROOT, "data");
const TEST_THEMES_DIR = path.join(TEST_ROOT, "themes");

process.env.DATA_ROOT = TEST_DATA_DIR;
process.env.THEMES_ROOT = TEST_THEMES_DIR;
process.env.CORE_WIDGETS_DIR = path.join(TEST_ROOT, "core-widgets");
process.env.NODE_ENV = "test";

// Silence noisy console output from production code during tests.
// Test failures still show — only console.log/warn/error from the
// export controller and rendering service are suppressed.
const _origLog = console.log;
const _origWarn = console.warn;
const _origError = console.error;
console.log = () => {};
console.warn = () => {};
console.error = () => {};

// Must import config AFTER setting env vars
const {
  getProjectDir,
  getProjectPagesDir,
  getProjectMenusDir,
  getProjectThemeJsonPath,
  getPublishDir,
  CORE_WIDGETS_DIR,
} = await import("../config.js");

const projectRepo = await import("../db/repositories/projectRepository.js");
const { writeMediaFile } = await import("../controllers/mediaController.js");
const {
  exportProject,
  cleanupProjectExports,
  getExportFiles,
  downloadExport,
  getExportHistory,
  deleteExport,
  isExportableEntry,
} = await import("../controllers/exportController.js");
const { closeDb } = await import("../db/index.js");
const exportRepo = await import("../db/repositories/exportRepository.js");

// ============================================================================
// Test constants
// ============================================================================

const PROJECT_ID = "export-test-uuid";
const PROJECT_FOLDER = "export-test-project";
const SITE_URL = "https://mysite.example.com";

// PUBLISH_DIR
const PUBLISH_DIR = getPublishDir();

// ============================================================================
// Global teardown
// ============================================================================

after(async () => {
  // Restore console so other test suites or post-run output works normally
  console.log = _origLog;
  console.warn = _origWarn;
  console.error = _origError;

  closeDb();
  await fs.remove(TEST_ROOT);
  // Also clean up any publish dirs we created
  // (PUBLISH_DIR is under TEST_DATA_DIR which is under TEST_ROOT, so already handled)
});

// ============================================================================
// Mock helpers
// ============================================================================

function mockReq({ params = {}, body = {}, file = null, scope } = {}) {
  return {
    params,
    body,
    file,
    // exportProject/getExportHistory/deleteExport read the active project from
    // req.scope (set by resolveActiveProject in real routes); derive it from
    // params here so these direct-controller tests exercise the same path.
    // folderName mirrors what resolveActiveProject sets, so the export serve/
    // download handlers bind exportDir to it.
    scope: scope ?? { projectId: params.projectId, folderName: PROJECT_FOLDER },
    app: { locals: {} },
    [Symbol.for("express-validator#contexts")]: [],
  };
}

function mockRes() {
  const res = {
    _status: 200,
    _json: null,
    _headers: {},
    _piped: null,
    _ended: false,
    headersSent: false,
    status(code) {
      res._status = code;
      return res;
    },
    json(data) {
      res._json = data;
      res.headersSent = true;
      return res;
    },
    setHeader(key, val) {
      res._headers[key] = val;
      return res;
    },
    // Minimal writable stream for archiver pipe
    write(chunk) {
      if (!res._chunks) res._chunks = [];
      res._chunks.push(chunk);
    },
    end() {
      res._ended = true;
    },
    on() {
      return res;
    },
  };
  return res;
}

async function callController(fn, { params, body, file, scope } = {}) {
  const req = mockReq({ params, body, file, scope });
  const res = mockRes();
  await fn(req, res);
  return res;
}

// ============================================================================
// Helpers to read export artefacts
// ============================================================================

function readExportHistory(projectId) {
  return exportRepo.getExports(projectId);
}

function getLatestExportDir() {
  const exports = exportRepo.getExports(PROJECT_ID);
  if (exports.length === 0) return null;
  const dir = exports[0].outputDir;
  if (!dir) return null;
  // outputDir is now stored as a relative name; resolve against PUBLISH_DIR
  return path.isAbsolute(dir) ? dir : path.join(PUBLISH_DIR, dir);
}

// ============================================================================
// Global setup
// ============================================================================

before(async () => {
  // Keep test-only widgets out of the catalog read by concurrent theme checks.
  await fs.copy(fileURLToPath(new URL("../../../core/src/widgets/", import.meta.url)), CORE_WIDGETS_DIR);
  // -----------------------------------------------------------
  // 1. Seed test project in the DB
  // -----------------------------------------------------------
  await projectRepo.writeProjectsData(
    {
      projects: [
        {
          id: PROJECT_ID,
          folderName: PROJECT_FOLDER,
          name: "Export Test Project",
          siteTitle: "Export Test Site",
          theme: "__export_test_theme__",
          themeVersion: "1.0.0",
          siteUrl: SITE_URL,
          created: new Date().toISOString(),
          updated: new Date().toISOString(),
        },
      ],
      activeProjectId: PROJECT_ID,
    },
  );

  // -----------------------------------------------------------
  // 2. Project directory tree
  // -----------------------------------------------------------
  const projectDir = getProjectDir(PROJECT_FOLDER);
  const pagesDir = getProjectPagesDir(PROJECT_FOLDER);
  const menusDir = getProjectMenusDir(PROJECT_FOLDER);

  await fs.ensureDir(projectDir);
  await fs.ensureDir(pagesDir);
  await fs.ensureDir(path.join(pagesDir, "global"));
  await fs.ensureDir(menusDir);
  await fs.ensureDir(path.join(projectDir, "snippets"));
  await fs.ensureDir(path.join(projectDir, "widgets"));
  await fs.ensureDir(path.join(projectDir, "assets", "css"));
  await fs.ensureDir(path.join(projectDir, "assets", "js"));

  // -----------------------------------------------------------
  // 3. Theme.json (project-level)
  // -----------------------------------------------------------
  const themeJsonPath = getProjectThemeJsonPath(PROJECT_FOLDER);
  await fs.outputFile(
    themeJsonPath,
    JSON.stringify(
      {
        settings: {
          global: {
            branding: [
              { id: "favicon", value: "/uploads/images/site-icon.svg", default: "" },
            ],
            colors: [
              { id: "primary_color", value: "#0066cc", default: "#000000" },
              { id: "body_bg", value: "#ffffff", default: "#ffffff" },
            ],
          },
        },
      },
      null,
      2,
    ),
  );

  // -----------------------------------------------------------
  // 4. Layout template
  // -----------------------------------------------------------
  const layoutPath = path.join(projectDir, "layout.liquid");
  await fs.writeFile(
    layoutPath,
    `<!DOCTYPE html>
<html lang="{{ page.language | default: 'en' }}">
<head>
  <meta charset="UTF-8">
  <title>{{ page.seo.title }}</title>
  {% if site_icons.primaryIconHref != blank %}<link rel="icon" href="{{ site_icons.primaryIconHref }}" {% if site_icons.primaryIconType != blank %}type="{{ site_icons.primaryIconType }}"{% endif %}{% if site_icons.primaryIconSizes != blank %} sizes="{{ site_icons.primaryIconSizes }}"{% endif %}>{% endif %}
  {% if site_icons.legacyIconHref != blank and site_icons.legacyIconHref != site_icons.primaryIconHref %}<link rel="icon" href="{{ site_icons.legacyIconHref }}" type="image/png" sizes="32x32">{% endif %}
  {% if site_icons.serpIconHref != blank %}<link rel="icon" href="{{ site_icons.serpIconHref }}" type="image/png" sizes="192x192">{% endif %}
  {% if site_icons.appleTouchIconHref != blank %}<link rel="apple-touch-icon" href="{{ site_icons.appleTouchIconHref }}" sizes="180x180">{% endif %}
  {% if site_icons.manifestHref != blank %}<link rel="manifest" href="{{ site_icons.manifestHref }}">{% endif %}
  {% seo %}
  {% header_assets %}
</head>
<body class="{{ body_class }}">
  {{ header | raw }}
  <main>{{ main_content | raw }}</main>
  {{ footer | raw }}
  {% footer_assets %}
</body>
</html>`,
  );

  // -----------------------------------------------------------
  // 5. Core spacer widget (reuse real widget)
  // -----------------------------------------------------------
  // The rendering service looks for core widgets in CORE_WIDGETS_DIR.
  // Make sure the core-spacer template and schema exist there.
  const coreSpacerDir = path.join(CORE_WIDGETS_DIR, "core-spacer");
  if (!(await fs.pathExists(coreSpacerDir))) {
    await fs.ensureDir(coreSpacerDir);
    await fs.writeFile(
      path.join(coreSpacerDir, "schema.json"),
      JSON.stringify(
        {
          type: "core-spacer",
          displayName: "Spacer",
          settings: [{ type: "range", id: "height", label: "Height", default: 40 }],
        },
        null,
        2,
      ),
    );
    await fs.writeFile(
      path.join(coreSpacerDir, "widget.liquid"),
      `<div class="core-spacer" style="height:{{ widget.settings.height }}px"></div>`,
    );
  }

  // A minimal link widget that renders an <a> tag — used to test export path rewriting.
  const coreLinkDir = path.join(CORE_WIDGETS_DIR, "core-link");
  if (!(await fs.pathExists(coreLinkDir))) {
    await fs.ensureDir(coreLinkDir);
    await fs.writeFile(
      path.join(coreLinkDir, "schema.json"),
      JSON.stringify({
        type: "core-link",
        displayName: "Link",
        settings: [
          { type: "text", id: "href", label: "URL", default: "#" },
          { type: "text", id: "text", label: "Text", default: "Link" },
        ],
      }),
    );
    await fs.writeFile(
      path.join(coreLinkDir, "widget.liquid"),
      `<a href="{{ widget.settings.href }}">{{ widget.settings.text }}</a>`,
    );
  }

  // -----------------------------------------------------------
  // 6. Pages
  // -----------------------------------------------------------

  // a) index page — the homepage (required for export)
  await fs.writeFile(
    path.join(pagesDir, "index.json"),
    JSON.stringify(
      {
        name: "Home",
        slug: "index",
        uuid: "page-uuid-index",
        seo: {
          title: "Home | Export Test",
          description: "The homepage",
          og_image: "/uploads/images/hero.jpg",
        },
        widgets: {
          "spacer-1": {
            type: "core-spacer",
            settings: { height: 60 },
          },
          "slider-1": {
            type: "hero-slider",
            settings: {},
          },
          "link-1": {
            type: "core-link",
            settings: {
              href: "/uploads/files/brochure.pdf",
              text: "Download Brochure",
            },
          },
        },
        widgetsOrder: ["spacer-1", "slider-1", "link-1"],
        created: "2025-01-01T00:00:00.000Z",
        updated: "2025-06-01T00:00:00.000Z",
      },
      null,
      2,
    ),
  );

  // b) about page — a normal page
  await fs.writeFile(
    path.join(pagesDir, "about.json"),
    JSON.stringify(
      {
        name: "About Us",
        slug: "about",
        uuid: "page-uuid-about",
        seo: {
          title: "About Us | Export Test",
          description: "About the company",
        },
        widgets: {},
        widgetsOrder: [],
        created: "2025-02-01T00:00:00.000Z",
        updated: "2025-05-01T00:00:00.000Z",
      },
      null,
      2,
    ),
  );

  // c) hidden page — marked noindex, should be excluded from sitemap
  await fs.writeFile(
    path.join(pagesDir, "hidden.json"),
    JSON.stringify(
      {
        name: "Hidden Page",
        slug: "hidden",
        uuid: "page-uuid-hidden",
        seo: {
          title: "Hidden",
          robots: "noindex, nofollow",
        },
        widgets: {},
        widgetsOrder: [],
        created: "2025-03-01T00:00:00.000Z",
        updated: "2025-04-01T00:00:00.000Z",
      },
      null,
      2,
    ),
  );

  // -----------------------------------------------------------
  // 7. Global widgets (header + footer)
  // -----------------------------------------------------------
  // Their templates, as a theme ships them: a header or footer whose template
  // is missing fails the export.
  for (const name of ["header", "footer"]) {
    const dir = path.join(projectDir, "widgets", "global", name);
    await fs.outputFile(path.join(dir, "schema.json"), JSON.stringify({ type: name, displayName: name, settings: [] }));
    await fs.outputFile(path.join(dir, "widget.liquid"), `<div class="site-${name}"></div>`);
  }
  await fs.writeFile(
    path.join(pagesDir, "global", "header.json"),
    JSON.stringify(
      {
        type: "core-spacer",
        settings: { height: 10 },
      },
      null,
      2,
    ),
  );
  await fs.writeFile(
    path.join(pagesDir, "global", "footer.json"),
    JSON.stringify(
      {
        type: "core-spacer",
        settings: { height: 5 },
      },
      null,
      2,
    ),
  );

  // -----------------------------------------------------------
  // 8. Media files (images)
  // -----------------------------------------------------------
  // Create actual media files on disk
  const uploadsDir = path.join(projectDir, "uploads");
  await fs.ensureDir(path.join(uploadsDir, "images"));

  // Dummy image files
  await fs.writeFile(path.join(uploadsDir, "images", "hero.jpg"), "fake-jpg-data");
  await fs.writeFile(path.join(uploadsDir, "images", "hero-medium.jpg"), "fake-jpg-medium");
  await fs.writeFile(path.join(uploadsDir, "images", "hero-large.jpg"), "fake-jpg-large");
  await fs.writeFile(path.join(uploadsDir, "images", "hero-thumb.jpg"), "fake-jpg-thumb");
  await fs.writeFile(path.join(uploadsDir, "images", "inline.jpg"), "fake-inline-data");
  await fs.writeFile(path.join(uploadsDir, "images", "inline-medium.jpg"), "fake-inline-medium");
  await fs.writeFile(path.join(uploadsDir, "images", "unused.png"), "fake-png-data");

  // Dummy file assets (PDFs)
  await fs.ensureDir(path.join(uploadsDir, "files"));
  await fs.writeFile(path.join(uploadsDir, "files", "brochure.pdf"), "fake-pdf-data");
  await fs.writeFile(path.join(uploadsDir, "files", "unused-doc.pdf"), "fake-unused-pdf");
  await fs.writeFile(
    path.join(uploadsDir, "images", "site-icon.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="#de1877"/><circle cx="256" cy="256" r="128" fill="#ffffff"/></svg>',
  );

  await writeMediaFile(PROJECT_ID, {
    files: [
      {
        id: "img-1",
        filename: "hero.jpg",
        path: "/uploads/images/hero.jpg",
        type: "image/jpeg",
        width: 1920,
        height: 1080,
        usedIn: ["page:index"],
        sizes: {
          thumb: {
            path: "/uploads/images/hero-thumb.jpg",
            width: 150,
            height: 84,
          },
          medium: {
            path: "/uploads/images/hero-medium.jpg",
            width: 1024,
            height: 576,
          },
          large: {
            path: "/uploads/images/hero-large.jpg",
            width: 1600,
            height: 900,
          },
        },
      },
      {
        id: "img-2",
        filename: "inline.jpg",
        path: "/uploads/images/inline.jpg",
        type: "image/jpeg",
        width: 1200,
        height: 800,
        usedIn: ["page:index"],
        sizes: {
          medium: {
            path: "/uploads/images/inline-medium.jpg",
            width: 1024,
            height: 683,
          },
        },
      },
      {
        id: "img-3",
        filename: "unused.png",
        path: "/uploads/images/unused.png",
        type: "image/png",
        width: 500,
        height: 500,
        usedIn: [], // <-- not used anywhere
      },
      {
        id: "img-4",
        filename: "site-icon.svg",
        path: "/uploads/images/site-icon.svg",
        type: "image/svg+xml",
        width: 512,
        height: 512,
        usedIn: [],
      },
      {
        id: "file-1",
        filename: "brochure.pdf",
        path: "/uploads/files/brochure.pdf",
        type: "application/pdf",
        usedIn: ["page:index"], // used on the homepage
      },
      {
        id: "file-2",
        filename: "unused-doc.pdf",
        path: "/uploads/files/unused-doc.pdf",
        type: "application/pdf",
        usedIn: [], // not used anywhere
      },
    ],
  });

  // -----------------------------------------------------------
  // 9. Project assets (CSS/JS)
  // -----------------------------------------------------------
  await fs.writeFile(path.join(projectDir, "assets", "css", "styles.css"), "body { margin: 0; }");
  await fs.writeFile(path.join(projectDir, "assets", "js", "app.js"), "console.log('hello');");
  // System metadata that must be filtered out of the export.
  await fs.writeFile(path.join(projectDir, "assets", ".DS_Store"), "junk");
  await fs.ensureDir(path.join(projectDir, "assets", "__MACOSX"));
  await fs.writeFile(path.join(projectDir, "assets", "__MACOSX", "foo"), "junk");
  // Dot entries: never something to publish.
  await fs.writeFile(path.join(projectDir, "assets", ".hidden-note.txt"), "private");
  await fs.outputFile(path.join(projectDir, "assets", ".git", "config"), "[core]");
  await fs.writeFile(path.join(projectDir, "assets", "css", ".env"), "SECRET=1");
  await fs.outputFile(path.join(projectDir, "assets", ".well-known", "security.txt"), "Contact: x");
  // Render-time icon source — inlined into HTML at render, never fetched by pages.
  await fs.writeFile(path.join(projectDir, "assets", "icons.json"), JSON.stringify({ star: { body: "<svg/>" } }));

  // -----------------------------------------------------------
  // 10. Widget assets (CSS/JS in widgets dir)
  // -----------------------------------------------------------
  // hero-slider is used on the index page and enqueues its assets — they must
  // be copied. audio-player exists in the widgets dir but no page uses it, so
  // its assets must NOT land in the export.
  const widgetAssetsDir = path.join(projectDir, "widgets", "hero-slider");
  await fs.ensureDir(widgetAssetsDir);
  await fs.writeFile(
    path.join(widgetAssetsDir, "schema.json"),
    JSON.stringify({ type: "hero-slider", displayName: "Hero Slider", settings: [] }),
  );
  await fs.writeFile(
    path.join(widgetAssetsDir, "widget.liquid"),
    `{% enqueue_style src: "hero-slider.css" %}
{% enqueue_script src: "hero-slider.js", defer: true %}
{% enqueue_style src: "Hero.CSS?variant=a" %}
<div class="hero-slider">slides</div>`,
  );
  await fs.writeFile(path.join(widgetAssetsDir, "hero-slider.css"), ".hero { display: flex; }");
  // A hidden folder holding a file with the enqueued name: never the one published.
  await fs.outputFile(path.join(widgetAssetsDir, ".backup", "hero-slider.css"), ".hero { display: none; }");
  await fs.writeFile(path.join(widgetAssetsDir, "hero-slider.js"), "// slider init");
  // Uppercase extension + author query: the copier must match on the real
  // filename (any case), ignoring the query the tag emits in the URL.
  await fs.writeFile(path.join(widgetAssetsDir, "Hero.CSS"), ".hero-variant { color: red; }");

  const unusedWidgetDir = path.join(projectDir, "widgets", "audio-player");
  await fs.ensureDir(unusedWidgetDir);
  await fs.writeFile(
    path.join(unusedWidgetDir, "schema.json"),
    JSON.stringify({ type: "audio-player", displayName: "Audio Player", settings: [] }),
  );
  await fs.writeFile(
    path.join(unusedWidgetDir, "widget.liquid"),
    `{% enqueue_style src: "audio-player.css" %}
{% enqueue_script src: "audio-player.js", defer: true %}
<div class="audio-player"></div>`,
  );
  await fs.writeFile(path.join(unusedWidgetDir, "audio-player.css"), ".player { display: grid; }");
  await fs.writeFile(path.join(unusedWidgetDir, "audio-player.js"), "// player init");

  // -----------------------------------------------------------
  // 11. Ensure publish dir exists
  // -----------------------------------------------------------
  await fs.ensureDir(PUBLISH_DIR);
});

// Clean export history before each test group that needs fresh state
async function cleanExportHistory() {
  // Delete all export records from all projects in the DB
  const { getDb } = await import("../db/index.js");
  getDb().prepare("DELETE FROM exports").run();
  // Also remove any export directories
  const publishContents = await fs.readdir(PUBLISH_DIR).catch(() => []);
  for (const entry of publishContents) {
    if (
      entry.startsWith(PROJECT_FOLDER) ||
      entry.startsWith("cleanup-test") ||
      entry.startsWith("no-url") ||
      entry.startsWith("home-slug") ||
      entry.startsWith("bad-theme")
    ) {
      await fs.remove(path.join(PUBLISH_DIR, entry));
    }
  }
}

// ========================================================================
// exportProject — full pipeline
// ========================================================================

describe("exportProject", () => {
  before(async () => {
    await cleanExportHistory();
  });

  it("exports successfully with all output files", async () => {
    const res = await callController(exportProject, {
      params: { projectId: PROJECT_ID },
    });

    assert.equal(res._status, 200, `Expected 200 but got ${res._status}: ${JSON.stringify(res._json)}`);
    assert.ok(res._json.success);
    assert.equal(res._json.version, 1);
    assert.ok(res._json.outputDir);
    assert.ok(res._json.exportRecord);
  });

  it("creates index.html for the homepage", async () => {
    const exportDir = await getLatestExportDir();
    assert.ok(exportDir, "Export directory should exist in history");
    const indexPath = path.join(exportDir, "index.html");
    assert.ok(await fs.pathExists(indexPath), "index.html should exist");
  });

  it("creates about.html for the about page", async () => {
    const exportDir = await getLatestExportDir();
    const aboutPath = path.join(exportDir, "about.html");
    assert.ok(await fs.pathExists(aboutPath), "about.html should exist");
  });

  it("creates hidden.html for the noindex page (still exported, just excluded from sitemap)", async () => {
    const exportDir = await getLatestExportDir();
    const hiddenPath = path.join(exportDir, "hidden.html");
    assert.ok(await fs.pathExists(hiddenPath), "hidden.html should still be exported");
  });

  it("rendered HTML contains the easter egg comment", async () => {
    const exportDir = await getLatestExportDir();
    const html = await fs.readFile(path.join(exportDir, "index.html"), "utf8");
    assert.ok(html.includes("Made with Widgetizer"), "Should contain easter egg comment");
    assert.ok(html.includes("Per aspera ad astra"), "Should contain easter egg motto");
  });

  it("rendered HTML contains the page SEO title", async () => {
    const exportDir = await getLatestExportDir();
    const html = await fs.readFile(path.join(exportDir, "index.html"), "utf8");
    // The rendering service exposes page data as `page` object in Liquid context
    // so {{ page.seo.title }} resolves to the SEO title from the page JSON.
    assert.ok(html.includes("Home | Export Test"), "Should contain page SEO title via {{ page.seo.title }}");
  });

  it("rendered HTML appends the project site title to the document title", async () => {
    const exportDir = await getLatestExportDir();
    const html = await fs.readFile(path.join(exportDir, "index.html"), "utf8");
    assert.ok(html.includes("<title>Home | Export Test - Export Test Site</title>"));
  });

  it("rendered HTML includes generated site icon links", async () => {
    const exportDir = await getLatestExportDir();
    const html = await fs.readFile(path.join(exportDir, "index.html"), "utf8");
    assert.ok(html.includes('rel="icon" href="favicon.svg" type="image/svg+xml" sizes="any"'));
    assert.ok(html.includes('rel="icon" href="favicon-32.png" type="image/png" sizes="32x32"'));
    assert.ok(html.includes('rel="icon" href="icon-192.png" type="image/png" sizes="192x192"'));
    assert.ok(html.includes('rel="apple-touch-icon" href="apple-touch-icon.png" sizes="180x180"'));
    assert.ok(html.includes('rel="manifest" href="site.webmanifest"'));
  });

  it("rendered HTML contains the core-spacer widget output", async () => {
    const exportDir = await getLatestExportDir();
    const html = await fs.readFile(path.join(exportDir, "index.html"), "utf8");
    assert.ok(html.includes("core-spacer"), "Should render core-spacer widget");
  });

  it("rendered HTML points social images at the public large asset", async () => {
    const exportDir = await getLatestExportDir();
    const html = await fs.readFile(path.join(exportDir, "index.html"), "utf8");
    assert.ok(html.includes('property="og:image" content="https://mysite.example.com/assets/images/hero-large.jpg"'));
    assert.ok(html.includes('name="twitter:image" content="https://mysite.example.com/assets/images/hero-large.jpg"'));
  });

  it("generates derived site icon files", async () => {
    const exportDir = await getLatestExportDir();
    assert.ok(await fs.pathExists(path.join(exportDir, "favicon.svg")));
    assert.ok(await fs.pathExists(path.join(exportDir, "favicon-32.png")));
    assert.ok(await fs.pathExists(path.join(exportDir, "apple-touch-icon.png")));
    assert.ok(await fs.pathExists(path.join(exportDir, "icon-192.png")));
    assert.ok(await fs.pathExists(path.join(exportDir, "icon-512.png")));
    assert.ok(await fs.pathExists(path.join(exportDir, "site.webmanifest")));
  });

  it("generates a valid single-entry favicon.ico with embedded PNG", async () => {
    const exportDir = await getLatestExportDir();
    const ico = await fs.readFile(path.join(exportDir, "favicon.ico"));
    // ICONDIR: reserved=0, type=1 (icon), count=1
    assert.equal(ico.readUInt16LE(0), 0);
    assert.equal(ico.readUInt16LE(2), 1);
    assert.equal(ico.readUInt16LE(4), 1);
    // ICONDIRENTRY: 32×32, data offset 22, length matches the rest of the file
    assert.equal(ico.readUInt8(6), 32);
    assert.equal(ico.readUInt8(7), 32);
    assert.equal(ico.readUInt32LE(18), 22);
    assert.equal(ico.readUInt32LE(14), ico.length - 22);
    // Embedded image is a PNG (signature at the declared offset)
    assert.equal(ico.subarray(22, 30).toString("hex"), "89504e470d0a1a0a");
  });

  it("generates sitemap.xml with site URL", async () => {
    const exportDir = await getLatestExportDir();
    const sitemapPath = path.join(exportDir, "sitemap.xml");
    assert.ok(await fs.pathExists(sitemapPath), "sitemap.xml should exist");

    const sitemap = await fs.readFile(sitemapPath, "utf8");
    assert.ok(sitemap.includes("<urlset"), "Should be valid sitemap");
    assert.ok(sitemap.includes(SITE_URL), "Should reference site URL");
  });

  it("sitemap includes homepage as bare root and about as .html", async () => {
    const exportDir = await getLatestExportDir();
    const sitemap = await fs.readFile(path.join(exportDir, "sitemap.xml"), "utf8");
    assert.ok(sitemap.includes(`<loc>${SITE_URL}/</loc>`), "Homepage should be the bare site root");
    assert.ok(!sitemap.includes("index.html"), "Sitemap should not reference /index.html");
    assert.ok(sitemap.includes("about.html"), "Should include about page");
  });

  it("sitemap excludes noindex pages", async () => {
    const exportDir = await getLatestExportDir();
    const sitemap = await fs.readFile(path.join(exportDir, "sitemap.xml"), "utf8");
    assert.ok(!sitemap.includes("hidden.html"), "Should NOT include noindex page in sitemap");
  });

  it("generates robots.txt with sitemap reference", async () => {
    const exportDir = await getLatestExportDir();
    const robotsPath = path.join(exportDir, "robots.txt");
    assert.ok(await fs.pathExists(robotsPath), "robots.txt should exist");

    const robots = await fs.readFile(robotsPath, "utf8");
    assert.ok(robots.includes("User-agent: *"), "Should have User-agent directive");
    assert.ok(robots.includes("Allow: /"), "Should allow all by default");
    assert.ok(robots.includes("Sitemap:"), "Should reference sitemap");
    assert.ok(robots.includes(SITE_URL), "Sitemap URL should include site URL");
  });

  it("robots.txt disallows noindex pages", async () => {
    const exportDir = await getLatestExportDir();
    const robots = await fs.readFile(path.join(exportDir, "robots.txt"), "utf8");
    assert.ok(robots.includes("Disallow: /hidden.html"), "Should disallow hidden page");
  });

  it("does not export the original when a large variant exists", async () => {
    const exportDir = await getLatestExportDir();
    const heroPath = path.join(exportDir, "assets", "images", "hero.jpg");
    assert.ok(!(await fs.pathExists(heroPath)), "Original hero.jpg should be omitted when hero-large.jpg exists");
  });

  it("excludes OS/system metadata from the export assets", async () => {
    const exportDir = await getLatestExportDir();
    // Real project assets are still copied...
    assert.ok(await fs.pathExists(path.join(exportDir, "assets", "css", "styles.css")), "Real asset should be copied");
    // ...but system junk is filtered out.
    assert.ok(!(await fs.pathExists(path.join(exportDir, "assets", ".DS_Store"))), ".DS_Store must not be exported");
    assert.ok(!(await fs.pathExists(path.join(exportDir, "assets", "__MACOSX"))), "__MACOSX must not be exported");
    assert.ok(
      !(await fs.pathExists(path.join(exportDir, "assets", "icons.json"))),
      "icons.json is render-time only and must not be exported",
    );
  });

  it("leaves every dot-named file and folder of the project's assets out of the export", async () => {
    const exportDir = await getLatestExportDir();
    const dotEntries = [];
    async function walk(dir) {
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        if (entry.name.startsWith(".")) dotEntries.push(path.relative(exportDir, path.join(dir, entry.name)));
        if (entry.isDirectory()) await walk(path.join(dir, entry.name));
      }
    }
    await walk(exportDir);
    // `.well-known` counts only at the site's root, which assets/ is not.
    assert.deepEqual(dotEntries, [], "no hidden note, .git folder, .env or assets/.well-known");
    assert.ok(await fs.pathExists(path.join(exportDir, "assets", "css", "styles.css")), "its neighbours are still copied");
  });

  it("copies image size variants", async () => {
    const exportDir = await getLatestExportDir();
    const mediumPath = path.join(exportDir, "assets", "images", "hero-medium.jpg");
    assert.ok(await fs.pathExists(mediumPath), "Medium size image should be copied");
    const largePath = path.join(exportDir, "assets", "images", "hero-large.jpg");
    assert.ok(await fs.pathExists(largePath), "Large size image should be copied");
  });

  it("still exports the original when no large variant exists", async () => {
    const exportDir = await getLatestExportDir();
    const inlinePath = path.join(exportDir, "assets", "images", "inline.jpg");
    assert.ok(await fs.pathExists(inlinePath), "Original inline.jpg should still be exported when no large variant exists");
    const content = await fs.readFile(inlinePath, "utf8");
    assert.equal(content, "fake-inline-data");
  });

  it("skips thumb variants in export", async () => {
    const exportDir = await getLatestExportDir();
    const thumbPath = path.join(exportDir, "assets", "images", "hero-thumb.jpg");
    assert.ok(!(await fs.pathExists(thumbPath)), "Thumb variant should NOT be copied to export");
  });

  it("skips unused images", async () => {
    const exportDir = await getLatestExportDir();
    const unusedPath = path.join(exportDir, "assets", "images", "unused.png");
    assert.ok(!(await fs.pathExists(unusedPath)), "Unused image should NOT be copied");
  });

  it("copies project assets (CSS/JS) to output", async () => {
    const exportDir = await getLatestExportDir();
    const cssPath = path.join(exportDir, "assets", "css", "styles.css");
    const jsPath = path.join(exportDir, "assets", "js", "app.js");
    assert.ok(await fs.pathExists(cssPath), "Project CSS should be copied");
    assert.ok(await fs.pathExists(jsPath), "Project JS should be copied");
  });

  it("copies enqueued widget assets (CSS/JS) to output", async () => {
    const exportDir = await getLatestExportDir();
    const widgetCss = path.join(exportDir, "assets", "hero-slider.css");
    const widgetJs = path.join(exportDir, "assets", "hero-slider.js");
    assert.ok(await fs.pathExists(widgetCss), "Used widget CSS should be copied to assets/");
    assert.ok(await fs.pathExists(widgetJs), "Used widget JS should be copied to assets/");
  });

  it("publishes the widget's own asset, not a same-named file in a hidden folder", async () => {
    const exportDir = await getLatestExportDir();
    const published = await fs.readFile(path.join(exportDir, "assets", "hero-slider.css"), "utf8");
    assert.equal(published, ".hero { display: flex; }");
  });

  it("skips widget assets no page enqueued", async () => {
    const exportDir = await getLatestExportDir();
    const unusedCss = path.join(exportDir, "assets", "audio-player.css");
    const unusedJs = path.join(exportDir, "assets", "audio-player.js");
    assert.ok(!(await fs.pathExists(unusedCss)), "Unused widget CSS should NOT be copied");
    assert.ok(!(await fs.pathExists(unusedJs)), "Unused widget JS should NOT be copied");
  });

  it("copies core placeholder SVGs", async () => {
    const exportDir = await getLatestExportDir();
    const placeholderPath = path.join(exportDir, "assets", "placeholder.svg");
    assert.ok(await fs.pathExists(placeholderPath), "Core placeholder SVG should be copied");
  });

  it("generates manifest.json with correct metadata", async () => {
    const exportDir = await getLatestExportDir();
    const manifestPath = path.join(exportDir, "manifest.json");
    assert.ok(await fs.pathExists(manifestPath), "manifest.json should exist");

    const manifest = await fs.readJson(manifestPath);
    assert.equal(manifest.generator, "widgetizer");
    assert.equal(manifest.themeId, "__export_test_theme__");
    assert.equal(manifest.themeVersion, "1.0.0");
    assert.equal(manifest.exportVersion, 1);
    // Cache-busting token stamped on this export's CSS/JS: <export>-<appVersion>-<UTC stamp>
    assert.match(manifest.assetVersion, /^1-[\w.-]+-\d{8}T\d{6}$/);
    assert.equal(manifest.projectName, "Export Test Project");
    assert.ok(manifest.exportedAt, "Should have exportedAt timestamp");
    assert.ok(manifest.widgetizerVersion, "Should have widgetizerVersion");
    // The Site URL has no folder, so the site is served from the root.
    assert.equal(manifest.sitePath, "/");
  });

  it("stamps manifest.assetVersion on the enqueued CSS/JS URLs in the exported HTML", async () => {
    // The manifest field exists so a live page traces back to its export, which
    // only holds if the token in the page is the very same string.
    const exportDir = await getLatestExportDir();
    const { assetVersion } = await fs.readJson(path.join(exportDir, "manifest.json"));
    const html = await fs.readFile(path.join(exportDir, "index.html"), "utf8");
    assert.ok(html.includes(`assets/hero-slider.css?v=${assetVersion}`), "enqueued style should carry the manifest token");
    assert.ok(html.includes(`assets/hero-slider.js?v=${assetVersion}`), "enqueued script should carry the manifest token");
  });

  it("copies an uppercase widget file enqueued with a query, and joins the token to that query", async () => {
    const exportDir = await getLatestExportDir();
    assert.ok(await fs.pathExists(path.join(exportDir, "assets", "Hero.CSS")), "Hero.CSS should be copied");
    const { assetVersion } = await fs.readJson(path.join(exportDir, "manifest.json"));
    const html = await fs.readFile(path.join(exportDir, "index.html"), "utf8");
    assert.ok(html.includes(`assets/Hero.CSS?variant=a&v=${assetVersion}`), "query kept, token appended with &");
  });

  it("manifest.exportedAt is the same instant as the token's timestamp", async () => {
    const exportDir = await getLatestExportDir();
    const { assetVersion, exportedAt } = await fs.readJson(path.join(exportDir, "manifest.json"));
    const tokenStamp = assetVersion.split("-").pop();
    const exportedAtStamp = exportedAt.replace(/[-:]/g, "").replace(/\.\d+Z$/, "");
    assert.equal(tokenStamp, exportedAtStamp);
  });

  it("records export in history", async () => {
    const exports = readExportHistory(PROJECT_ID);
    assert.ok(exports.length > 0, "Project should have export history");
    assert.equal(exports.length, 1);
    assert.equal(exports[0].version, 1);
    assert.equal(exports[0].status, "success");
    // nextVersion is now derived, not stored
    assert.equal(exportRepo.getNextVersion(PROJECT_ID), 2);
  });

  it("output directory follows naming convention: folderName-v{version}", async () => {
    const exportDir = await getLatestExportDir();
    const dirName = path.basename(exportDir);
    assert.equal(dirName, `${PROJECT_FOLDER}-v1`);
  });
});

// ========================================================================
// Version incrementing and history cleanup
// ========================================================================

describe("export versioning", () => {
  before(async () => {
    await cleanExportHistory();
  });

  it("increments version on successive exports", async () => {
    const res1 = await callController(exportProject, {
      params: { projectId: PROJECT_ID },
    });
    assert.equal(res1._json.version, 1);

    const res2 = await callController(exportProject, {
      params: { projectId: PROJECT_ID },
    });
    assert.equal(res2._json.version, 2);

    const res3 = await callController(exportProject, {
      params: { projectId: PROJECT_ID },
    });
    assert.equal(res3._json.version, 3);
  });

  it("history records exports in reverse-chronological order (newest first)", async () => {
    const exports = readExportHistory(PROJECT_ID);
    assert.ok(exports.length >= 3);
    assert.equal(exports[0].version, 3, "Newest version first");
    assert.equal(exports[1].version, 2);
    assert.equal(exports[2].version, 1, "Oldest version last");
  });

  it("nextVersion is always one more than the last exported version", async () => {
    assert.equal(exportRepo.getNextVersion(PROJECT_ID), 4);
  });
});

// ========================================================================
// Concurrent export serialization
// ========================================================================

describe("concurrent exports are serialized per project", () => {
  before(async () => {
    await cleanExportHistory();
  });

  it("two overlapping exports get distinct versions and dirs, both recorded success", async () => {
    const [res1, res2] = await Promise.all([
      callController(exportProject, { params: { projectId: PROJECT_ID } }),
      callController(exportProject, { params: { projectId: PROJECT_ID } }),
    ]);

    assert.equal(res1._status, 200, `first export should succeed: ${JSON.stringify(res1._json)}`);
    assert.equal(res2._status, 200, `second export should succeed: ${JSON.stringify(res2._json)}`);
    assert.notEqual(res1._json.version, res2._json.version, "overlapping exports must not share a version");
    assert.notEqual(res1._json.outputDir, res2._json.outputDir, "overlapping exports must not share an output dir");

    const history = readExportHistory(PROJECT_ID);
    assert.equal(history.length, 2, "exactly two history rows — no bogus extra failure row");
    assert.ok(history.every((h) => h.status === "success"), "both exports recorded as success");
  });

  it("a failed export does not block the next export on the SAME project", async () => {
    // No index page → the export rejects during validation (an empty pages dir
    // is enough); the chain for THIS key must release past the rejection, so
    // the second call — queued concurrently behind the failing one — must
    // still settle rather than hang.
    const EMPTY_ID = "export-serial-fail-uuid";
    const EMPTY_FOLDER = "export-serial-fail-project";
    projectRepo.createProject({
      id: EMPTY_ID,
      folderName: EMPTY_FOLDER,
      name: "Serial Fail",
      created: new Date().toISOString(),
      updated: new Date().toISOString(),
    });
    await fs.ensureDir(path.join(getProjectDir(EMPTY_FOLDER), "pages"));
    try {
      const scope = { projectId: EMPTY_ID, folderName: EMPTY_FOLDER };
      const [first, second] = await Promise.all([
        callController(exportProject, { params: { projectId: EMPTY_ID }, scope }),
        callController(exportProject, { params: { projectId: EMPTY_ID }, scope }),
      ]);
      assert.notEqual(first._status, 200, "export without an index page should fail");
      assert.notEqual(second._status, 200, "the queued export should fail the same way, not hang");
    } finally {
      projectRepo.deleteProject(EMPTY_ID);
    }
  });

  it("a reused version dir cannot leak stale files into a new export", async () => {
    // Crash leftovers (or a freed version number) can leave junk at the next
    // version's output path; the export must start from an empty dir.
    const next = exportRepo.getNextVersion(PROJECT_ID);
    const staleFile = path.join(PUBLISH_DIR, `${PROJECT_FOLDER}-v${next}`, "stale.html");
    await fs.outputFile(staleFile, "junk from a previous life");

    const res = await callController(exportProject, { params: { projectId: PROJECT_ID } });

    assert.equal(res._status, 200);
    assert.equal(res._json.version, next);
    assert.ok(!(await fs.pathExists(staleFile)), "stale file must not survive into the new export");
  });

  it("an export overlapping project deletion cannot leave an orphan export bundle", async () => {
    // The dangerous interleave: project deletion cleans up exports, releases,
    // and only then removes the project row — an export slipping into that gap
    // completes against a project that is about to vanish, leaving a bundle
    // dir no history row tracks. The deletion must hold the export lock across
    // cleanup AND the row removal. (The pre-fix window is a microtask-ordering
    // accident, so this test pins the invariant end-state rather than a
    // deterministic failure.)
    const DEL_ID = "export-del-race-uuid";
    const DEL_FOLDER = "export-del-race-project";
    await fs.copy(getProjectDir(PROJECT_FOLDER), getProjectDir(DEL_FOLDER));
    projectRepo.createProject({
      id: DEL_ID,
      folderName: DEL_FOLDER,
      name: "Delete Race",
      theme: "__export_test_theme__",
      themeVersion: "1.0.0",
      created: new Date().toISOString(),
      updated: new Date().toISOString(),
    });
    const scope = { projectId: DEL_ID, folderName: DEL_FOLDER };
    try {
      const seeded = await callController(exportProject, { params: { projectId: DEL_ID }, scope });
      assert.equal(seeded._status, 200, "seed export should succeed");

      const { deleteProjectById } = await import("../services/projectService.js");
      const deletion = deleteProjectById(DEL_ID);
      const racing = callController(exportProject, { params: { projectId: DEL_ID }, scope });
      await Promise.all([deletion, racing]);

      const leftovers = (await fs.readdir(PUBLISH_DIR)).filter((n) => n.startsWith(`${DEL_FOLDER}-v`));
      assert.deepEqual(leftovers, [], "no export bundle may survive the project deletion");
      assert.equal(exportRepo.getExports(DEL_ID).length, 0, "no history rows may survive either");
    } finally {
      projectRepo.deleteProject(DEL_ID);
      await fs.remove(getProjectDir(DEL_FOLDER));
    }
  });
});

// ========================================================================
// An export is built under a temporary name and renamed when complete
// ========================================================================

describe("unfinished exports leave no folder behind", () => {
  const publishedNames = async () => (await fs.readdir(PUBLISH_DIR)).filter((n) => n.startsWith(`${PROJECT_FOLDER}-v`));

  before(async () => {
    await cleanExportHistory();
  });

  it("an export that fails after writing files removes its folder and records a failure", async () => {
    const seeded = await callController(exportProject, { params: { projectId: PROJECT_ID } });
    assert.equal(seeded._status, 200, JSON.stringify(seeded._json));
    const before = await publishedNames();
    const failing = exportRepo.getNextVersion(PROJECT_ID);

    // The manifest is the export's last file: pages, assets and media are on disk by then.
    const writeFile = fs.writeFile;
    let sawBuiltFiles = false;
    mock.method(fs, "writeFile", async (file, ...rest) => {
      if (path.basename(String(file)) !== "manifest.json") return writeFile(file, ...rest);
      sawBuiltFiles = await fs.pathExists(path.join(path.dirname(String(file)), "index.html"));
      throw new Error("disk full");
    });
    let res;
    try {
      res = await callController(exportProject, { params: { projectId: PROJECT_ID } });
    } finally {
      mock.restoreAll();
    }

    assert.equal(res._status, 500, JSON.stringify(res._json));
    assert.ok(sawBuiltFiles, "the export had written its pages before it failed");
    assert.deepEqual(await publishedNames(), before, "no folder for the failed version, under either name");
    const [latest] = readExportHistory(PROJECT_ID);
    assert.equal(latest.version, failing);
    assert.equal(latest.status, "failed");
    assert.equal(latest.outputDir, null);
  });

  it("the export after a failure ends in <folder>-v<N>, complete", async () => {
    const next = exportRepo.getNextVersion(PROJECT_ID);

    const res = await callController(exportProject, { params: { projectId: PROJECT_ID } });

    assert.equal(res._status, 200, JSON.stringify(res._json));
    const dir = path.join(PUBLISH_DIR, `${PROJECT_FOLDER}-v${next}`);
    assert.equal(res._json.outputDir, dir);
    assert.ok(await fs.pathExists(path.join(dir, "index.html")));
    assert.ok(await fs.pathExists(path.join(dir, "manifest.json")));
    assert.ok(!(await fs.pathExists(`${dir}.partial`)), "the build folder was renamed, not copied");
  });

  it("the next export removes what a crash mid-export left, and only this project's", async () => {
    const next = exportRepo.getNextVersion(PROJECT_ID);
    const crashed = path.join(PUBLISH_DIR, `${PROJECT_FOLDER}-v${next + 40}.partial`);
    const sameVersion = path.join(PUBLISH_DIR, `${PROJECT_FOLDER}-v${next}.partial`);
    // A project whose folder is "<this one>-v2" builds its own exports under this name.
    const otherProjects = path.join(PUBLISH_DIR, `${PROJECT_FOLDER}-v2-v1.partial`);
    for (const dir of [crashed, sameVersion, otherProjects]) await fs.outputFile(path.join(dir, "stale.html"), "junk");

    try {
      const res = await callController(exportProject, { params: { projectId: PROJECT_ID } });

      assert.equal(res._status, 200, JSON.stringify(res._json));
      assert.ok(!(await fs.pathExists(crashed)), "a leftover from another version is removed");
      assert.ok(!(await fs.pathExists(sameVersion)), "this version's build folder is gone after the rename");
      assert.ok(
        !(await fs.pathExists(path.join(PUBLISH_DIR, `${PROJECT_FOLDER}-v${next}`, "stale.html"))),
        "a leftover's files do not reach the new export",
      );
      assert.ok(await fs.pathExists(otherProjects), "another project's build folder is left alone");
    } finally {
      await fs.remove(otherProjects);
    }
  });

  it("fails, rather than ship its files, when a leftover at its own build folder cannot be removed", async () => {
    const next = exportRepo.getNextVersion(PROJECT_ID);
    const leftover = path.join(PUBLISH_DIR, `${PROJECT_FOLDER}-v${next}.partial`);
    await fs.outputFile(path.join(leftover, "stale.html"), "from a crashed export");

    // e.g. a file in it held open by another program, on Windows
    const remove = fs.remove;
    mock.method(fs, "remove", async (dir, ...rest) => {
      if (path.resolve(String(dir)) === leftover) throw new Error("EBUSY: resource busy or locked");
      return remove(dir, ...rest);
    });
    let res;
    try {
      res = await callController(exportProject, { params: { projectId: PROJECT_ID } });
    } finally {
      mock.restoreAll();
    }

    try {
      assert.equal(res._status, 500, JSON.stringify(res._json));
      assert.ok(!(await fs.pathExists(path.join(PUBLISH_DIR, `${PROJECT_FOLDER}-v${next}`))), "no export under the final name");
      const [latest] = readExportHistory(PROJECT_ID);
      assert.equal(latest.version, next);
      assert.equal(latest.status, "failed");
    } finally {
      await fs.remove(leftover);
    }
  });

  it("removes the finished folder when its history row cannot be written", async () => {
    const { getDb } = await import("../db/index.js");
    const next = exportRepo.getNextVersion(PROJECT_ID);
    getDb().exec(`CREATE TRIGGER no_success_rows BEFORE INSERT ON exports WHEN NEW.status = 'success'
      BEGIN SELECT RAISE(ABORT, 'database is locked'); END`);
    let res;
    try {
      res = await callController(exportProject, { params: { projectId: PROJECT_ID } });
    } finally {
      getDb().exec("DROP TRIGGER no_success_rows");
    }

    assert.equal(res._status, 500, JSON.stringify(res._json));
    const dir = path.join(PUBLISH_DIR, `${PROJECT_FOLDER}-v${next}`);
    assert.ok(!(await fs.pathExists(dir)), "the finished folder is removed");
    assert.ok(!(await fs.pathExists(`${dir}.partial`)));
    const [latest] = readExportHistory(PROJECT_ID);
    assert.equal(latest.version, next);
    assert.equal(latest.status, "failed");
  });

  it("an error while trimming old exports leaves the new export a success", async () => {
    const { getDb } = await import("../db/index.js");
    const db = getDb();
    // More rows than retention keeps, so this export's trim has rows to delete.
    const first = exportRepo.getNextVersion(PROJECT_ID);
    for (let v = first; v < first + 10; v++) exportRepo.recordExport(PROJECT_ID, v, null, "failed");
    const next = exportRepo.getNextVersion(PROJECT_ID);
    db.exec(`CREATE TRIGGER no_trim BEFORE DELETE ON exports
      BEGIN SELECT RAISE(ABORT, 'database is locked'); END`);
    let res;
    try {
      res = await callController(exportProject, { params: { projectId: PROJECT_ID } });
    } finally {
      db.exec("DROP TRIGGER no_trim");
    }

    assert.equal(res._status, 200, JSON.stringify(res._json));
    assert.ok(await fs.pathExists(path.join(PUBLISH_DIR, `${PROJECT_FOLDER}-v${next}`, "index.html")));
    const [latest] = readExportHistory(PROJECT_ID);
    assert.equal(latest.version, next);
    assert.equal(latest.status, "success");
  });
});

// ========================================================================
// exportProject — validation and edge cases
// ========================================================================

describe("exportProject validation", () => {
  it("returns 400 when projectId is missing", async () => {
    const res = await callController(exportProject, {
      params: {},
    });
    assert.equal(res._status, 400);
    assert.ok(res._json.error);
  });

  it("returns 500 when project does not exist in the database", async () => {
    const res = await callController(exportProject, {
      params: { projectId: "nonexistent-uuid" },
    });
    assert.equal(res._status, 500);
    assert.ok(res._json.error);
  });

  it("returns 400 when project has no index page", async () => {
    // Create a temporary project with no index page
    const tempProjectId = "no-index-project-uuid";
    const tempFolder = "no-index-project";
    const currentData = await projectRepo.readProjectsData();
    currentData.projects.push({
      id: tempProjectId,
      folderName: tempFolder,
      name: "No Index Project",
      theme: "__export_test_theme__",
      siteUrl: "",
      created: new Date().toISOString(),
    });
    await projectRepo.writeProjectsData(currentData);

    const projDir = getProjectDir(tempFolder);
    const pagesDir = getProjectPagesDir(tempFolder);
    await fs.ensureDir(pagesDir);
    // Create theme.json for the project
    await fs.outputFile(
      getProjectThemeJsonPath(tempFolder),
      JSON.stringify({ settings: {} }, null, 2),
    );
    // Only an "about" page, no index
    await fs.writeFile(
      path.join(pagesDir, "about.json"),
      JSON.stringify({ name: "About", slug: "about", widgets: {}, widgetsOrder: [] }),
    );

    const res = await callController(exportProject, {
      params: { projectId: tempProjectId },
    });
    assert.equal(res._status, 400);
    assert.ok(
      res._json.error.toLowerCase().includes("homepage"),
      `Expected homepage error, got: ${res._json.error}`,
    );
    // A refusal is not an export: no history row, so the next export keeps version 1.
    assert.deepEqual(exportRepo.getExports(tempProjectId), []);
    assert.equal(exportRepo.getNextVersion(tempProjectId), 1);

    // Cleanup
    await fs.remove(projDir);
    const data2 = await projectRepo.readProjectsData();
    data2.projects = data2.projects.filter((p) => p.id !== tempProjectId);
    await projectRepo.writeProjectsData(data2);
  });
});

// ========================================================================
// exportProject — no siteUrl
// ========================================================================

describe("exportProject without siteUrl", () => {
  const NO_URL_ID = "no-url-project-uuid";
  const NO_URL_FOLDER = "no-url-project";

  before(async () => {
    await cleanExportHistory();

    const data = await projectRepo.readProjectsData();
    data.projects.push({
      id: NO_URL_ID,
      folderName: NO_URL_FOLDER,
      name: "No URL Project",
      theme: "__export_test_theme__",
      siteUrl: "", // No site URL
      created: new Date().toISOString(),
    });
    await projectRepo.writeProjectsData(data);

    const projDir = getProjectDir(NO_URL_FOLDER);
    const pagesDir = getProjectPagesDir(NO_URL_FOLDER);
    await fs.ensureDir(pagesDir);
    await fs.outputFile(
      getProjectThemeJsonPath(NO_URL_FOLDER),
      JSON.stringify({ settings: {} }, null, 2),
    );
    await fs.writeFile(
      path.join(pagesDir, "index.json"),
      JSON.stringify({
        name: "Home",
        slug: "index",
        uuid: "page-uuid-nourl",
        seo: { title: "Home" },
        widgets: {},
        widgetsOrder: [],
      }),
    );
    // Create layout.liquid
    await fs.writeFile(
      path.join(projDir, "layout.liquid"),
      `<!DOCTYPE html><html><head><title>{{ page_title }}</title></head><body>{{ main_content | raw }}</body></html>`,
    );
  });

  after(async () => {
    await fs.remove(getProjectDir(NO_URL_FOLDER));
    const data = await projectRepo.readProjectsData();
    data.projects = data.projects.filter((p) => p.id !== NO_URL_ID);
    await projectRepo.writeProjectsData(data);
  });

  it("exports successfully without sitemap or robots.txt", async () => {
    const res = await callController(exportProject, {
      params: { projectId: NO_URL_ID },
    });
    assert.equal(res._status, 200, `Expected 200, got ${res._status}: ${JSON.stringify(res._json)}`);
    assert.ok(res._json.success);

    // Verify no sitemap or robots.txt
    const exportDir = res._json.outputDir;
    assert.ok(!(await fs.pathExists(path.join(exportDir, "sitemap.xml"))), "No sitemap without siteUrl");
    assert.ok(!(await fs.pathExists(path.join(exportDir, "robots.txt"))), "No robots.txt without siteUrl");
    assert.equal((await fs.readJson(path.join(exportDir, "manifest.json"))).sitePath, "/");
  });

  it("records the Site URL's folder as the manifest's sitePath", async () => {
    const data = await projectRepo.readProjectsData();
    data.projects.find((p) => p.id === NO_URL_ID).siteUrl = "https://user.github.io/repo/";
    await projectRepo.writeProjectsData(data);

    const res = await callController(exportProject, { params: { projectId: NO_URL_ID } });
    assert.equal(res._status, 200, JSON.stringify(res._json));
    const manifest = await fs.readJson(path.join(res._json.outputDir, "manifest.json"));
    assert.equal(manifest.sitePath, "/repo/");
  });

});

// ========================================================================
// getExportFiles — entry file detection and security
// ========================================================================

describe("getExportFiles", () => {
  let testExportDir;

  before(async () => {
    // Create a mock export directory
    testExportDir = "test-entry-files";
    const fullDir = path.join(PUBLISH_DIR, testExportDir);
    await fs.ensureDir(fullDir);
    await fs.writeFile(path.join(fullDir, "index.html"), "<html></html>");
    await fs.writeFile(path.join(fullDir, "about.html"), "<html></html>");
  });

  after(async () => {
    await fs.remove(path.join(PUBLISH_DIR, testExportDir));
  });

  it("returns index.html as entry file when it exists", async () => {
    const res = await callController(getExportFiles, {
      params: { exportDir: testExportDir },
      scope: { projectId: PROJECT_ID, folderName: testExportDir },
    });
    assert.equal(res._status, 200);
    assert.ok(res._json.success);
    assert.equal(res._json.entryFile, "index.html");
  });

  it("returns 400 when exportDir is missing", async () => {
    const res = await callController(getExportFiles, {
      params: {},
    });
    assert.equal(res._status, 400);
  });

  it("returns 404 when export directory does not exist", async () => {
    const res = await callController(getExportFiles, {
      params: { exportDir: "nonexistent-export" },
    });
    assert.equal(res._status, 404);
  });

  it("returns 403 for path traversal attempt", async () => {
    const res = await callController(getExportFiles, {
      params: { exportDir: "../../etc/passwd" },
    });
    // Should be 403 (access denied) or 404
    assert.ok(
      res._status === 403 || res._status === 404,
      `Expected 403 or 404 for path traversal, got ${res._status}`,
    );
  });

  it("prefers home.html when index.html is absent", async () => {
    const noIndexDir = "test-home-entry";
    const fullDir = path.join(PUBLISH_DIR, noIndexDir);
    await fs.ensureDir(fullDir);
    await fs.writeFile(path.join(fullDir, "home.html"), "<html></html>");
    await fs.writeFile(path.join(fullDir, "contact.html"), "<html></html>");

    const res = await callController(getExportFiles, {
      params: { exportDir: noIndexDir },
      scope: { projectId: PROJECT_ID, folderName: noIndexDir },
    });
    assert.equal(res._json.entryFile, "home.html");

    await fs.remove(fullDir);
  });

  it("falls back to first HTML file when no index/home exists", async () => {
    const noSpecialDir = "test-fallback-entry";
    const fullDir = path.join(PUBLISH_DIR, noSpecialDir);
    await fs.ensureDir(fullDir);
    await fs.writeFile(path.join(fullDir, "contact.html"), "<html></html>");
    await fs.writeFile(path.join(fullDir, "pricing.html"), "<html></html>");

    const res = await callController(getExportFiles, {
      params: { exportDir: noSpecialDir },
      scope: { projectId: PROJECT_ID, folderName: noSpecialDir },
    });
    assert.ok(res._json.entryFile.endsWith(".html"), "Should return some HTML file");

    await fs.remove(fullDir);
  });
});

// ========================================================================
// downloadExport — ZIP streaming
// ========================================================================

describe("isExportableEntry (what an export and its ZIP leave out)", () => {
  it("excludes OS/system metadata files anywhere in the tree", () => {
    assert.equal(isExportableEntry(".DS_Store"), false);
    assert.equal(isExportableEntry("assets/.DS_Store"), false);
    assert.equal(isExportableEntry("assets/images/Thumbs.db"), false);
    assert.equal(isExportableEntry("Desktop.ini"), false);
    assert.equal(isExportableEntry("__MACOSX/foo"), false);
    assert.equal(isExportableEntry("assets/__MACOSX/bar.css"), false);
  });

  it("excludes every file and folder whose name starts with a dot", () => {
    assert.equal(isExportableEntry("assets/.hidden-note.txt"), false);
    assert.equal(isExportableEntry("assets/.git"), false);
    assert.equal(isExportableEntry("assets/.git/config"), false);
    assert.equal(isExportableEntry("assets/css/.env"), false);
    assert.equal(isExportableEntry(".htaccess"), false);
    assert.equal(isExportableEntry(".nojekyll"), false);
  });

  it("reads a backslash in a name as a folder separator, as the ZIP does", () => {
    // A file named `public\.hidden` on macOS or Linux unpacks as public/.hidden.
    assert.equal(isExportableEntry("assets/public\\.hidden"), false);
    assert.equal(isExportableEntry("assets\\.git\\config"), false);
  });

  it("keeps real site files, a dot inside a name included", () => {
    assert.equal(isExportableEntry("index.html"), true);
    assert.equal(isExportableEntry("assets/style.css"), true);
    assert.equal(isExportableEntry("assets/placeholder.svg"), true);
    assert.equal(isExportableEntry("assets/js/app.min.js"), true);
  });

  it("keeps .well-known at the export root only, and not a dot entry inside it", () => {
    assert.equal(isExportableEntry(".well-known"), true);
    assert.equal(isExportableEntry(".well-known/security.txt"), true);
    assert.equal(isExportableEntry(".well-known/.secret"), false);
    assert.equal(isExportableEntry("assets/.well-known/security.txt"), false);
  });
});

describe("downloadExport", () => {
  let testExportDir;

  before(async () => {
    testExportDir = "test-download-dir";
    const fullDir = path.join(PUBLISH_DIR, testExportDir);
    await fs.ensureDir(fullDir);
    await fs.writeFile(path.join(fullDir, "index.html"), "<html><body>test</body></html>");
    await fs.ensureDir(path.join(fullDir, "assets"));
    await fs.writeFile(path.join(fullDir, "assets", "style.css"), "body{}");
  });

  after(async () => {
    await fs.remove(path.join(PUBLISH_DIR, testExportDir));
  });

  /** A response that is a real writable stream, collecting what the ZIP sends. */
  function streamRes() {
    const res = new PassThrough();
    const chunks = [];
    res.on("data", (chunk) => chunks.push(chunk));
    Object.assign(res, {
      _status: 200,
      _headers: {},
      headersSent: false,
      status(code) {
        res._status = code;
        return res;
      },
      json(data) {
        res._json = data;
        return res;
      },
      setHeader(key, value) {
        res._headers[key] = value;
        return res;
      },
      body: () => Buffer.concat(chunks),
    });
    return res;
  }

  const downloadReq = (exportDir) =>
    mockReq({ params: { exportDir }, scope: { projectId: PROJECT_ID, folderName: exportDir } });

  it("sets correct ZIP response headers", async () => {
    const req = downloadReq(testExportDir);
    const res = streamRes();

    await downloadExport(req, res);

    assert.equal(res._headers["Content-Type"], "application/zip");
    assert.ok(
      res._headers["Content-Disposition"].includes(testExportDir),
      "Content-Disposition should include dir name",
    );
    assert.ok(res._headers["Content-Disposition"].includes(".zip"), "Should have .zip extension");
  });

  it("zips folders (empty ones too), and leaves out dot entries and system junk", async () => {
    const dir = "test-download-entries";
    const full = path.join(PUBLISH_DIR, dir);
    await fs.outputFile(path.join(full, "index.html"), "a");
    await fs.outputFile(path.join(full, "assets", "css", "s.css"), "b");
    await fs.ensureDir(path.join(full, "empty"));
    await fs.outputFile(path.join(full, ".htaccess"), "c");
    await fs.outputFile(path.join(full, "sub", ".hidden", "h.txt"), "d");
    await fs.outputFile(path.join(full, "sub", "kept.txt"), "e");
    await fs.outputFile(path.join(full, ".well-known", "security.txt"), "f");
    await fs.symlink("index.html", path.join(full, ".link"));
    await fs.outputFile(path.join(full, ".DS_Store"), "junk");
    await fs.outputFile(path.join(full, "assets", "Thumbs.db"), "junk");
    await fs.outputFile(path.join(full, "__MACOSX", "x"), "junk");
    // Links are kept as links and never followed — not into a folder of the
    // export, and not out of it.
    const outside = path.join(PUBLISH_DIR, "test-download-outside");
    await fs.outputFile(path.join(outside, "secret.txt"), "outside the export");
    await fs.symlink("index.html", path.join(full, "link.html"));
    await fs.symlink("assets", path.join(full, "linkdir"));
    await fs.symlink(path.relative(full, outside), path.join(full, "escape"));
    try {
      const res = streamRes();
      const ended = new Promise((resolve) => res.on("end", resolve));
      await downloadExport(downloadReq(dir), res);
      await ended;
      const entries = new AdmZip(res.body()).getEntries();
      const names = entries.map((entry) => entry.entryName).sort();
      assert.deepEqual(names, [
        ".well-known/",
        ".well-known/security.txt",
        "assets/",
        "assets/css/",
        "assets/css/s.css",
        "empty/",
        "escape",
        "index.html",
        "link.html",
        "linkdir",
        "sub/",
        "sub/kept.txt",
      ]);
      const SYMLINK = 0o120000;
      const links = Object.fromEntries(
        entries
          .filter((entry) => ((entry.header.attr >>> 16) & 0o170000) === SYMLINK)
          .map((entry) => [entry.entryName, entry.getData().toString()]),
      );
      assert.deepEqual(links, { escape: "../test-download-outside", "link.html": "index.html", linkdir: "assets" });
    } finally {
      await fs.remove(full);
      await fs.remove(outside);
    }
  });

  it("stops when the client abandons the download, and the request finishes", async () => {
    const dir = "test-download-abandoned";
    const full = path.join(PUBLISH_DIR, dir);
    // Incompressible and large, so the download is still mid-file when the client leaves.
    await fs.outputFile(path.join(full, "big.bin"), crypto.randomBytes(32 * 1024 * 1024));
    try {
      const res = streamRes();
      // The client leaves a megabyte in, partway through the large file.
      let received = 0;
      res.on("data", (chunk) => {
        received += chunk.length;
        if (received > 1024 * 1024 && !res.destroyed) res.destroy();
      });
      const outcome = await Promise.race([
        downloadExport(downloadReq(dir), res).then(() => "finished"),
        new Promise((resolve) => setTimeout(() => resolve("still running"), 3000)),
      ]);
      assert.equal(outcome, "finished", "an abandoned download must stop, not run on");
    } finally {
      await fs.remove(full);
    }
  });

  it("returns 400 when exportDir is missing", async () => {
    const res = await callController(downloadExport, {
      params: {},
    });
    assert.equal(res._status, 400);
  });

  it("returns 404 when directory does not exist", async () => {
    const res = await callController(downloadExport, {
      params: { exportDir: "nonexistent-download" },
    });
    assert.equal(res._status, 404);
  });

  it("returns 403 for path traversal attempt", async () => {
    const res = await callController(downloadExport, {
      params: { exportDir: "../../../etc" },
    });
    assert.ok(
      res._status === 403 || res._status === 404,
      `Expected 403/404 for traversal, got ${res._status}`,
    );
  });
});

// ========================================================================
// getExportHistory
// ========================================================================

describe("getExportHistory", () => {
  before(async () => {
    await cleanExportHistory();
    // Create a couple of exports to populate history
    await callController(exportProject, {
      params: { projectId: PROJECT_ID },
    });
    await callController(exportProject, {
      params: { projectId: PROJECT_ID },
    });
  });

  it("returns export history for a project", async () => {
    const res = await callController(getExportHistory, {
      params: { projectId: PROJECT_ID },
    });
    assert.equal(res._status, 200);
    assert.ok(res._json.success);
    assert.ok(Array.isArray(res._json.exports));
    assert.equal(res._json.exports.length, 2);
    assert.ok(res._json.totalExports >= 2);
  });

  it("newest export is first in the list", async () => {
    const res = await callController(getExportHistory, {
      params: { projectId: PROJECT_ID },
    });
    const versions = res._json.exports.map((e) => e.version);
    assert.ok(versions[0] > versions[1], "First export should have higher version");
  });

  it("returns 404 for unknown project", async () => {
    const res = await callController(getExportHistory, {
      params: { projectId: "unknown-project-999" },
    });
    assert.equal(res._status, 404);
  });

  it("returns 400 when projectId is missing", async () => {
    const res = await callController(getExportHistory, {
      params: {},
    });
    assert.equal(res._status, 400);
  });

  it("includes maxVersionsToKeep in response", async () => {
    const res = await callController(getExportHistory, {
      params: { projectId: PROJECT_ID },
    });
    assert.ok(typeof res._json.maxVersionsToKeep === "number");
    assert.ok(res._json.maxVersionsToKeep > 0);
  });
});

// ========================================================================
// deleteExport
// ========================================================================

describe("deleteExport", () => {
  before(async () => {
    await cleanExportHistory();
    // Create 3 exports
    await callController(exportProject, { params: { projectId: PROJECT_ID } });
    await callController(exportProject, { params: { projectId: PROJECT_ID } });
    await callController(exportProject, { params: { projectId: PROJECT_ID } });
  });

  it("deletes a specific export version", async () => {
    // Delete version 2
    const res = await callController(deleteExport, {
      params: { projectId: PROJECT_ID, version: "2" },
    });
    assert.equal(res._status, 200);
    assert.ok(res._json.success);

    // Verify it's removed from history
    const exports = readExportHistory(PROJECT_ID);
    const versions = exports.map((e) => e.version);
    assert.ok(!versions.includes(2), "Version 2 should be removed from history");
  });

  it("deletes the physical export directory", async () => {
    // Version 2's directory should be gone
    const v2Dir = path.join(PUBLISH_DIR, `${PROJECT_FOLDER}-v2`);
    assert.ok(!(await fs.pathExists(v2Dir)), "Physical directory for v2 should be removed");
  });

  it("preserves other export versions", async () => {
    const exports = readExportHistory(PROJECT_ID);
    const versions = exports.map((e) => e.version);
    assert.ok(versions.includes(1), "Version 1 should still exist");
    assert.ok(versions.includes(3), "Version 3 should still exist");
  });

  it("returns 404 for nonexistent version", async () => {
    const res = await callController(deleteExport, {
      params: { projectId: PROJECT_ID, version: "999" },
    });
    assert.equal(res._status, 404);
  });

  it("returns 404 for unknown project", async () => {
    const res = await callController(deleteExport, {
      params: { projectId: "unknown-project", version: "1" },
    });
    assert.equal(res._status, 404);
  });

  it("returns 400 when params are missing", async () => {
    const res = await callController(deleteExport, {
      params: {},
    });
    assert.equal(res._status, 400);
  });

  // chmod-000 blocks removal only on POSIX and only for unprivileged users.
  it("a failed directory removal does not free the version number", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async () => {
    // If the bundle dir can't be removed, the history row must survive —
    // deleting the row first would hand the version to the next export while
    // the old directory still exists.
    const res = await callController(exportProject, { params: { projectId: PROJECT_ID } });
    assert.equal(res._status, 200);
    const version = res._json.version;
    const dir = path.join(PUBLISH_DIR, `${PROJECT_FOLDER}-v${version}`);
    await fs.chmod(dir, 0o000); // non-empty dir with no permissions → removal fails

    try {
      const del = await callController(deleteExport, {
        params: { projectId: PROJECT_ID, version: String(version) },
      });
      assert.equal(del._status, 500, "the delete should report the fs failure");
      const versions = readExportHistory(PROJECT_ID).map((e) => e.version);
      assert.ok(versions.includes(version), "history row must survive so the version stays reserved");
    } finally {
      await fs.chmod(dir, 0o755);
      await callController(deleteExport, {
        params: { projectId: PROJECT_ID, version: String(version) },
      });
    }
  });
});

// ========================================================================
// cleanupProjectExports
// ========================================================================

describe("cleanupProjectExports", () => {
  const CLEANUP_ID = "cleanup-test-uuid";
  const CLEANUP_FOLDER = "cleanup-test-project";

  before(async () => {
    await cleanExportHistory();

    // Create a separate project for cleanup tests
    const data = await projectRepo.readProjectsData();
    data.projects.push({
      id: CLEANUP_ID,
      folderName: CLEANUP_FOLDER,
      name: "Cleanup Test",
      theme: "__export_test_theme__",
      siteUrl: "",
      created: new Date().toISOString(),
    });
    await projectRepo.writeProjectsData(data);

    const projDir = getProjectDir(CLEANUP_FOLDER);
    const pagesDir = getProjectPagesDir(CLEANUP_FOLDER);
    await fs.ensureDir(pagesDir);
    await fs.outputFile(
      getProjectThemeJsonPath(CLEANUP_FOLDER),
      JSON.stringify({ settings: {} }, null, 2),
    );
    await fs.writeFile(
      path.join(pagesDir, "index.json"),
      JSON.stringify({
        name: "Home",
        slug: "index",
        widgets: {},
        widgetsOrder: [],
      }),
    );
    await fs.writeFile(
      path.join(projDir, "layout.liquid"),
      `<!DOCTYPE html><html><head><title>{{ page_title }}</title></head><body>{{ main_content | raw }}</body></html>`,
    );

    // Create two exports
    await callController(exportProject, { params: { projectId: CLEANUP_ID } });
    await callController(exportProject, { params: { projectId: CLEANUP_ID } });
  });

  after(async () => {
    await fs.remove(getProjectDir(CLEANUP_FOLDER));
    const data = await projectRepo.readProjectsData();
    data.projects = data.projects.filter((p) => p.id !== CLEANUP_ID);
    await projectRepo.writeProjectsData(data);
  });

  it("removes all export directories for a project", async () => {
    // Verify exports exist first
    const exportsBefore = readExportHistory(CLEANUP_ID);
    assert.ok(exportsBefore.length > 0, "Should have history before cleanup");
    const exportDirs = exportsBefore.map((e) =>
      e.outputDir && !path.isAbsolute(e.outputDir) ? path.join(PUBLISH_DIR, e.outputDir) : e.outputDir,
    );
    for (const dir of exportDirs) {
      assert.ok(await fs.pathExists(dir), `${dir} should exist before cleanup`);
    }

    const result = await cleanupProjectExports(CLEANUP_ID);

    assert.equal(result.deletedDirs, 2);
    assert.equal(result.deletedHistory, true);

    // Directories should be gone
    for (const dir of exportDirs) {
      assert.ok(!(await fs.pathExists(dir)), `${dir} should be removed after cleanup`);
    }
  });

  it("removes project entry from export history", async () => {
    const exportsAfter = readExportHistory(CLEANUP_ID);
    assert.equal(exportsAfter.length, 0, "Project should have no export history");
  });

  it("removes an unfinished export folder, also when the project has no history", async () => {
    const crashed = path.join(PUBLISH_DIR, `${CLEANUP_FOLDER}-v3.partial`);
    await fs.outputFile(path.join(crashed, "index.html"), "half an export");

    const result = await cleanupProjectExports(CLEANUP_ID);

    assert.equal(result.deletedHistory, false, "there was no history left to delete");
    assert.equal(result.deletedDirs, 1);
    assert.ok(!(await fs.pathExists(crashed)), "the unfinished folder is removed with the project's exports");
  });

  it("throws for non-existent project (ownership check)", async () => {
    await assert.rejects(
      () => cleanupProjectExports("never-exported-uuid"),
      (err) => err.message.includes("not found"),
    );
  });
});

// ========================================================================
// Markdown export
// ========================================================================

describe("exportProject with markdown", () => {
  before(async () => {
    await cleanExportHistory();
  });

  it("generates .md files alongside HTML when exportMarkdown is true", async () => {
    const res = await callController(exportProject, {
      params: { projectId: PROJECT_ID },
      body: { exportMarkdown: true },
    });
    assert.equal(res._status, 200);
    assert.ok(res._json.success);

    const exportDir = res._json.outputDir;
    const indexMdPath = path.join(exportDir, "index.md");
    const aboutMdPath = path.join(exportDir, "about.md");

    assert.ok(await fs.pathExists(indexMdPath), "index.md should exist");
    assert.ok(await fs.pathExists(aboutMdPath), "about.md should exist");
  });

  it("markdown files contain YAML frontmatter", async () => {
    const rawDir = readExportHistory(PROJECT_ID)[0].outputDir;
    const exportDir = path.isAbsolute(rawDir) ? rawDir : path.join(PUBLISH_DIR, rawDir);
    const indexMd = await fs.readFile(path.join(exportDir, "index.md"), "utf8");
    assert.ok(indexMd.startsWith("---"), "Should start with YAML frontmatter");
    assert.ok(indexMd.includes("title:"), "Should have title in frontmatter");
    assert.ok(indexMd.includes("source_url:"), "Should have source_url section");
  });

  it("HTML contains <link rel=alternate> pointing to the markdown file with absolute URL", async () => {
    const rawDir = readExportHistory(PROJECT_ID)[0].outputDir;
    const exportDir = path.isAbsolute(rawDir) ? rawDir : path.join(PUBLISH_DIR, rawDir);
    const html = await fs.readFile(path.join(exportDir, "index.html"), "utf8");
    assert.ok(html.includes('rel="alternate"'), "Should have alternate link tag");
    assert.ok(html.includes('type="text/markdown"'), "Should specify text/markdown type");
    // Pinned exactly: the markdown alternate is one of the generated absolute
    // addresses and shares the Site URL base helper with the canonicals and the
    // sitemap, so the trailing slash in the stored value cannot change it.
    assert.ok(html.includes(`href="${SITE_URL}/index.md"`), "Should use the absolute URL built from siteUrl");
  });

  it("about.html alternate link points to about.md", async () => {
    const rawDir = readExportHistory(PROJECT_ID)[0].outputDir;
    const exportDir = path.isAbsolute(rawDir) ? rawDir : path.join(PUBLISH_DIR, rawDir);
    const html = await fs.readFile(path.join(exportDir, "about.html"), "utf8");
    assert.ok(html.includes('href="') && html.includes("about.md"), "Should reference about.md");
  });

  it("does not generate .md files when exportMarkdown is false (default)", async () => {
    await cleanExportHistory();
    const res = await callController(exportProject, {
      params: { projectId: PROJECT_ID },
      body: {}, // default — no markdown
    });
    const exportDir = res._json.outputDir;
    const indexMdPath = path.join(exportDir, "index.md");
    assert.ok(!(await fs.pathExists(indexMdPath)), "No .md files without exportMarkdown flag");
  });

  it("HTML does not contain alternate link when exportMarkdown is false", async () => {
    const rawDir = readExportHistory(PROJECT_ID)[0].outputDir;
    const exportDir = path.isAbsolute(rawDir) ? rawDir : path.join(PUBLISH_DIR, rawDir);
    const html = await fs.readFile(path.join(exportDir, "index.html"), "utf8");
    assert.ok(!html.includes('type="text/markdown"'), "No markdown link tag without exportMarkdown");
  });
});

// ========================================================================
// Export with "home" slug treated as index.html
// ========================================================================

describe("home page slug mapping", () => {
  const HOME_SLUG_ID = "home-slug-uuid";
  const HOME_SLUG_FOLDER = "home-slug-project";

  before(async () => {
    await cleanExportHistory();

    const data = await projectRepo.readProjectsData();
    data.projects.push({
      id: HOME_SLUG_ID,
      folderName: HOME_SLUG_FOLDER,
      name: "Home Slug Project",
      theme: "__export_test_theme__",
      siteUrl: "",
      created: new Date().toISOString(),
    });
    await projectRepo.writeProjectsData(data);

    const projDir = getProjectDir(HOME_SLUG_FOLDER);
    const pagesDir = getProjectPagesDir(HOME_SLUG_FOLDER);
    await fs.ensureDir(pagesDir);
    await fs.outputFile(
      getProjectThemeJsonPath(HOME_SLUG_FOLDER),
      JSON.stringify({ settings: {} }, null, 2),
    );

    // Create both index and home pages — "home" should map to index.html
    await fs.writeFile(
      path.join(pagesDir, "index.json"),
      JSON.stringify({
        name: "Index",
        slug: "index",
        widgets: {},
        widgetsOrder: [],
      }),
    );
    await fs.writeFile(
      path.join(pagesDir, "home.json"),
      JSON.stringify({
        name: "Home",
        slug: "home",
        widgets: {},
        widgetsOrder: [],
      }),
    );
    await fs.writeFile(
      path.join(projDir, "layout.liquid"),
      `<!DOCTYPE html><html><head><title>{{ page_title }}</title></head><body>{{ main_content | raw }}</body></html>`,
    );
  });

  after(async () => {
    await fs.remove(getProjectDir(HOME_SLUG_FOLDER));
    const data = await projectRepo.readProjectsData();
    data.projects = data.projects.filter((p) => p.id !== HOME_SLUG_ID);
    await projectRepo.writeProjectsData(data);
  });

  // Both slugs publish as index.html, so the pair is refused rather than one
  // page silently replacing the other.
  it("refuses a project holding both an 'index' and a 'home' page", async () => {
    const res = await callController(exportProject, {
      params: { projectId: HOME_SLUG_ID },
    });
    assert.equal(res._status, 400);
    assert.equal(res._json.error, "Export failed: two homepages");
    assert.match(res._json.message, /The pages include both "index" and "home"/);
  });
});

// ========================================================================
// Export records failed exports
// ========================================================================

describe("export failure recording", () => {
  before(async () => {
    await cleanExportHistory();
  });

  it("records a failed export in history when theme is missing", async () => {
    // Create a project that references a non-existent theme
    const badId = "bad-theme-uuid";
    const badFolder = "bad-theme-project";
    const data = await projectRepo.readProjectsData();
    data.projects.push({
      id: badId,
      folderName: badFolder,
      name: "Bad Theme Project",
      theme: "nonexistent-theme",
      siteUrl: "",
      created: new Date().toISOString(),
    });
    await projectRepo.writeProjectsData(data);

    const projDir = getProjectDir(badFolder);
    const pagesDir = getProjectPagesDir(badFolder);
    await fs.ensureDir(pagesDir);
    // No theme.json — this will cause the export theme read (readThemeDataFromDir) to throw

    const res = await callController(exportProject, {
      params: { projectId: badId },
    });

    // Should be 404 (theme not found) or 500
    assert.ok(res._status === 404 || res._status === 500, `Expected error status, got ${res._status}`);

    // Check that the failure was recorded in export history
    const exports = readExportHistory(badId);
    if (exports.length > 0) {
      const failedExport = exports.find((e) => e.status === "failed");
      assert.ok(failedExport, "Should have a failed export record");
    }

    // Cleanup
    await fs.remove(projDir);
    const data2 = await projectRepo.readProjectsData();
    data2.projects = data2.projects.filter((p) => p.id !== badId);
    await projectRepo.writeProjectsData(data2);
  });
});

// ========================================================================
// File asset export support
// ========================================================================

describe("file asset export", () => {
  before(async () => {
    await cleanExportHistory();

    // Run a fresh export so we have output to inspect
    await callController(exportProject, {
      params: { projectId: PROJECT_ID },
    });
  });

  it("copies used file assets to assets/files/", async () => {
    const exportDir = await getLatestExportDir();
    const pdfPath = path.join(exportDir, "assets", "files", "brochure.pdf");
    assert.ok(await fs.pathExists(pdfPath), "Used PDF should be copied to assets/files/");
    const content = await fs.readFile(pdfPath, "utf8");
    assert.equal(content, "fake-pdf-data", "PDF content should match the source file");
  });

  it("skips unused file assets", async () => {
    const exportDir = await getLatestExportDir();
    const unusedPath = path.join(exportDir, "assets", "files", "unused-doc.pdf");
    assert.ok(!(await fs.pathExists(unusedPath)), "Unused PDF should NOT be copied to export");
  });

  it("rewrites /uploads/files/ paths to assets/files/ in exported HTML", async () => {
    const exportDir = await getLatestExportDir();
    const html = await fs.readFile(path.join(exportDir, "index.html"), "utf8");
    assert.ok(
      html.includes('href="assets/files/brochure.pdf"'),
      "Exported HTML should rewrite /uploads/files/ to assets/files/",
    );
    assert.ok(
      !html.includes("/uploads/files/"),
      "Exported HTML should not contain raw /uploads/files/ storage paths",
    );
  });

  it("rewrites /uploads/images/ paths to assets/images/ in exported HTML", async () => {
    const exportDir = await getLatestExportDir();
    const html = await fs.readFile(path.join(exportDir, "index.html"), "utf8");
    assert.ok(
      !html.includes("/uploads/images/"),
      "Exported HTML should not contain raw /uploads/images/ storage paths",
    );
  });
});

describe("a widget's hidden folder", () => {
  before(async () => {
    await cleanExportHistory();
  });

  it("copies nothing from a widget's hidden folder", async () => {
    // Which of two same-named files is copied last depends on the order a folder
    // is read in, so the copies themselves are checked, not only the result.
    const copy = fs.copy;
    const sources = [];
    mock.method(fs, "copy", async (src, ...rest) => {
      sources.push(String(src));
      return copy(src, ...rest);
    });
    let res;
    try {
      res = await callController(exportProject, { params: { projectId: PROJECT_ID } });
    } finally {
      mock.restoreAll();
    }
    assert.equal(res._status, 200, JSON.stringify(res._json));
    assert.ok(sources.some((src) => path.basename(src) === "hero-slider.css"), "the widget's CSS is copied");
    assert.deepEqual(
      sources.filter((src) => src.split(path.sep).includes(".backup")),
      [],
      "nothing in the widget's hidden folder is copied",
    );
    const published = await fs.readFile(path.join(res._json.outputDir, "assets", "hero-slider.css"), "utf8");
    assert.equal(published, ".hero { display: flex; }");
  });
});

// When the media library can't be read, the export copies every upload instead
// of the used ones: the hidden-entry rule applies there too.
describe("the copy-everything fallbacks for uploads", () => {
  const uploadsDir = () => path.join(getProjectDir(PROJECT_FOLDER), "uploads");
  const hidden = ["images/.hidden-note.txt", "images/.thumbs/hero.jpg", "files/.private.pdf", "files/.drafts/report.pdf"];

  before(async () => {
    await cleanExportHistory();
  });

  it("copies every upload but no hidden file or folder", async () => {
    for (const rel of hidden) await fs.outputFile(path.join(uploadsDir(), rel), "hidden");
    const { getDb } = await import("../db/index.js");
    getDb().exec("ALTER TABLE media_files RENAME TO media_files_unreadable");
    let res;
    try {
      res = await callController(exportProject, { params: { projectId: PROJECT_ID } });
    } finally {
      getDb().exec("ALTER TABLE media_files_unreadable RENAME TO media_files");
      for (const rel of hidden) await fs.remove(path.join(uploadsDir(), rel.split("/").slice(0, 2).join("/")));
    }
    assert.equal(res._status, 200, JSON.stringify(res._json));
    const assetsDir = path.join(res._json.outputDir, "assets");
    assert.ok(await fs.pathExists(path.join(assetsDir, "images", "unused.png")), "the fallback copied every image");
    assert.ok(await fs.pathExists(path.join(assetsDir, "files", "unused-doc.pdf")), "the fallback copied every file");
    for (const rel of hidden) {
      assert.ok(!(await fs.pathExists(path.join(assetsDir, rel))), `${rel} is not published`);
    }
    assert.ok(!(await fs.pathExists(path.join(assetsDir, "images", ".thumbs"))));
    assert.ok(!(await fs.pathExists(path.join(assetsDir, "files", ".drafts"))));
  });
});

// A page file whose order names a widget more than once (written by hand, or
// restored from a backup) renders it once.
describe("exportProject — a page order that names a widget more than once", () => {
  const repeatsPage = () => path.join(getProjectPagesDir(PROJECT_FOLDER), "repeats.json");
  after(async () => {
    await fs.remove(repeatsPage());
  });

  it("renders the widget once", async () => {
    await fs.writeFile(
      repeatsPage(),
      JSON.stringify({
        name: "Repeats",
        slug: "repeats",
        uuid: "page-uuid-repeats",
        widgets: { "link-1": { type: "core-link", settings: { href: "/contact.html", text: "Only once, please" } } },
        widgetsOrder: ["link-1", "link-1", "link-1"],
      }),
    );
    const res = await callController(exportProject, { params: { projectId: PROJECT_ID } });
    assert.equal(res._status, 200, JSON.stringify(res._json));
    const html = await fs.readFile(path.join(await getLatestExportDir(), "repeats.html"), "utf8");
    assert.equal(html.split("Only once, please").length - 1, 1);
  });
});

// Export renders a page's widgets as the editor's preview does: the ones its order
// names that the page holds itself, never one stored under the header's or footer's
// id or an inherited name; with no order list at all, the page's widgets in their own
// order. The transparent header follows the first widget shown.
describe("exportProject — which widgets a page renders", () => {
  const pageFile = () => path.join(getProjectPagesDir(PROJECT_FOLDER), "which.json");
  const headerFile = () => path.join(getProjectPagesDir(PROJECT_FOLDER), "global", "header.json");
  const leadDir = () => path.join(getProjectDir(PROJECT_FOLDER), "widgets", "lead");
  let header;
  before(async () => {
    header = await fs.readFile(headerFile(), "utf8");
    await fs.outputFile(path.join(leadDir(), "widget.liquid"), "<section>Lead widget</section>");
    await fs.outputFile(
      path.join(leadDir(), "schema.json"),
      JSON.stringify({ name: "lead", supportsTransparentHeader: true, settings: [] }),
    );
  });
  after(async () => {
    await fs.remove(pageFile());
    await fs.remove(leadDir());
    await fs.writeFile(headerFile(), header);
  });

  const link = (text) => ({ type: "core-link", settings: { href: "/contact.html", text } });
  const exportPage = async (fields) => {
    await fs.writeFile(
      pageFile(),
      JSON.stringify({ name: "Which", slug: "which", uuid: "page-uuid-which", widgets: {}, ...fields }),
    );
    const res = await callController(exportProject, { params: { projectId: PROJECT_ID } });
    assert.equal(res._status, 200, JSON.stringify(res._json));
    return fs.readFile(path.join(await getLatestExportDir(), "which.html"), "utf8");
  };

  it("leaves out an inherited name instead of an error placeholder", async () => {
    const html = await exportPage({ widgets: { a: link("Shown link") }, widgetsOrder: ["constructor", "a"] });
    assert.match(html, /Shown link/);
    assert.doesNotMatch(html, /data-widget-id="constructor"/);
  });

  // A hand-made file can hold anything in the order; an entry that isn't an id is
  // skipped, never a crash of the whole export.
  it("skips an order entry that isn't an id", async () => {
    const html = await exportPage({ widgets: { a: link("Shown link") }, widgetsOrder: [{ toString: null }, 7, "a"] });
    assert.match(html, /Shown link/);
  });

  it("renders the page's widgets in their own order when it has no order list", async () => {
    const html = await exportPage({ widgets: { a: link("First link"), header: link("Hidden link"), b: link("Second link") } });
    assert.match(html, /First link[\s\S]*Second link/);
    assert.doesNotMatch(html, /Hidden link/);
  });

  it("makes the header transparent by the first widget shown", async () => {
    await fs.writeFile(headerFile(), JSON.stringify({ type: "core-spacer", settings: { height: 10, transparent_on_hero: true } }));
    const html = await exportPage({
      widgets: { header: link("Hidden link"), first: { type: "lead", settings: {} } },
      widgetsOrder: ["gone", "header", "first"],
    });
    assert.match(html, /<body class="[^"]*transparent-header/);
  });
});
