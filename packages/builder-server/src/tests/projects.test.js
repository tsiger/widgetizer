/**
 * Project CRUD Test Suite
 *
 * Tests project creation, reading, updating, deletion, duplication, and
 * active project management through the actual controller functions.
 *
 * Uses an isolated DATA_DIR and THEMES_SEED_DIR so tests never touch real data.
 *
 * Run with: node --test server/tests/projects.test.js
 */

import { describe, it, before, after, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "fs-extra";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";

// ============================================================================
// Isolated test environment
// ============================================================================

// Create a temporary directory tree for each run
const TEST_ROOT = path.join(os.tmpdir(), `widgetizer-project-test-${Date.now()}`);
const TEST_DATA_DIR = path.join(TEST_ROOT, "data");
const TEST_THEMES_DIR = path.join(TEST_ROOT, "themes");

// Override env BEFORE importing any server modules
process.env.DATA_ROOT = TEST_DATA_DIR;
process.env.THEMES_ROOT = TEST_THEMES_DIR;
process.env.NODE_ENV = "test";

// Now import server modules — they'll use our overridden paths
const { DATA_DIR, THEMES_SEED_DIR, getThemeDir, getProjectDir, getProjectPagesDir, getProjectMenusDir } =
  await import("../config.js");

const { LocalAssetStorageAdapter, LocalStorageAdapter } = await import("@widgetizer/adapters-local");

const {
  getAllProjects,
  getActiveProject,
  createProject,
  setActiveProject,
  updateProject,
  deleteProject,
  duplicateProject,
  exportProject,
  importProject,
  toggleProjectThemeUpdates,
} = await import("../controllers/projectController.js");
const { closeDb } = await import("../db/index.js");
const projectRepo = await import("../db/repositories/projectRepository.js");
const mediaRepo = await import("../db/repositories/mediaRepository.js");
const { PassThrough } = await import("node:stream");
const AdmZip = await import("adm-zip");
const { renderPageLayout } = await import("@widgetizer/render-engine");

// ============================================================================
// Global setup & teardown
// ============================================================================

before(async () => {
  // Verify our env override worked
  assert.equal(DATA_DIR, TEST_DATA_DIR, "DATA_DIR should use test override");
  assert.equal(THEMES_SEED_DIR, TEST_THEMES_DIR, "THEMES_SEED_DIR should use test override");

  await fs.ensureDir(TEST_DATA_DIR);
  await fs.ensureDir(TEST_THEMES_DIR);
});

after(async () => {
  closeDb();
  await fs.remove(TEST_ROOT);
});

// ============================================================================
// Test helpers
// ============================================================================

const TEST_THEME_ID = "__test_theme__";
const BLANK_PRESET_THEME_ID = "__blank_preset_theme__";

/** Create a minimal theme with templates and menus for project creation */
async function createTestTheme(themeId = "__test_theme__") {
  const themeDir = getThemeDir(themeId);
  await fs.ensureDir(themeDir);

  // theme.json
  await fs.writeJson(path.join(themeDir, "theme.json"), {
    name: "Test Theme",
    version: "1.0.0",
    settings: {
      global: {
        colors: [{ id: "primary", label: "Primary", default: "#000" }],
      },
    },
  });

  // layout.liquid
  await fs.writeFile(path.join(themeDir, "layout.liquid"), "<html><body>{{ content }}</body></html>");

  // templates/
  await fs.ensureDir(path.join(themeDir, "templates"));
  await fs.writeJson(path.join(themeDir, "templates", "index.json"), {
    name: "Home",
    slug: "index",
    widgets: {},
  });
  await fs.writeJson(path.join(themeDir, "templates", "about.json"), {
    name: "About",
    slug: "about",
    widgets: {},
  });

  // templates/global/
  await fs.ensureDir(path.join(themeDir, "templates", "global"));
  await fs.writeJson(path.join(themeDir, "templates", "global", "header.json"), {
    type: "header",
    widgets: {},
  });
  await fs.writeJson(path.join(themeDir, "templates", "global", "footer.json"), {
    type: "footer",
    widgets: {},
  });

  // menus/
  await fs.ensureDir(path.join(themeDir, "menus"));
  await fs.writeJson(path.join(themeDir, "menus", "main-menu.json"), {
    id: "main-menu",
    name: "Main Menu",
    items: [
      { id: "item_1", label: "Home", link: "index.html" },
      { id: "item_2", label: "About", link: "about.html" },
    ],
  });

  // assets/
  await fs.ensureDir(path.join(themeDir, "assets"));
  await fs.writeFile(path.join(themeDir, "assets", "base.css"), "body { margin: 0; }");

  // widgets/
  await fs.ensureDir(path.join(themeDir, "widgets", "hero"));
  await fs.writeJson(path.join(themeDir, "widgets", "hero", "schema.json"), { name: "Hero", version: "1.0.0" });

  return themeId;
}

/** Create a theme whose root is blank and demo content lives in presets/ */
async function createBlankPresetTheme(themeId = BLANK_PRESET_THEME_ID) {
  const themeDir = getThemeDir(themeId);
  await fs.ensureDir(themeDir);

  await fs.writeJson(path.join(themeDir, "theme.json"), {
    name: "Blank Preset Theme",
    version: "1.0.0",
    settings: {
      global: {
        colors: [
          { id: "standard_accent", label: "Accent", default: "#111111" },
        ],
      },
    },
  });

  await fs.writeFile(path.join(themeDir, "layout.liquid"), "<html><body>{{ main_content | raw }}</body></html>");
  await fs.ensureDir(path.join(themeDir, "assets"));
  await fs.writeFile(path.join(themeDir, "assets", "base.css"), "body { margin: 0; }");
  await fs.ensureDir(path.join(themeDir, "widgets", "hero"));
  await fs.writeJson(path.join(themeDir, "widgets", "hero", "schema.json"), { name: "Hero", version: "1.0.0" });
  await fs.outputJson(path.join(themeDir, "templates", "global", "header.json"), {
    type: "header",
    settings: {
      logoText: "Arch",
      headerNavigation: "",
      ctaButtonLink: { href: "", text: "", target: "_self" },
    },
  });
  await fs.outputJson(path.join(themeDir, "templates", "global", "footer.json"), {
    type: "footer",
    settings: {
      copyright: "Built with Widgetizer",
      color_scheme: "standard",
    },
    blocks: {},
    blocksOrder: [],
  });

  await fs.outputJson(path.join(themeDir, "presets", "presets.json"), {
    default: "blank",
    presets: [
      { id: "blank", name: "Blank" },
      { id: "consulting", name: "Consulting" },
    ],
  });
  await fs.outputJson(path.join(themeDir, "presets", "blank", "preset.json"), {
    settings: {
      standard_accent: "#111111",
    },
  });
  await fs.outputJson(path.join(themeDir, "presets", "consulting", "preset.json"), {
    settings: {
      standard_accent: "#ff3366",
    },
  });
  await fs.outputJson(path.join(themeDir, "presets", "consulting", "templates", "index.json"), {
    name: "Home",
    slug: "index",
    widgets: {},
  });
  await fs.outputJson(path.join(themeDir, "presets", "consulting", "templates", "global", "header.json"), {
    type: "header",
    widgets: {},
  });
  await fs.outputJson(path.join(themeDir, "presets", "consulting", "templates", "global", "footer.json"), {
    type: "footer",
    widgets: {},
  });
  await fs.outputJson(path.join(themeDir, "presets", "consulting", "menus", "main-menu.json"), {
    id: "main-menu",
    name: "Main Menu",
    items: [
      { id: "item_1", label: "Home", link: "index.html" },
    ],
  });

  return themeId;
}

/** Build a mock Express req object */
function mockReq({ params = {}, body = {}, file = null } = {}) {
  return {
    params,
    body,
    file,
    app: { locals: {} },
    // setupBuilderServer attaches the adapter set to EVERY request reaching these
    // routers, so handlers may use it without a scope-resolving middleware — the
    // identity logo check does, to confirm a picked file still exists.
    adapters: {
      assetStorage: new LocalAssetStorageAdapter({ dataRoot: TEST_DATA_DIR }),
      storage: new LocalStorageAdapter({ dataRoot: TEST_DATA_DIR }),
    },
    // express-validator needs these to exist
    [Symbol.for("express-validator#contexts")]: [],
  };
}

/** Build a mock Express res object that captures the response */
function mockRes() {
  const res = {
    _status: 200,
    _json: null,
    _headers: {},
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
    setHeader(key, value) {
      res._headers[key] = value;
      return res;
    },
  };
  return res;
}

/**
 * Helper to call a controller function that uses express-validator.
 * We bypass validation and call the controller directly (the route layer
 * handles validation in production; here we test the controller logic).
 */
async function callController(controllerFn, { params, body, file } = {}) {
  const req = mockReq({ params, body, file });
  const res = mockRes();
  await controllerFn(req, res);
  return res;
}

/** Reset projects to a clean state */
async function resetProjects() {
  const projectsDir = path.join(DATA_DIR, "projects");
  await fs.ensureDir(projectsDir);
  await projectRepo.writeProjectsData({ projects: [], activeProjectId: null });
}

/** Helper: create a project and return the response data */
async function createTestProject(name = "Test Project", extraBody = {}) {
  const res = await callController(createProject, {
    body: { name, description: "A test project", theme: TEST_THEME_ID, ...extraBody },
  });
  assert.equal(res._status, 201, `Expected 201 creating "${name}", got ${res._status}: ${JSON.stringify(res._json)}`);
  return res._json;
}

/** Reusable media fixture for testing export/import/duplicate */
function createTestMediaData() {
  return {
    files: [
      {
        id: "test-media-1",
        filename: "photo.jpg",
        originalName: "photo.jpg",
        type: "image/jpeg",
        size: 50000,
        uploaded: "2025-01-01T00:00:00.000Z",
        path: "/uploads/images/photo.jpg",
        metadata: { alt: "A photo", title: "Photo" },
        width: 800,
        height: 600,
        sizes: {
          thumb: { path: "/uploads/images/photo-thumb.jpg", width: 150, height: 112 },
        },
        usedIn: ["page:index"],
      },
      {
        id: "test-media-2",
        filename: "banner.png",
        originalName: "banner.png",
        type: "image/png",
        size: 120000,
        uploaded: "2025-01-01T00:00:00.000Z",
        path: "/uploads/images/banner.png",
        metadata: { alt: "Banner", title: "Site Banner" },
        width: 1920,
        height: 400,
        sizes: {},
        usedIn: [],
      },
    ],
  };
}

/**
 * Build a mock Express response that behaves as a writable stream.
 * `archiver` calls archive.pipe(res), so res must support write/end/on.
 * After the stream ends, call getBuffer() to retrieve the full ZIP data.
 */
function mockStreamRes() {
  const stream = new PassThrough();
  const chunks = [];
  stream.on("data", (chunk) => chunks.push(chunk));

  const res = Object.assign(stream, {
    _status: 200,
    _json: null,
    _headers: {},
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
    setHeader(key, value) {
      res._headers[key] = value;
      return res;
    },
    getBuffer() {
      return Buffer.concat(chunks);
    },
  });
  return res;
}

/** Wait for a stream to finish (the archive pipes and then calls end) */
function waitForStreamEnd(stream) {
  return new Promise((resolve, reject) => {
    stream.on("finish", resolve);
    stream.on("error", reject);
  });
}

/** Helper: export a project and return { res, zip, manifest } */
async function exportTestProject(projectId) {
  const req = mockReq({ params: { projectId } });
  const res = mockStreamRes();
  const done = waitForStreamEnd(res);
  await exportProject(req, res);
  await done;

  const buffer = res.getBuffer();
  const zip = new AdmZip.default(buffer);
  const manifestEntry = zip.getEntry("project-export.json");
  const manifest = manifestEntry ? JSON.parse(manifestEntry.getData().toString("utf8")) : null;
  return { res, zip, manifest };
}

/** Write a ZIP buffer to a temp file and return a multer-like file descriptor */
function zipBufferToTempFile(buf) {
  const tmpPath = path.join(DATA_DIR, "temp", `test-import-${Date.now()}-${Math.random().toString(36).slice(2)}.zip`);
  fs.ensureDirSync(path.dirname(tmpPath));
  fs.writeFileSync(tmpPath, buf);
  return { path: tmpPath, size: buf.length };
}

/** Helper: build a ZIP with a manifest and optional extra files, written to a temp file */
function buildImportZip(manifestObj, extraFiles = {}) {
  const zip = new AdmZip.default();
  zip.addFile("project-export.json", Buffer.from(JSON.stringify(manifestObj, null, 2)));
  for (const [name, content] of Object.entries(extraFiles)) {
    zip.addFile(name, Buffer.from(typeof content === "string" ? content : JSON.stringify(content, null, 2)));
  }
  const buf = zip.toBuffer();
  const tmpPath = path.join(DATA_DIR, "temp", `test-import-${Date.now()}-${Math.random().toString(36).slice(2)}.zip`);
  fs.ensureDirSync(path.dirname(tmpPath));
  fs.writeFileSync(tmpPath, buf);
  return { path: tmpPath, size: buf.length };
}

// ============================================================================
// Setup
// ============================================================================

before(async () => {
  await fs.ensureDir(DATA_DIR);
  await createTestTheme();
  await createBlankPresetTheme();
});

// ============================================================================
// Tests
// ============================================================================

// ---------------------------------------------------------------------------
// readProjectsData / writeProjectsData (low-level)
// ---------------------------------------------------------------------------

describe("readProjectsData / writeProjectsData", () => {
  beforeEach(async () => {
    await resetProjects();
  });

  it("returns empty array when no projects exist", async () => {
    const data = await projectRepo.readProjectsData();
    assert.deepEqual(data.projects, []);
    assert.equal(data.activeProjectId, null);
  });

  it("returns empty data from a clean database", async () => {
    const data = await projectRepo.readProjectsData();
    assert.deepEqual(data.projects, []);
    assert.equal(data.activeProjectId, null);
  });

  it("round-trips data through write then read", async () => {
    const now = new Date().toISOString();
    const testData = {
      projects: [{
        id: "abc-test",
        name: "Round Trip Test",
        folderName: "round-trip-test",
        description: "",
        siteTitle: "",
        theme: null,
        themeVersion: null,
        preset: null,
        receiveThemeUpdates: false,
        siteUrl: "",
        cleanUrls: false,
        siteIdentity: { category: "bakery", text: { publicName: "Crumbly" } },
        defaultLanguage: "en",
        languages: [],
        created: now,
        updated: now,
      }],
      activeProjectId: "abc-test",
    };
    await projectRepo.writeProjectsData(testData);
    const readBack = await projectRepo.readProjectsData();
    assert.deepEqual(readBack, testData);
  });
});

// ---------------------------------------------------------------------------
// Create Project
// ---------------------------------------------------------------------------

describe("createProject", () => {
  beforeEach(async () => {
    await resetProjects();
    // Clean up any leftover project directories
    const projectsDir = path.join(DATA_DIR, "projects");
    const entries = await fs.readdir(projectsDir);
    for (const entry of entries) {
      await fs.remove(path.join(projectsDir, entry));
    }
  });

  it("creates a project with correct metadata", async () => {
    const project = await createTestProject("My Website");

    assert.ok(project.id, "should have a UUID");
    assert.equal(project.name, "My Website");
    assert.equal(project.description, "A test project");
    assert.equal(project.theme, TEST_THEME_ID);
    assert.equal(project.themeVersion, "1.0.0");
    assert.ok(project.created);
    assert.ok(project.updated);
  });

  it("generates a folderName from the project name", async () => {
    const project = await createTestProject("My Cool Website");
    assert.match(project.folderName, /^my-cool-website/);
  });

  it("uses provided folderName when given", async () => {
    const project = await createTestProject("My Website", { folderName: "custom-folder" });
    assert.equal(project.folderName, "custom-folder");
  });

  it("creates the project directory on disk", async () => {
    const project = await createTestProject("Disk Check");
    const dir = getProjectDir(project.folderName);
    assert.ok(await fs.pathExists(dir));
  });

  it("copies theme files to project directory", async () => {
    const project = await createTestProject("Theme Copy");
    const dir = getProjectDir(project.folderName);

    // theme.json should be copied
    assert.ok(await fs.pathExists(path.join(dir, "theme.json")));
    // layout.liquid should be copied
    assert.ok(await fs.pathExists(path.join(dir, "layout.liquid")));
    // assets should be copied
    assert.ok(await fs.pathExists(path.join(dir, "assets", "base.css")));
    // widgets should be copied
    assert.ok(await fs.pathExists(path.join(dir, "widgets", "hero", "schema.json")));
  });

  it("creates pages from templates (NOT a copy of templates/)", async () => {
    const project = await createTestProject("Pages Check");
    const pagesDir = getProjectPagesDir(project.folderName);

    // Pages should exist
    assert.ok(await fs.pathExists(path.join(pagesDir, "index.json")));
    assert.ok(await fs.pathExists(path.join(pagesDir, "about.json")));

    // templates/ directory should NOT exist in the project
    const dir = getProjectDir(project.folderName);
    assert.ok(!(await fs.pathExists(path.join(dir, "templates"))), "templates/ should be excluded from project");
  });

  it("pages have UUIDs and timestamps", async () => {
    const project = await createTestProject("UUID Check");
    const pagesDir = getProjectPagesDir(project.folderName);

    const indexPage = await fs.readJson(path.join(pagesDir, "index.json"));
    assert.ok(indexPage.uuid, "page should have a uuid");
    assert.ok(indexPage.created, "page should have a created timestamp");
    assert.ok(indexPage.updated, "page should have an updated timestamp");
    assert.equal(indexPage.slug, "index");
  });

  it("copies global widgets (header/footer)", async () => {
    const project = await createTestProject("Globals Check");
    const pagesDir = getProjectPagesDir(project.folderName);

    assert.ok(await fs.pathExists(path.join(pagesDir, "global", "header.json")));
    assert.ok(await fs.pathExists(path.join(pagesDir, "global", "footer.json")));
  });

  it("copies menus and enriches with pageUuid", async () => {
    const project = await createTestProject("Menus Check");
    const menusDir = getProjectMenusDir(project.folderName);

    assert.ok(await fs.pathExists(path.join(menusDir, "main-menu.json")));

    const menu = await fs.readJson(path.join(menusDir, "main-menu.json"));
    assert.ok(menu.items.length > 0);

    // Menu items that link to internal pages should have pageUuid
    const homeItem = menu.items.find((i) => i.link === "index.html");
    if (homeItem) {
      assert.ok(homeItem.pageUuid, "menu item linking to index.html should have pageUuid");
    }
  });

  it("sets first project as active automatically", async () => {
    const project = await createTestProject("First Project");
    assert.equal(project.wasSetAsActive, true);

    const data = await projectRepo.readProjectsData();
    assert.equal(data.activeProjectId, project.id);
  });

  it("does NOT change active project when creating a second project", async () => {
    const first = await createTestProject("First");
    const second = await createTestProject("Second");

    const data = await projectRepo.readProjectsData();
    assert.equal(data.activeProjectId, first.id, "active should still be the first project");
    assert.notEqual(second.wasSetAsActive, true);
  });

  it("auto-suffixes duplicate project names (case-insensitive)", async () => {
    await createTestProject("Unique Name");

    const res = await callController(createProject, {
      body: { name: "unique name", description: "", theme: TEST_THEME_ID },
    });
    assert.equal(res._status, 201);
    assert.equal(res._json.name, "unique name (Copy)");
    // Folder is derived from the resolved name when none is provided, so it
    // mirrors the "(Copy)" suffix in slug form rather than a numeric suffix.
    assert.equal(res._json.folderName, "unique-name-copy");
  });

  it("increments copy number on repeated name collisions", async () => {
    await createTestProject("Acme Site");
    const second = await createTestProject("Acme Site");
    assert.equal(second.name, "Acme Site (Copy)");
    const third = await createTestProject("Acme Site");
    assert.equal(third.name, "Acme Site (Copy 2)");
  });

  it("auto-suffixes duplicate folderNames", async () => {
    await createTestProject("Project A", { folderName: "my-folder" });

    const res = await callController(createProject, {
      body: { name: "Project B", description: "", theme: TEST_THEME_ID, folderName: "my-folder" },
    });
    assert.equal(res._status, 201);
    assert.equal(res._json.name, "Project B");
    assert.equal(res._json.folderName, "my-folder-1");
  });

  it("rejects invalid folderName characters", async () => {
    const res = await callController(createProject, {
      body: { name: "Bad Folder", description: "", theme: TEST_THEME_ID, folderName: "BAD_Folder!" },
    });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /lowercase/i);
  });

  it("fails when theme does not exist", async () => {
    const res = await callController(createProject, {
      body: { name: "No Theme", description: "", theme: "nonexistent-theme" },
    });
    assert.equal(res._status, 500);
    assert.match(res._json.error, /failed/i);
  });

  it("stores themeVersion from theme.json", async () => {
    const project = await createTestProject("Version Check");
    assert.equal(project.themeVersion, "1.0.0");
  });

  it("stores receiveThemeUpdates flag", async () => {
    const project = await createTestProject("Updates Flag", { receiveThemeUpdates: true });
    assert.equal(project.receiveThemeUpdates, true);
  });

  it("rejects non-boolean receiveThemeUpdates on create", async () => {
    const res = await callController(createProject, {
      body: { name: "String Updates Flag", description: "", theme: TEST_THEME_ID, receiveThemeUpdates: "false" },
    });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /receiveThemeUpdates.*boolean/i);
  });

  it("stores cleanUrls flag (defaults to false)", async () => {
    const defaulted = await createTestProject("Clean URLs Default");
    assert.equal(defaulted.cleanUrls, false);
    const enabled = await createTestProject("Clean URLs On", { cleanUrls: true });
    assert.equal(enabled.cleanUrls, true);
  });

  it("rejects non-boolean cleanUrls on create", async () => {
    const res = await callController(createProject, {
      body: { name: "String Clean URLs", description: "", theme: TEST_THEME_ID, cleanUrls: "yes" },
    });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /cleanUrls.*boolean/i);
  });

  it("rejects a non-string description, siteTitle or siteUrl on create without scaffolding a folder", async () => {
    for (const [field, value] of [["description", { text: "x" }], ["siteTitle", 42], ["siteUrl", 42]]) {
      const res = await callController(createProject, {
        body: { name: `Typed ${field}`, description: "", theme: TEST_THEME_ID, [field]: value },
      });
      assert.equal(res._status, 400);
      assert.match(res._json.error, new RegExp(`${field}.*string`, "i"));
    }
    assert.equal(projectRepo.getAllProjects().length, 0);
    assert.deepEqual(await fs.readdir(path.join(DATA_DIR, "projects")), []);
  });

  it("clears siteTitle when sent as null", async () => {
    const project = await createTestProject("Null Title", { siteTitle: "Before" });
    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Null Title", siteTitle: null },
    });
    assert.equal(res._status, 200);
    assert.equal(res._json.siteTitle, "");
  });

  it("stores siteTitle", async () => {
    const project = await createTestProject("Site Title Project", { siteTitle: "Widgetizer Demo" });
    assert.equal(project.siteTitle, "Widgetizer Demo");
  });

  it("supports a blank preset with no starter pages or menus and minimal global widgets", async () => {
    const res = await callController(createProject, {
      body: {
        name: "Blank Preset Project",
        description: "A blank preset project",
        theme: BLANK_PRESET_THEME_ID,
        preset: "blank",
      },
    });
    assert.equal(res._status, 201);
    assert.equal(res._json.preset, "blank");

    const projectDir = getProjectDir(res._json.folderName);
    const pagesDir = getProjectPagesDir(res._json.folderName);
    assert.ok(await fs.pathExists(projectDir));
    assert.ok(await fs.pathExists(path.join(pagesDir, "global", "header.json")));
    assert.ok(await fs.pathExists(path.join(pagesDir, "global", "footer.json")));
    const pageEntries = await fs.readdir(pagesDir, { withFileTypes: true });
    const rootPageFiles = pageEntries.filter((entry) => entry.isFile() && entry.name.endsWith(".json"));
    assert.equal(rootPageFiles.length, 0);
    assert.ok(!(await fs.pathExists(getProjectMenusDir(res._json.folderName))));
  });

  it("creates preset-backed starter content when a non-blank preset is selected", async () => {
    const res = await callController(createProject, {
      body: {
        name: "Consulting Preset Project",
        description: "A consulting preset project",
        theme: BLANK_PRESET_THEME_ID,
        preset: "consulting",
      },
    });
    assert.equal(res._status, 201);
    assert.equal(res._json.preset, "consulting");

    const pagesDir = getProjectPagesDir(res._json.folderName);
    const menusDir = getProjectMenusDir(res._json.folderName);
    assert.ok(await fs.pathExists(path.join(pagesDir, "index.json")));
    assert.ok(await fs.pathExists(path.join(pagesDir, "global", "header.json")));
    assert.ok(await fs.pathExists(path.join(menusDir, "main-menu.json")));

    const menu = await fs.readJson(path.join(menusDir, "main-menu.json"));
    assert.ok(menu.items[0].pageUuid, "consulting preset menu should be enriched with pageUuid");

    const projectTheme = await fs.readJson(path.join(getProjectDir(res._json.folderName), "theme.json"));
    const accent = projectTheme.settings.global.colors.find((setting) => setting.id === "standard_accent");
    assert.equal(accent.default, "#ff3366");
  });

  it("defaults receiveThemeUpdates to false", async () => {
    const project = await createTestProject("No Updates Flag");
    assert.equal(project.receiveThemeUpdates, false);
  });

  it("does not include a 'slug' property in the response", async () => {
    const project = await createTestProject("No Slug");
    assert.equal("slug" in project, false, "created project should not have a slug property");
  });

  it("preserves special characters in name without HTML-encoding", async () => {
    const name = 'Test & Site #1 \u2014 "Quotes"';
    const project = await createTestProject(name);
    assert.equal(project.name, name, "name should not be HTML-encoded");
    assert.ok(!project.name.includes("&amp;"), "ampersand should not be encoded");
    assert.ok(!project.name.includes("&quot;"), "quotes should not be encoded");
  });

  it("rejects empty name (e.g. after HTML tags are stripped)", async () => {
    const res = await callController(createProject, {
      body: { name: "", description: "", theme: TEST_THEME_ID },
    });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /name.*required/i);
  });

  it("rejects whitespace-only name", async () => {
    const res = await callController(createProject, {
      body: { name: "   ", description: "", theme: TEST_THEME_ID },
    });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /name.*required/i);
  });

  it("strips HTML from siteUrl", async () => {
    const project = await createTestProject("SiteUrl Sanitize", {
      siteUrl: 'https://example.com/<script>alert(1)</script>',
    });
    assert.ok(!project.siteUrl.includes("<script>"), "siteUrl should not contain script tags");
    assert.ok(project.siteUrl.includes("https://example.com/"), "siteUrl should preserve the valid URL part");
  });

  it("rejects an invalid siteUrl (PROJ-019)", async () => {
    const res = await callController(createProject, {
      body: { name: "Bad URL Project", description: "", theme: TEST_THEME_ID, siteUrl: "not a url" },
    });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /site address|valid url/i);
  });

  it("accepts an empty siteUrl (optional field)", async () => {
    const project = await createTestProject("Empty SiteUrl", { siteUrl: "" });
    assert.equal(project.siteUrl, "");
  });

  it("accepts a valid siteUrl", async () => {
    const project = await createTestProject("Valid SiteUrl", { siteUrl: "https://mysite.com" });
    assert.equal(project.siteUrl, "https://mysite.com");
  });

  it("strips HTML from siteTitle", async () => {
    const project = await createTestProject("SiteTitle Sanitize", {
      siteTitle: 'My Site <script>alert(1)</script>',
    });
    assert.ok(!project.siteTitle.includes("<script>"), "siteTitle should not contain script tags");
    assert.ok(project.siteTitle.includes("My Site"), "siteTitle should preserve the valid text");
  });
});

// ---------------------------------------------------------------------------
// Get All Projects / Get Active Project
// ---------------------------------------------------------------------------

describe("getAllProjects / getActiveProject", () => {
  beforeEach(async () => {
    await resetProjects();
    // Clean up project dirs
    const projectsDir = path.join(DATA_DIR, "projects");
    const entries = await fs.readdir(projectsDir);
    for (const entry of entries) {
      await fs.remove(path.join(projectsDir, entry));
    }
  });

  it("getAllProjects returns empty array when no projects", async () => {
    const res = await callController(getAllProjects);
    assert.equal(res._status, 200);
    assert.deepEqual(res._json, []);
  });

  it("getAllProjects returns all created projects", async () => {
    await createTestProject("Project A");
    await createTestProject("Project B");

    const res = await callController(getAllProjects);
    assert.equal(res._json.length, 2);
  });

  it("getAllProjects enriches with themeName", async () => {
    await createTestProject("Enriched");

    const res = await callController(getAllProjects);
    assert.equal(res._json[0].themeName, "Test Theme");
  });

  it("getAllProjects names the theme from the project's own copy, or by its folder when the name isn't text", async () => {
    const created = await createTestProject("Own Copy");
    const themeJson = path.join(getProjectDir(created.folderName), "theme.json");
    const themeNameWith = async (name) => {
      await fs.writeJson(themeJson, { name, version: "1.0.0" });
      return (await callController(getAllProjects))._json[0].themeName;
    };

    assert.equal(await themeNameWith("Renamed Theme"), "Renamed Theme");
    assert.equal(await themeNameWith({ en: "Theme" }), created.theme);
    await fs.remove(themeJson);
    assert.equal((await callController(getAllProjects))._json[0].themeName, created.theme);
  });

  it("getActiveProject returns the active project", async () => {
    const created = await createTestProject("Active One");

    const res = await callController(getActiveProject);
    assert.equal(res._json.id, created.id);
    assert.equal(res._json.name, "Active One");
  });

  it("getActiveProject returns null when no projects exist", async () => {
    const res = await callController(getActiveProject);
    assert.equal(res._json, null);
  });
});

// ---------------------------------------------------------------------------
// Set Active Project
// ---------------------------------------------------------------------------

describe("setActiveProject", () => {
  beforeEach(async () => {
    await resetProjects();
    const projectsDir = path.join(DATA_DIR, "projects");
    const entries = await fs.readdir(projectsDir);
    for (const entry of entries) {
      await fs.remove(path.join(projectsDir, entry));
    }
  });

  it("switches the active project", async () => {
    const first = await createTestProject("First");
    const second = await createTestProject("Second");

    // Active should be first
    let data = await projectRepo.readProjectsData();
    assert.equal(data.activeProjectId, first.id);

    // Switch to second
    const res = await callController(setActiveProject, { params: { id: second.id } });
    assert.equal(res._status, 200);

    data = await projectRepo.readProjectsData();
    assert.equal(data.activeProjectId, second.id);
  });

  it("returns 404 for non-existent project ID", async () => {
    await createTestProject("Only One");

    const res = await callController(setActiveProject, { params: { id: "non-existent-uuid" } });
    assert.equal(res._status, 404);
  });
});

// ---------------------------------------------------------------------------
// Update Project
// ---------------------------------------------------------------------------

describe("updateProject", () => {
  let project;

  beforeEach(async () => {
    await resetProjects();
    const projectsDir = path.join(DATA_DIR, "projects");
    const entries = await fs.readdir(projectsDir);
    for (const entry of entries) {
      await fs.remove(path.join(projectsDir, entry));
    }
    project = await createTestProject("Original Name");
  });

  it("updates project name", async () => {
    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Updated Name" },
    });
    assert.equal(res._status, 200);
    assert.equal(res._json.name, "Updated Name");

    // Verify persisted
    const data = await projectRepo.readProjectsData();
    assert.equal(data.projects[0].name, "Updated Name");
  });

  it("updates project description", async () => {
    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Original Name", description: "New description" },
    });
    assert.equal(res._json.description, "New description");
  });

  it("updates siteUrl", async () => {
    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Original Name", siteUrl: "https://example.com" },
    });
    assert.equal(res._json.siteUrl, "https://example.com");
  });

  it("updates siteTitle", async () => {
    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Original Name", siteTitle: "Updated Site Title" },
    });
    assert.equal(res._json.siteTitle, "Updated Site Title");
  });

  it("clears siteUrl when set to empty string", async () => {
    // First set it
    await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Original Name", siteUrl: "https://example.com" },
    });
    // Then clear it
    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Original Name", siteUrl: "" },
    });
    assert.equal(res._json.siteUrl, "");
  });

  it("preserves ID across updates", async () => {
    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "New Name" },
    });
    assert.equal(res._json.id, project.id, "ID should never change");
  });

  it("updates the 'updated' timestamp", async () => {
    // Small delay to ensure timestamp differs
    await new Promise((r) => setTimeout(r, 10));

    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Timestamp Check" },
    });
    assert.notEqual(res._json.updated, project.updated, "updated timestamp should change");
  });

  it("renames project folder when folderName changes", async () => {
    const oldDir = getProjectDir(project.folderName);
    assert.ok(await fs.pathExists(oldDir), "old directory should exist before rename");

    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Original Name", folderName: "renamed-folder" },
    });
    assert.equal(res._status, 200);
    assert.equal(res._json.folderName, "renamed-folder");

    // Old directory should be gone
    assert.ok(!(await fs.pathExists(oldDir)), "old directory should be removed");
    // New directory should exist
    assert.ok(await fs.pathExists(getProjectDir("renamed-folder")), "new directory should exist");
  });

  it("keeps the renamed copy when the old folder can only be partly removed", async () => {
    // Removal deletes entries one by one, so a locked file (Windows) stops it
    // partway with part of the old folder already gone. The copy is then the only
    // complete version of the project: the row must point at it, and nothing may
    // remove it.
    const oldDir = getProjectDir(project.folderName);
    const newDir = getProjectDir("renamed-locked");
    const realRemove = fs.remove;
    const removeMock = mock.method(fs, "remove", async (target, ...rest) => {
      if (path.resolve(target) === path.resolve(oldDir)) {
        await realRemove.call(fs, path.join(oldDir, "theme.json"));
        throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
      }
      return realRemove.call(fs, target, ...rest);
    });
    try {
      const res = await callController(updateProject, {
        params: { id: project.id },
        body: { name: "Original Name", folderName: "renamed-locked" },
      });

      assert.equal(res._status, 200);
      assert.equal(res._json.folderName, "renamed-locked");
      assert.equal(res._json.folderLeftBehind, oldDir);
      assert.equal(projectRepo.getProjectById(project.id).folderName, "renamed-locked");
      assert.ok(await fs.pathExists(path.join(newDir, "theme.json")), "the copy is complete");
      assert.ok(await fs.pathExists(path.join(newDir, "pages", "index.json")), "the copy keeps its pages");
    } finally {
      removeMock.mock.restore();
    }
  });

  it("leaves the project as it was when the copy fails", async () => {
    const oldDir = getProjectDir(project.folderName);
    const newDir = getProjectDir("renamed-copy-fails");
    const copyMock = mock.method(fs, "copy", async (_src, dest) => {
      // A copy that fails partway leaves some of the destination behind.
      await fs.outputJson(path.join(dest, "theme.json"), {});
      throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
    });
    try {
      const res = await callController(updateProject, {
        params: { id: project.id },
        body: { name: "Original Name", folderName: "renamed-copy-fails" },
      });

      assert.equal(res._status, 500);
      assert.equal(projectRepo.getProjectById(project.id).folderName, project.folderName);
      assert.ok(await fs.pathExists(path.join(oldDir, "theme.json")), "the old folder is untouched");
      assert.ok(await fs.pathExists(path.join(oldDir, "pages", "index.json")));
      assert.ok(!(await fs.pathExists(newDir)), "the unfinished copy is removed");
    } finally {
      copyMock.mock.restore();
    }
  });

  it("removes the copy and keeps the old folder when the row cannot be updated", async () => {
    // Until the row names the copy, the old folder is the project. Another row
    // claiming the destination name makes the row update fail on the unique
    // folder_name constraint.
    const oldDir = getProjectDir(project.folderName);
    const newDir = getProjectDir("renamed-row-fails");
    const realCopy = fs.copy;
    const copyMock = mock.method(fs, "copy", async (...args) => {
      await realCopy.apply(fs, args);
      projectRepo.createProject({
        ...projectRepo.getProjectById(project.id),
        id: randomUUID(),
        name: "Claimer",
        folderName: "renamed-row-fails",
      });
    });
    try {
      const res = await callController(updateProject, {
        params: { id: project.id },
        body: { name: "Original Name", folderName: "renamed-row-fails" },
      });

      assert.equal(res._status, 500);
      assert.equal(projectRepo.getProjectById(project.id).folderName, project.folderName);
      assert.ok(await fs.pathExists(path.join(oldDir, "theme.json")), "the old folder is untouched");
      assert.ok(!(await fs.pathExists(newDir)), "the copy is removed");
    } finally {
      copyMock.mock.restore();
    }
  });

  it("reports no folder left behind after a clean rename", async () => {
    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Original Name", folderName: "renamed-clean" },
    });
    assert.equal(res._status, 200);
    assert.equal(res._json.folderLeftBehind, undefined);
  });

  it("preserves project files after folder rename", async () => {
    const newFolderName = "renamed-files";
    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Original Name", folderName: newFolderName },
    });
    assert.equal(res._status, 200);

    const newDir = getProjectDir(newFolderName);
    // Theme files should exist in the new folder
    assert.ok(await fs.pathExists(path.join(newDir, "theme.json")), "theme.json should survive rename");
    assert.ok(await fs.pathExists(path.join(newDir, "layout.liquid")), "layout.liquid should survive rename");
    // Pages should exist
    const pagesDir = getProjectPagesDir(newFolderName);
    assert.ok(await fs.pathExists(path.join(pagesDir, "index.json")), "pages should survive rename");
  });

  it("preserves project ID and metadata after folder rename", async () => {
    const originalId = project.id;
    const originalTheme = project.theme;
    const originalThemeVersion = project.themeVersion;

    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Original Name", folderName: "renamed-meta" },
    });
    assert.equal(res._status, 200);
    assert.equal(res._json.id, originalId, "ID must not change after rename");
    assert.equal(res._json.theme, originalTheme, "theme must survive rename");
    assert.equal(res._json.themeVersion, originalThemeVersion, "themeVersion must survive rename");
  });

  it("active project still resolves after its folder is renamed", async () => {
    // project is active (first project created in beforeEach)
    const data = await projectRepo.readProjectsData();
    assert.equal(data.activeProjectId, project.id);

    // Rename its folder
    await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Original Name", folderName: "renamed-active" },
    });

    // getActiveProject should still return it
    const activeRes = await callController(getActiveProject);
    assert.equal(activeRes._json.id, project.id);
    assert.equal(activeRes._json.folderName, "renamed-active");
  });

  it("rejects duplicate names (case-insensitive)", async () => {
    await createTestProject("Other Project");

    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "other project" },
    });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /already exists/i);
  });

  it("allows keeping the same name on update", async () => {
    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Original Name", description: "Changed description only" },
    });
    assert.equal(res._status, 200);
  });

  it("rejects duplicate folderName", async () => {
    await createTestProject("Other", { folderName: "taken-folder" });

    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Original Name", folderName: "taken-folder" },
    });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /folder name.*already exists/i);
  });

  it("refuses a folderName that only exists on disk, leaving both folders as they were", async () => {
    // A folder left behind by a deletion that could not remove it is taken: the
    // project must not merge into it, and nothing may delete it.
    const leftover = getProjectDir("leftover-folder");
    await fs.outputJson(path.join(leftover, "pages", "stray.json"), { name: "Stray" });
    const currentDir = getProjectDir(project.folderName);

    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Original Name", folderName: "leftover-folder" },
    });

    assert.equal(res._status, 400);
    assert.match(res._json.error, /folder name.*already exists/i);
    assert.deepEqual(await fs.readdir(path.join(leftover, "pages")), ["stray.json"]);
    assert.ok(await fs.pathExists(currentDir), "the project's own folder is untouched");
    assert.equal(projectRepo.getProjectById(project.id).folderName, project.folderName);
  });

  it("returns 404 for non-existent project", async () => {
    const res = await callController(updateProject, {
      params: { id: "non-existent-uuid" },
      body: { name: "Ghost" },
    });
    assert.equal(res._status, 404);
  });

  it("updates receiveThemeUpdates flag", async () => {
    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Original Name", receiveThemeUpdates: true },
    });
    assert.equal(res._json.receiveThemeUpdates, true);
  });

  it("rejects non-boolean receiveThemeUpdates on update", async () => {
    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Original Name", receiveThemeUpdates: "false" },
    });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /receiveThemeUpdates.*boolean/i);
  });

  it("rejects invalid folderName characters on update", async () => {
    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Original Name", folderName: "BAD_Folder!" },
    });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /lowercase/i);
  });

  it("rejects folderName with spaces on update", async () => {
    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Original Name", folderName: "has spaces" },
    });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /lowercase/i);
  });

  it("rejects folderName with uppercase on update", async () => {
    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Original Name", folderName: "HasUpperCase" },
    });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /lowercase/i);
  });

  it("allows keeping the same folderName on update (no-op rename)", async () => {
    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Original Name", folderName: project.folderName },
    });
    assert.equal(res._status, 200);
    assert.equal(res._json.folderName, project.folderName);
  });

  it("does not include a 'slug' property in the response", async () => {
    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Updated Name" },
    });
    assert.equal(res._status, 200);
    assert.equal("slug" in res._json, false, "project should not have a slug property");
  });

  it("rejects empty name on update", async () => {
    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "" },
    });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /name.*required/i);
  });

  it("rejects whitespace-only name on update", async () => {
    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "   " },
    });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /name.*required/i);
  });

  // Through the real route, because the route's input checks run before the
  // controller: a check that fills in a field the request left out turns
  // "not sent" into "set to empty". The new-project form saves a picked logo
  // this way, after the project is created with its notes.
  it("keeps the description when a partial update through the route leaves it out", async () => {
    const { default: express } = await import("express");
    const { default: projectsRouter } = await import("../routes/projects.js");
    const app = express();
    app.use((req, _res, next) => {
      req.adapters = mockReq().adapters;
      next();
    });
    app.use("/api/projects", projectsRouter);
    const server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    try {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/projects/${project.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Original Name", siteUrl: "https://example.com" }),
      });
      assert.equal(response.status, 200);
      assert.equal(projectRepo.getProjectById(project.id).description, "A test project");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

// ---------------------------------------------------------------------------
// Toggle Theme Updates
// ---------------------------------------------------------------------------

describe("toggleProjectThemeUpdates", () => {
  let project;

  beforeEach(async () => {
    await resetProjects();
    project = await createTestProject("Toggle Updates");
  });

  it("enables and disables theme updates for a project", async () => {
    const onRes = await callController(toggleProjectThemeUpdates, {
      params: { id: project.id },
      body: { enabled: true },
    });
    assert.equal(onRes._status, 200);
    assert.equal(onRes._json.success, true);
    assert.equal(onRes._json.receiveThemeUpdates, true);

    const offRes = await callController(toggleProjectThemeUpdates, {
      params: { id: project.id },
      body: { enabled: false },
    });
    assert.equal(offRes._json.receiveThemeUpdates, false);
  });

  it("rejects a non-boolean enabled flag", async () => {
    const res = await callController(toggleProjectThemeUpdates, {
      params: { id: project.id },
      body: { enabled: "true" },
    });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /enabled.*boolean/i);
  });

  it("rejects a missing enabled flag", async () => {
    const res = await callController(toggleProjectThemeUpdates, {
      params: { id: project.id },
      body: {},
    });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /enabled.*boolean/i);
  });

  it("returns 404 for a non-existent project", async () => {
    const res = await callController(toggleProjectThemeUpdates, {
      params: { id: "non-existent-uuid" },
      body: { enabled: true },
    });
    assert.equal(res._status, 404);
    assert.ok(res._json.error);
  });
});

// ---------------------------------------------------------------------------
// Delete Project
// ---------------------------------------------------------------------------

describe("deleteProject", () => {
  beforeEach(async () => {
    await resetProjects();
    const projectsDir = path.join(DATA_DIR, "projects");
    const entries = await fs.readdir(projectsDir);
    for (const entry of entries) {
      await fs.remove(path.join(projectsDir, entry));
    }
  });

  it("removes project from the database", async () => {
    const project = await createTestProject("To Delete");

    const res = await callController(deleteProject, { params: { id: project.id } });
    assert.equal(res._status, 200);
    assert.equal(res._json.success, true);

    const data = await projectRepo.readProjectsData();
    assert.equal(data.projects.length, 0);
  });

  it("removes project directory from disk", async () => {
    const project = await createTestProject("Disk Delete");
    const dir = getProjectDir(project.folderName);
    assert.ok(await fs.pathExists(dir), "directory should exist before delete");

    await callController(deleteProject, { params: { id: project.id } });
    assert.ok(!(await fs.pathExists(dir)), "directory should be removed after delete");
  });

  it("switches active project to next available on delete", async () => {
    const first = await createTestProject("First");
    const second = await createTestProject("Second");

    // First is active
    let data = await projectRepo.readProjectsData();
    assert.equal(data.activeProjectId, first.id);

    // Delete first
    await callController(deleteProject, { params: { id: first.id } });

    // Active should switch to second
    data = await projectRepo.readProjectsData();
    assert.equal(data.activeProjectId, second.id);
  });

  it("sets activeProjectId to null when last project is deleted", async () => {
    const project = await createTestProject("Last One");

    await callController(deleteProject, { params: { id: project.id } });

    const data = await projectRepo.readProjectsData();
    assert.equal(data.activeProjectId, null);
  });

  it("returns 404 for non-existent project", async () => {
    const res = await callController(deleteProject, { params: { id: "non-existent" } });
    assert.equal(res._status, 404);
  });

  it("response includes a success message with the project name", async () => {
    const project = await createTestProject("Named Project");
    const res = await callController(deleteProject, { params: { id: project.id } });
    assert.match(res._json.message, /Named Project/);
  });

  it("reports a folder it could not remove instead of failing the deletion", async () => {
    // The row is already gone when the folder is removed, so a locked file
    // (Windows) must not turn the deletion into a failure: the project has left
    // the list either way.
    const project = await createTestProject("Locked Files");
    const dir = getProjectDir(project.folderName);
    const realRemove = fs.remove;
    const removeMock = mock.method(fs, "remove", async (target, ...rest) => {
      if (path.resolve(target) === path.resolve(dir)) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
      return realRemove.call(fs, target, ...rest);
    });
    try {
      const res = await callController(deleteProject, { params: { id: project.id } });

      assert.equal(res._status, 200);
      assert.equal(res._json.success, true);
      assert.equal(res._json.folderLeftBehind, dir);
      assert.match(res._json.message, /could not be removed/);
      const data = await projectRepo.readProjectsData();
      assert.equal(data.projects.length, 0);
    } finally {
      removeMock.mock.restore();
    }
  });

  it("reports no folder left behind after a complete deletion", async () => {
    const project = await createTestProject("Clean Delete");
    const res = await callController(deleteProject, { params: { id: project.id } });
    assert.equal(res._json.folderLeftBehind, null);
  });

  it("cascades deletion to media metadata in SQLite", async () => {
    const project = await createTestProject("Media Delete");
    const mediaData = createTestMediaData();
    mediaRepo.writeMediaData(project.id, mediaData);

    // Verify media exists before delete
    const beforeDelete = mediaRepo.getMediaFiles(project.id);
    assert.equal(beforeDelete.files.length, 2);

    await callController(deleteProject, { params: { id: project.id } });

    // Media should be gone (cascade delete)
    const afterDelete = mediaRepo.getMediaFiles(project.id);
    assert.equal(afterDelete.files.length, 0);
  });
});

// ---------------------------------------------------------------------------
// Duplicate Project
// ---------------------------------------------------------------------------

describe("duplicateProject", () => {
  let original;

  beforeEach(async () => {
    await resetProjects();
    const projectsDir = path.join(DATA_DIR, "projects");
    const entries = await fs.readdir(projectsDir);
    for (const entry of entries) {
      await fs.remove(path.join(projectsDir, entry));
    }
    original = await createTestProject("Original Project");
  });

  it("creates a copy with a '(Copy)' suffix", async () => {
    const res = await callController(duplicateProject, { params: { id: original.id } });
    assert.equal(res._status, 201);
    assert.equal(res._json.name, "Original Project (Copy)");
  });

  it("generates a unique folderName for the copy", async () => {
    const res = await callController(duplicateProject, { params: { id: original.id } });
    assert.notEqual(res._json.folderName, original.folderName);
  });

  it("assigns a new UUID to the copy", async () => {
    const res = await callController(duplicateProject, { params: { id: original.id } });
    assert.notEqual(res._json.id, original.id);
  });

  it("copies the project directory to a new location", async () => {
    const res = await callController(duplicateProject, { params: { id: original.id } });
    const newDir = getProjectDir(res._json.folderName);
    assert.ok(await fs.pathExists(newDir));
    assert.ok(await fs.pathExists(path.join(newDir, "theme.json")));
  });

  it("preserves theme info from the original", async () => {
    const res = await callController(duplicateProject, { params: { id: original.id } });
    assert.equal(res._json.theme, original.theme);
    assert.equal(res._json.themeVersion, original.themeVersion);
  });

  it("regenerates page UUIDs in the copy", async () => {
    const res = await callController(duplicateProject, { params: { id: original.id } });

    const originalPagesDir = getProjectPagesDir(original.folderName);
    const copyPagesDir = getProjectPagesDir(res._json.folderName);

    const origIndex = await fs.readJson(path.join(originalPagesDir, "index.json"));
    const copyIndex = await fs.readJson(path.join(copyPagesDir, "index.json"));

    assert.ok(origIndex.uuid, "original should have uuid");
    assert.ok(copyIndex.uuid, "copy should have uuid");
    assert.notEqual(origIndex.uuid, copyIndex.uuid, "copy should have a different uuid");
  });

  it("increments copy number for multiple duplicates", async () => {
    const first = await callController(duplicateProject, { params: { id: original.id } });
    assert.equal(first._json.name, "Original Project (Copy)");

    const second = await callController(duplicateProject, { params: { id: original.id } });
    assert.equal(second._json.name, "Original Project (Copy 2)");

    const third = await callController(duplicateProject, { params: { id: original.id } });
    assert.equal(third._json.name, "Original Project (Copy 3)");
  });

  it("adds the duplicate to the database", async () => {
    await callController(duplicateProject, { params: { id: original.id } });

    const data = await projectRepo.readProjectsData();
    assert.equal(data.projects.length, 2);
  });

  it("never copies into a folder left on disk by an earlier deletion", async () => {
    // A folder left on disk by a deletion that could not remove it is taken, so
    // the copy never merges into its old content.
    const leftover = getProjectDir("original-project-copy");
    await fs.outputJson(path.join(leftover, "pages", "stray.json"), { name: "Stray" });

    const res = await callController(duplicateProject, { params: { id: original.id } });

    assert.equal(res._status, 201);
    assert.notEqual(res._json.folderName, "original-project-copy");
    const copyDir = getProjectDir(res._json.folderName);
    assert.ok(!(await fs.pathExists(path.join(copyDir, "pages", "stray.json"))), "copy has none of the leftover");
    assert.deepEqual(await fs.readdir(leftover), ["pages"], "leftover folder is left as it was");
    assert.ok(await fs.pathExists(path.join(leftover, "pages", "stray.json")));
  });

  it("returns 404 for non-existent project", async () => {
    const res = await callController(duplicateProject, { params: { id: "non-existent" } });
    assert.equal(res._status, 404);
  });

  it("copies media metadata to the duplicate with new IDs", async () => {
    // Write media metadata for the original project
    const mediaData = createTestMediaData();
    mediaRepo.writeMediaData(original.id, mediaData);

    const res = await callController(duplicateProject, { params: { id: original.id } });
    assert.equal(res._status, 201);

    // Duplicate should have media in SQLite
    const dupMedia = mediaRepo.getMediaFiles(res._json.id);
    assert.equal(dupMedia.files.length, 2);

    // Metadata should match
    const photo = dupMedia.files.find((f) => f.filename === "photo.jpg");
    const banner = dupMedia.files.find((f) => f.filename === "banner.png");
    assert.ok(photo, "photo.jpg should exist in duplicate");
    assert.ok(banner, "banner.png should exist in duplicate");
    assert.equal(photo.type, "image/jpeg");
    assert.equal(photo.path, "/uploads/images/photo.jpg");
    assert.ok(photo.sizes.thumb, "Size variants should be copied");
    assert.deepEqual(photo.usedIn, []);

    // IDs should be different from the original
    const originalMedia = mediaRepo.getMediaFiles(original.id);
    const originalIds = new Set(originalMedia.files.map((f) => f.id));
    for (const file of dupMedia.files) {
      assert.ok(!originalIds.has(file.id), `Duplicate media ID "${file.id}" should differ from original`);
    }
  });

  it("refreshes media usage for duplicated projects from copied files", async () => {
    const originalDir = getProjectDir(original.folderName);
    const mediaData = createTestMediaData();
    mediaData.files.forEach((file) => {
      file.usedIn = [];
    });
    mediaRepo.writeMediaData(original.id, mediaData);

    await fs.writeJson(path.join(originalDir, "pages", "index.json"), {
      name: "Home",
      slug: "index",
      widgets: {
        hero: {
          settings: {
            image: "/uploads/images/banner.png",
          },
        },
      },
    });
    await fs.writeJson(path.join(originalDir, "theme.json"), {
      name: "Test Theme",
      version: "1.0.0",
      settings: {
        global: {
          branding: [
            {
              id: "site_logo",
              type: "image",
              value: "/uploads/images/photo.jpg",
            },
          ],
        },
      },
    });

    const res = await callController(duplicateProject, { params: { id: original.id } });
    assert.equal(res._status, 201);

    const duplicateMedia = mediaRepo.getMediaFiles(res._json.id);
    const photo = duplicateMedia.files.find((file) => file.filename === "photo.jpg");
    const banner = duplicateMedia.files.find((file) => file.filename === "banner.png");

    assert.deepEqual(photo.usedIn, ["global:theme-settings"]);
    // The rebuild stamps a uuid on a page file that has none and keys the row by it,
    // so read the persisted uuid and assert the exact source.
    const copiedIndex = await fs.readJson(
      path.join(getProjectDir(res._json.folderName), "pages", "index.json"),
    );
    assert.ok(copiedIndex.uuid, "the rebuild stamps a uuid on the copied page");
    assert.deepEqual(banner.usedIn, [`page:${copiedIndex.uuid}`]);
  });
});

// ---------------------------------------------------------------------------
// exportProject / importProject
// ---------------------------------------------------------------------------

describe("exportProject", () => {
  let project;

  before(async () => {
    await resetProjects();
    project = await createTestProject("Export Test");
  });

  it("exports a project as a ZIP with a valid manifest", async () => {
    const { res, manifest } = await exportTestProject(project.id);

    assert.equal(res._status, 200);
    assert.equal(res._headers["Content-Type"], "application/zip");
    assert.ok(res._headers["Content-Disposition"].includes(".zip"));

    // Manifest structure
    assert.ok(manifest);
    assert.equal(manifest.formatVersion, "1.1");
    assert.ok(manifest.exportedAt);
    assert.ok(manifest.widgetizerVersion);
    assert.equal(manifest.project.name, "Export Test");
    assert.equal(manifest.project.theme, TEST_THEME_ID);
  });

  it("manifest includes siteTitle, receiveThemeUpdates and preset", async () => {
    // Create a project with receiveThemeUpdates enabled
    const p = await createTestProject("Export Flags Test", {
      siteTitle: "Export Test Site",
      receiveThemeUpdates: true,
    });
    const { manifest } = await exportTestProject(p.id);

    assert.equal(manifest.project.siteTitle, "Export Test Site");
    assert.equal(manifest.project.receiveThemeUpdates, true);
    // preset is null by default for non-preset projects
    assert.equal(manifest.project.preset, null);
  });

  it("includes project files in the ZIP", async () => {
    const { zip } = await exportTestProject(project.id);
    const entryNames = zip.getEntries().map((e) => e.entryName);

    // Should contain the manifest
    assert.ok(entryNames.includes("project-export.json"));

    // Should contain project files (pages, theme.json, etc.)
    assert.ok(entryNames.some((n) => n.startsWith("pages/")), "Expected pages/ directory in ZIP");
    assert.ok(entryNames.includes("theme.json"), "Expected theme.json in ZIP");
  });

  it("returns 404 for non-existent project", async () => {
    const req = mockReq({ params: { projectId: "non-existent-id" } });
    const res = mockStreamRes();
    await exportProject(req, res);

    assert.equal(res._status, 404);
    assert.ok(res._json.error);
  });

  it("includes media metadata from SQLite in the ZIP", async () => {
    const p = await createTestProject("Export Media Test");
    const mediaData = createTestMediaData();
    mediaRepo.writeMediaData(p.id, mediaData);

    const { zip } = await exportTestProject(p.id);
    const mediaEntry = zip.getEntry("uploads/media.json");
    assert.ok(mediaEntry, "ZIP should contain uploads/media.json");

    const exported = JSON.parse(mediaEntry.getData().toString("utf8"));
    assert.equal(exported.files.length, 2);
    assert.equal(exported.files[0].filename, "photo.jpg");
    assert.equal(exported.files[0].type, "image/jpeg");
    assert.deepEqual(exported.files[0].usedIn, ["page:index"]);
    assert.ok(exported.files[0].sizes.thumb, "Should include size variants");
    assert.equal(exported.files[1].filename, "banner.png");
  });
});

describe("importProject", () => {
  before(async () => {
    await resetProjects();
  });

  beforeEach(async () => {
    await resetProjects();
  });

  /** Base manifest for import tests */
  const baseManifest = {
    formatVersion: "1.1",
    exportedAt: new Date().toISOString(),
    widgetizerVersion: "1.0.0",
    project: {
      name: "Imported Project",
      description: "Imported via test",
      siteTitle: "Imported Site Title",
      theme: "__test_theme__",
      themeVersion: "1.0.0",
      receiveThemeUpdates: false,
      preset: null,
      siteUrl: "https://example.com",
      created: "2025-01-01T00:00:00.000Z",
      updated: "2025-01-01T00:00:00.000Z",
    },
  };

  it("imports a project from a valid ZIP", async () => {
    const zipFile = buildImportZip(baseManifest, {
      "theme.json": { name: "Test Theme", version: "1.0.0" },
      "pages/index.json": { name: "Home", slug: "index", widgets: {} },
    });

    const res = await callController(importProject, {
      file: zipFile,
    });

    assert.equal(res._status, 201);
    assert.equal(res._json.name, "Imported Project");
    assert.equal(res._json.description, "Imported via test");
    assert.equal(res._json.siteTitle, "Imported Site Title");
    assert.equal(res._json.theme, TEST_THEME_ID);
    assert.equal(res._json.siteUrl, "https://example.com");
    assert.ok(res._json.id, "Should have a generated ID");
    assert.ok(res._json.folderName, "Should have a generated folderName");

    // Verify project exists in DB
    const data = await projectRepo.readProjectsData();
    assert.equal(data.projects.length, 1);
    assert.equal(data.projects[0].name, "Imported Project");
  });

  it("auto-suffixes name and folder when importing collides with an existing project", async () => {
    await createTestProject("Imported Project");

    const zipFile = buildImportZip(baseManifest, {
      "theme.json": { name: "Test Theme", version: "1.0.0" },
      "pages/index.json": { name: "Home", slug: "index", widgets: {} },
    });

    const res = await callController(importProject, { file: zipFile });

    assert.equal(res._status, 201);
    assert.equal(res._json.name, "Imported Project (Copy)");
    assert.equal(res._json.folderName, "imported-project-copy");
  });

  it("increments copy number when name already has (Copy) variants", async () => {
    await createTestProject("Imported Project");
    await createTestProject("Imported Project (Copy)");

    const zipFile = buildImportZip(baseManifest, {
      "theme.json": { name: "Test Theme", version: "1.0.0" },
    });

    const res = await callController(importProject, { file: zipFile });

    assert.equal(res._status, 201);
    assert.equal(res._json.name, "Imported Project (Copy 2)");
  });

  it("preserves receiveThemeUpdates and preset from manifest", async () => {
    const manifest = {
      ...baseManifest,
      project: {
        ...baseManifest.project,
        receiveThemeUpdates: true,
        preset: "starter",
      },
    };
    const zipFile = buildImportZip(manifest, {
      "theme.json": { name: "Test Theme", version: "1.0.0" },
    });

    const res = await callController(importProject, {
      file: zipFile,
    });

    assert.equal(res._status, 201);
    assert.equal(res._json.receiveThemeUpdates, true);
    assert.equal(res._json.preset, "starter");

    // Verify round-trip through DB
    const data = await projectRepo.readProjectsData();
    const imported = data.projects.find((p) => p.id === res._json.id);
    assert.equal(imported.receiveThemeUpdates, true);
    assert.equal(imported.preset, "starter");
  });

  it("defaults receiveThemeUpdates/preset for older exports", async () => {
    // Older exports won't have these fields in the manifest
    const oldManifest = {
      formatVersion: "1.1",
      exportedAt: new Date().toISOString(),
      widgetizerVersion: "0.9.0",
      project: {
        name: "Legacy Import",
        description: "",
        theme: TEST_THEME_ID,
        themeVersion: "1.0.0",
        siteUrl: "",
        created: "2024-01-01T00:00:00.000Z",
        updated: "2024-01-01T00:00:00.000Z",
        // no siteTitle, receiveThemeUpdates or preset
      },
    };
    const zipFile = buildImportZip(oldManifest, {
      "theme.json": { name: "Test Theme", version: "1.0.0" },
    });

    const res = await callController(importProject, {
      file: zipFile,
    });

    assert.equal(res._status, 201);
    assert.equal(res._json.siteTitle, "");
    assert.equal(res._json.receiveThemeUpdates, false);
    assert.equal(res._json.preset, null);
  });

  it("rejects ZIP without manifest", async () => {
    const zip = new AdmZip.default();
    zip.addFile("some-file.txt", Buffer.from("hello"));
    const zipFile = zipBufferToTempFile(zip.toBuffer());

    const res = await callController(importProject, {
      file: zipFile,
    });

    assert.equal(res._status, 400);
    assert.ok(res._json.error.includes("missing project-export.json"));
  });

  it("rejects ZIP with invalid manifest JSON", async () => {
    const zip = new AdmZip.default();
    zip.addFile("project-export.json", Buffer.from("{ invalid json !!!"));
    const zipFile = zipBufferToTempFile(zip.toBuffer());

    const res = await callController(importProject, {
      file: zipFile,
    });

    assert.equal(res._status, 400);
    assert.ok(res._json.error.includes("corrupted manifest"));
  });

  it("rejects ZIP with incomplete manifest (missing theme)", async () => {
    const incompleteManifest = {
      formatVersion: "1.1",
      project: {
        name: "No Theme",
        // missing 'theme'
      },
    };
    const zipFile = buildImportZip(incompleteManifest);

    const res = await callController(importProject, {
      file: zipFile,
    });

    assert.equal(res._status, 400);
    assert.ok(res._json.error.includes("incomplete manifest"));
  });

  it("rejects when no file is uploaded", async () => {
    const res = await callController(importProject, { file: null });

    assert.equal(res._status, 400);
    assert.ok(res._json.error.includes("No ZIP file"));
  });

  it("cleans up on failure (no leftover project in DB)", async () => {
    // A backup with nothing but its manifest fails after extraction.
    const res = await callController(importProject, {
      file: buildImportZip(baseManifest),
    });
    assert.equal(res._status, 500);

    // Verify no project was left behind
    const data = await projectRepo.readProjectsData();
    assert.equal(data.projects.length, 0);
  });

  it("restores media metadata from ZIP into SQLite", async () => {
    const mediaData = createTestMediaData();
    const zipFile = buildImportZip(baseManifest, {
      "theme.json": { name: "Test Theme", version: "1.0.0" },
      "uploads/media.json": mediaData,
    });

    const res = await callController(importProject, {
      file: zipFile,
    });
    assert.equal(res._status, 201);

    // Media should be in SQLite
    const imported = mediaRepo.getMediaFiles(res._json.id);
    assert.equal(imported.files.length, 2);
    assert.equal(imported.files[0].filename, "photo.jpg");
    assert.equal(imported.files[1].filename, "banner.png");

    // media.json should be cleaned up from disk
    const mediaJsonPath = path.join(getProjectDir(res._json.folderName), "uploads", "media.json");
    assert.ok(!(await fs.pathExists(mediaJsonPath)), "media.json should be removed after import");
  });

  it("regenerates media file IDs on import", async () => {
    const mediaData = createTestMediaData();
    const originalIds = mediaData.files.map((f) => f.id);

    const zipFile = buildImportZip(baseManifest, {
      "theme.json": { name: "Test Theme", version: "1.0.0" },
      "uploads/media.json": mediaData,
    });

    const res = await callController(importProject, {
      file: zipFile,
    });
    assert.equal(res._status, 201);

    const imported = mediaRepo.getMediaFiles(res._json.id);
    assert.equal(imported.files.length, 2);

    // IDs should be regenerated (not match originals)
    for (const file of imported.files) {
      assert.ok(!originalIds.includes(file.id), `Media file ID "${file.id}" should have been regenerated`);
    }

    // But metadata should be preserved
    const photo = imported.files.find((f) => f.filename === "photo.jpg");
    assert.ok(photo);
    assert.equal(photo.type, "image/jpeg");
    assert.equal(photo.path, "/uploads/images/photo.jpg");
    assert.ok(photo.sizes.thumb, "Size variants should be preserved");
  });

  it("import media IDs don't collide with existing project", async () => {
    // Create original project with media
    const original = await createTestProject("Original With Media");
    const mediaData = createTestMediaData();
    mediaRepo.writeMediaData(original.id, mediaData);

    // Export the original
    const { res: exportRes } = await exportTestProject(original.id);
    assert.equal(exportRes._status, 200);
    const zipFile = zipBufferToTempFile(exportRes.getBuffer());

    // Import while original still exists
    const importRes = await callController(importProject, {
      file: zipFile,
    });
    assert.equal(importRes._status, 201);

    // Both projects should have media
    const originalMedia = mediaRepo.getMediaFiles(original.id);
    const importedMedia = mediaRepo.getMediaFiles(importRes._json.id);
    assert.equal(originalMedia.files.length, 2);
    assert.equal(importedMedia.files.length, 2);

    // No ID overlap
    const originalIds = new Set(originalMedia.files.map((f) => f.id));
    for (const file of importedMedia.files) {
      assert.ok(!originalIds.has(file.id), `Imported media ID "${file.id}" should not match any original ID`);
    }
  });

  it("rebuilds imported media usage from pages and theme settings", async () => {
    const staleMediaData = createTestMediaData();
    staleMediaData.files.forEach((file) => {
      file.usedIn = [];
    });

    const zipFile = buildImportZip(baseManifest, {
      "theme.json": {
        name: "Test Theme",
        version: "1.0.0",
        settings: {
          global: {
            branding: [
              {
                id: "site_logo",
                type: "image",
                value: "/uploads/images/photo.jpg",
              },
            ],
          },
        },
      },
      "pages/index.json": {
        name: "Home",
        slug: "index",
        widgets: {
          hero: {
            settings: {
              image: "/uploads/images/banner.png",
            },
          },
        },
      },
      "uploads/media.json": staleMediaData,
    });

    const res = await callController(importProject, {
      file: zipFile,
    });
    assert.equal(res._status, 201);

    const importedMedia = mediaRepo.getMediaFiles(res._json.id);
    const photo = importedMedia.files.find((file) => file.filename === "photo.jpg");
    const banner = importedMedia.files.find((file) => file.filename === "banner.png");

    assert.deepEqual(photo.usedIn, ["global:theme-settings"]);
    // The rebuild stamps a uuid on a page file that has none and keys the row by it,
    // so read the persisted uuid and assert the exact source.
    const copiedIndex = await fs.readJson(
      path.join(getProjectDir(res._json.folderName), "pages", "index.json"),
    );
    assert.ok(copiedIndex.uuid, "the rebuild stamps a uuid on the copied page");
    assert.deepEqual(banner.usedIn, [`page:${copiedIndex.uuid}`]);
  });
});

// ---------------------------------------------------------------------------
// Site languages
// ---------------------------------------------------------------------------

describe("site languages", () => {
  beforeEach(async () => {
    await resetProjects();
  });

  /** Update a project, asserting only on the language fields. */
  // Languages are added and removed through the project-scoped endpoint, which
  // seeds and cleans up content. These tests only need the row in a given state.
  const setLanguages = (project, languages) => projectRepo.updateProject(project.id, { languages });

  const update = (project, body) =>
    callController(updateProject, { params: { id: project.id }, body: { name: project.name, ...body } });

  it("defaults a new project to English with no other languages", async () => {
    const project = await createTestProject("Default Language");
    assert.equal(project.defaultLanguage, "en");
    assert.deepEqual(project.languages, []);
  });

  it("stores a default language, lowercased", async () => {
    const project = await createTestProject("Greek Site", { defaultLanguage: "EL" });
    assert.equal(project.defaultLanguage, "el");
    assert.equal(projectRepo.getProjectById(project.id).defaultLanguage, "el");
  });

  it("accepts a regional code", async () => {
    const project = await createTestProject("Brazil", { defaultLanguage: "pt-br" });
    assert.equal(project.defaultLanguage, "pt-br");
  });

  it("rejects a malformed code", async () => {
    for (const code of ["eng", "e", "en_US", "", 42]) {
      const res = await callController(createProject, {
        body: { name: `Bad ${code}`, description: "", theme: TEST_THEME_ID, defaultLanguage: code },
      });
      assert.equal(res._status, 400, `expected a rejection for ${JSON.stringify(code)}`);
    }
    assert.equal(projectRepo.getAllProjects().length, 0);
  });

  it("rejects a right-to-left language, naming it", async () => {
    const res = await callController(createProject, {
      body: { name: "Arabic", description: "", theme: TEST_THEME_ID, defaultLanguage: "ar" },
    });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /right-to-left/i);
  });

  it("refuses to add or remove a language, because that moves content", async () => {
    const project = await createTestProject("No Raw Adds");
    const added = await update(project, { languages: ["el"] });
    assert.equal(added._status, 400);
    assert.match(added._json.error, /one at a time/i);
    assert.deepEqual(projectRepo.getProjectById(project.id).languages, []);

    setLanguages(project, ["el"]);
    const removed = await update(project, { languages: [] });
    assert.equal(removed._status, 400);
    assert.deepEqual(projectRepo.getProjectById(project.id).languages, ["el"]);
  });

  it("refuses a new project that asks for more than one language", async () => {
    const res = await callController(createProject, {
      body: { name: "Born Multilingual", description: "", theme: TEST_THEME_ID, languages: ["el"] },
    });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /once it exists/i);
  });

  it("accepts the unchanged list, so saving the form is never blocked by it", async () => {
    const project = await createTestProject("Resend");
    setLanguages(project, ["el", "it"]);
    const res = await update(project, { siteTitle: "Renamed", languages: ["it", "el"] });
    assert.equal(res._status, 200);
    assert.deepEqual([...res._json.languages].sort(), ["el", "it"]);
  });

  it("rejects a code whose shape hides its direction", async () => {
    const project = await createTestProject("Odd Subtags");

    // A four-character VARIANT is not a script, so Arabic stays right-to-left.
    const variant = await update(project, { languages: ["ar-1994"] });
    assert.equal(variant._status, 400);
    assert.match(variant._json.error, /right-to-left/i);

    // 586 is Pakistan, where Punjabi is right-to-left — refused rather than guessed at.
    const numeric = await update(project, { languages: ["pa-586"] });
    assert.equal(numeric._status, 400);
    assert.match(numeric._json.error, /country code/i);

    assert.deepEqual(projectRepo.getProjectById(project.id).languages, []);
  });

  it("rejects languages that are not an array", async () => {
    const res = await callController(createProject, {
      body: { name: "Bad Languages", description: "", theme: TEST_THEME_ID, languages: "el" },
    });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /array/i);
  });

  it("rejects a resent list that still contains the default language", async () => {
    const project = await createTestProject("Duplicate Language");
    setLanguages(project, ["en"]);
    const res = await update(project, { languages: ["en"] });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /already the site's default/i);
  });

  it("leaves the languages alone on an update that does not mention them", async () => {
    const project = await createTestProject("Untouched");
    await update(project, { defaultLanguage: "el" });
    setLanguages(project, ["it"]);

    const res = await update(project, { siteTitle: "Renamed" });
    assert.equal(res._status, 200);
    assert.equal(res._json.defaultLanguage, "el");
    assert.deepEqual(res._json.languages, ["it"]);
  });

  it("lets the default language change while the site has one language", async () => {
    const project = await createTestProject("Single Language");
    const res = await update(project, { defaultLanguage: "el" });
    assert.equal(res._status, 200);
    assert.equal(res._json.defaultLanguage, "el");
  });

  it("locks the default language once another language exists", async () => {
    const project = await createTestProject("Locked");
    setLanguages(project, ["el"]);

    const res = await update(project, { defaultLanguage: "it" });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /one language/i);
    assert.equal(projectRepo.getProjectById(project.id).defaultLanguage, "en");
  });

  it("accepts the unchanged default language while multilang", async () => {
    const project = await createTestProject("Unchanged Default");
    setLanguages(project, ["el"]);

    const res = await update(project, { defaultLanguage: "en" });
    assert.equal(res._status, 200);
    assert.deepEqual(res._json.languages, ["el"]);
  });

  it("carries both fields through a duplicate", async () => {
    const project = await createTestProject("Duplicate Me", { defaultLanguage: "el" });
    setLanguages(project, ["it"]);

    const res = await callController(duplicateProject, { params: { id: project.id } });
    assert.equal(res._status, 201);
    assert.equal(res._json.defaultLanguage, "el");
    assert.deepEqual(res._json.languages, ["it"]);
  });

  it("carries both fields through export and import", async () => {
    const original = await createTestProject("Travelling Site", { defaultLanguage: "el" });
    setLanguages(original, ["it"]);

    const { res: exportRes } = await exportTestProject(original.id);
    assert.equal(exportRes._status, 200);
    const importRes = await callController(importProject, { file: zipBufferToTempFile(exportRes.getBuffer()) });

    assert.equal(importRes._status, 201);
    assert.equal(importRes._json.defaultLanguage, "el");
    assert.deepEqual(importRes._json.languages, ["it"]);
  });

  // Importing anyway used to "succeed" as a single English site, which put the
  // backup's other-language pages, menus and items on disk with nothing listing
  // them — a restore that silently returns part of a website.
  it("refuses an import whose languages this version cannot restore, and creates nothing", async () => {
    const before = projectRepo.getAllProjects().length;
    const zipFile = buildImportZip(
      {
        formatVersion: "1.1",
        project: { name: "Foreign Export", theme: TEST_THEME_ID, defaultLanguage: "ar", languages: ["nonsense"] },
      },
      { "theme.json": { name: "Test Theme", version: "1.0.0" }, "pages/index.json": { name: "Home", slug: "index", widgets: {} } },
    );

    const res = await callController(importProject, { file: zipFile });
    assert.equal(res._status, 400, JSON.stringify(res._json));
    assert.match(res._json.error, /cannot work with/i);
    assert.match(res._json.error, /nothing has changed/i);
    assert.equal(projectRepo.getAllProjects().length, before, "a refused import creates no project");
  });

  // A backup older than languages names none, and is a single-language site.
  it("still imports a backup that names no languages at all", async () => {
    const zipFile = buildImportZip(
      { formatVersion: "1.0", project: { name: "Legacy Export", theme: TEST_THEME_ID } },
      { "theme.json": { name: "Test Theme", version: "1.0.0" }, "pages/index.json": { name: "Home", slug: "index", widgets: {} } },
    );

    const res = await callController(importProject, { file: zipFile });
    assert.equal(res._status, 201, JSON.stringify(res._json));
    assert.equal(res._json.defaultLanguage, "en");
    assert.deepEqual(res._json.languages, []);
  });
});

describe("exportProject -> importProject round-trip", () => {
  before(async () => {
    await resetProjects();
  });

  it("exports and re-imports a project preserving all metadata", async () => {
    // Create a project
    const original = await createTestProject("Round Trip", { receiveThemeUpdates: true });

    // Export it
    const { res: exportRes } = await exportTestProject(original.id);
    assert.equal(exportRes._status, 200);
    const zipFile = zipBufferToTempFile(exportRes.getBuffer());

    // Import it back
    const importRes = await callController(importProject, {
      file: zipFile,
    });
    assert.equal(importRes._status, 201);

    // Verify metadata is preserved (name gets a (Copy) suffix because the
    // original is still in the DB; the resolver ensures unambiguous identity).
    assert.equal(importRes._json.name, "Round Trip (Copy)");
    assert.equal(importRes._json.theme, TEST_THEME_ID);
    assert.equal(importRes._json.receiveThemeUpdates, true);

    // Should have a different ID and folderName
    assert.notEqual(importRes._json.id, original.id);
    assert.notEqual(importRes._json.folderName, original.folderName);

    // Both projects should exist
    const data = await projectRepo.readProjectsData();
    assert.equal(data.projects.length, 2);
  });

  it("round-trips media metadata through export and import", async () => {
    const original = await createTestProject("Media Round Trip");
    const mediaData = createTestMediaData();
    mediaRepo.writeMediaData(original.id, mediaData);

    // Export
    const { res: exportRes } = await exportTestProject(original.id);
    assert.equal(exportRes._status, 200);
    const zipFile = zipBufferToTempFile(exportRes.getBuffer());

    // Import
    const importRes = await callController(importProject, {
      file: zipFile,
    });
    assert.equal(importRes._status, 201);

    // Imported project should have the same media files
    const importedMedia = mediaRepo.getMediaFiles(importRes._json.id);
    assert.equal(importedMedia.files.length, 2);

    // Filenames, types, and paths preserved
    const photo = importedMedia.files.find((f) => f.filename === "photo.jpg");
    const banner = importedMedia.files.find((f) => f.filename === "banner.png");
    assert.ok(photo, "photo.jpg should exist");
    assert.ok(banner, "banner.png should exist");
    assert.equal(photo.type, "image/jpeg");
    assert.equal(photo.path, "/uploads/images/photo.jpg");
    assert.ok(photo.sizes.thumb, "Sizes should be preserved");
    assert.deepEqual(photo.usedIn, []);

    // IDs should be different from originals
    const originalMedia = mediaRepo.getMediaFiles(original.id);
    const originalIds = new Set(originalMedia.files.map((f) => f.id));
    for (const file of importedMedia.files) {
      assert.ok(!originalIds.has(file.id), "Imported media IDs should be regenerated");
    }
  });
});

describe("siteIdentity", () => {
  const IDENTITY = {
    category: "bakery",
    logo: "/uploads/images/logo.png",
    email: "hello@crumbly.example",
    profiles: { instagram: "https://instagram.com/crumbly" },
    locations: [
      {
        streetAddress: "1 Baker St",
        addressLocality: "Athens",
        addressCountry: "GR",
        openingHours: { monday: [{ opens: "07:00", closes: "14:00" }], sunday: [] },
      },
    ],
    text: { publicName: "Crumbly" },
  };

  beforeEach(async () => {
    await resetProjects();
  });

  it("defaults to an empty identity", async () => {
    const project = await createTestProject("Identity Default");
    assert.deepEqual(project.siteIdentity, {});
    assert.deepEqual(projectRepo.getProjectById(project.id).siteIdentity, {});
  });

  it("stores a valid identity on create", async () => {
    const project = await createTestProject("Identity Create", { siteIdentity: IDENTITY });
    assert.deepEqual(projectRepo.getProjectById(project.id).siteIdentity, IDENTITY);
  });

  it("refuses an invalid identity on create and names the fields", async () => {
    const res = await callController(createProject, {
      body: {
        name: "Identity Bad",
        description: "",
        theme: TEST_THEME_ID,
        siteIdentity: { category: "spaceport", email: "nope" },
      },
    });
    assert.equal(res._status, 400);
    assert.deepEqual(res._json.fields, [
      { field: "category", code: "unknown" },
      { field: "email", code: "invalid" },
    ]);
    assert.equal(projectRepo.getAllProjects().length, 0);
  });

  it("replaces the identity on update, strips tags, and keeps it when omitted", async () => {
    const project = await createTestProject("Identity Update", { siteIdentity: IDENTITY });

    const updated = await callController(updateProject, {
      params: { id: project.id },
      body: {
        name: "Identity Update",
        siteIdentity: {
          category: "person",
          locations: [{ streetAddress: "<i>1</i> Baker & Sons St", text: { label: "<b>Main</b>" } }],
          text: { publicName: "<b>Jo</b> Baker" },
        },
      },
    });
    assert.equal(updated._status, 200);
    assert.deepEqual(updated._json.siteIdentity, {
      category: "person",
      locations: [{ streetAddress: "1 Baker & Sons St", text: { label: "Main" } }],
      text: { publicName: "Jo Baker" },
    });

    const untouched = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Identity Update Renamed" },
    });
    assert.deepEqual(untouched._json.siteIdentity, updated._json.siteIdentity);
  });

  it("refuses an invalid identity on update without changing the stored one", async () => {
    const project = await createTestProject("Identity Update Bad", { siteIdentity: IDENTITY });
    const res = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Identity Update Bad", siteIdentity: { logo: "https://cdn.example.com/logo.png" } },
    });
    assert.equal(res._status, 400);
    assert.deepEqual(res._json.fields, [{ field: "logo", code: "invalid" }]);
    assert.deepEqual(projectRepo.getProjectById(project.id).siteIdentity, IDENTITY);
  });

  it("copies the identity to a duplicate", async () => {
    const project = await createTestProject("Identity Duplicate", { siteIdentity: IDENTITY });
    const res = await callController(duplicateProject, { params: { id: project.id } });
    assert.equal(res._status, 201);
    assert.deepEqual(projectRepo.getProjectById(res._json.id).siteIdentity, IDENTITY);
  });

  it("round-trips the identity through export and import", async () => {
    const project = await createTestProject("Identity Round Trip", { siteIdentity: IDENTITY });
    const { res: exportRes, manifest } = await exportTestProject(project.id);
    assert.equal(exportRes._status, 200);
    assert.deepEqual(manifest.project.siteIdentity, IDENTITY);

    const importRes = await callController(importProject, { file: zipBufferToTempFile(exportRes.getBuffer()) });
    assert.equal(importRes._status, 201);
    assert.deepEqual(projectRepo.getProjectById(importRes._json.id).siteIdentity, IDENTITY);
  });

  it("keeps only the valid part of an imported identity", async () => {
    const zipFile = buildImportZip(
      {
        formatVersion: "1.1",
        project: {
          name: "Identity Import",
          theme: TEST_THEME_ID,
          siteIdentity: { category: "spaceport", email: "hello@crumbly.example", profiles: { myspace: "https://myspace.com/x" } },
        },
      },
      { "theme.json": { name: "Test Theme", version: "1.0.0" } },
    );
    const res = await callController(importProject, { file: zipFile });
    assert.equal(res._status, 201);
    assert.deepEqual(projectRepo.getProjectById(res._json.id).siteIdentity, { email: "hello@crumbly.example" });
  });

  it("prunes a day with non-string times on import instead of failing", async () => {
    const zipFile = buildImportZip(
      {
        formatVersion: "1.1",
        project: {
          name: "Identity Import Hours",
          theme: TEST_THEME_ID,
          siteIdentity: {
            locations: [
              {
                addressLocality: "Athens",
                openingHours: {
                  monday: [{ opens: { toString: null }, closes: "17:00" }],
                  tuesday: [{ opens: ["09:00"], closes: "17:00" }],
                  friday: [{ opens: "09:00", closes: "17:00" }],
                },
              },
            ],
          },
        },
      },
      { "theme.json": { name: "Test Theme", version: "1.0.0" } },
    );
    const res = await callController(importProject, { file: zipFile });
    assert.equal(res._status, 201);
    assert.deepEqual(projectRepo.getProjectById(res._json.id).siteIdentity, {
      locations: [{ addressLocality: "Athens", openingHours: { friday: [{ opens: "09:00", closes: "17:00" }] } }],
    });
  });

  it("refuses non-string times on create with a field error, not a crash", async () => {
    const res = await callController(createProject, {
      body: {
        name: "Identity Bad Hours",
        description: "",
        theme: TEST_THEME_ID,
        siteIdentity: { locations: [{ openingHours: { monday: [{ opens: { toString: null }, closes: "17:00" }] } }] },
      },
    });
    assert.equal(res._status, 400);
    assert.deepEqual(res._json.fields, [{ field: "locations.0.openingHours.monday.0", code: "invalid" }]);
  });

  it("stores a profile URL exactly as given, or refuses it — never rewrites it", async () => {
    const project = await createTestProject("Identity Url");
    const url = "https://example.com/profile?query=foo&ref=site";
    const kept = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Identity Url", siteIdentity: { profiles: { facebook: url } } },
    });
    assert.equal(kept._status, 200);
    assert.equal(projectRepo.getProjectById(project.id).siteIdentity.profiles.facebook, url);

    const refused = await callController(updateProject, {
      params: { id: project.id },
      body: { name: "Identity Url", siteIdentity: { profiles: { facebook: "https://example.com/profile?query=<foo>&ref=site" } } },
    });
    assert.equal(refused._status, 400);
    assert.deepEqual(refused._json.fields, [{ field: "profiles.facebook", code: "invalid" }]);
    assert.equal(projectRepo.getProjectById(project.id).siteIdentity.profiles.facebook, url);
  });

  for (const [label, body] of [
    ["invalid business details", { siteIdentity: { email: "nope" } }],
    ["an invalid Site URL", { siteUrl: "not a url" }],
    ["a non-boolean cleanUrls", { cleanUrls: "yes" }],
    ["a non-string Site Title", { siteTitle: 42 }],
    ["a non-string Site URL", { siteUrl: 42 }],
    ["an object description", { description: { text: "x" } }],
  ]) {
    it(`leaves the folder and the row alone when a rename comes with ${label}`, async () => {
      const project = await createTestProject(`Identity Rename ${label}`);
      const oldDir = getProjectDir(project.folderName);
      const res = await callController(updateProject, {
        params: { id: project.id },
        body: { name: project.name, folderName: `${project.folderName}-renamed`, ...body },
      });
      assert.equal(res._status, 400);
      assert.ok(await fs.pathExists(oldDir), "the old directory should still exist");
      assert.ok(!(await fs.pathExists(getProjectDir(`${project.folderName}-renamed`))), "no new directory");
      assert.equal(projectRepo.getProjectById(project.id).folderName, project.folderName);
    });
  }
});

// ============================================================================
// A folder given to another project, or returned to
// ============================================================================

// In production the render engine keeps every snippet it parses for as long as
// the process runs. A project must render its own theme files in a folder it
// was given, whoever had that folder before.
describe("rendering from a reused project folder", () => {
  let previousEnv;

  beforeEach(async () => {
    await resetProjects();
    previousEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
  });

  const restoreEnv = () => {
    if (previousEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousEnv;
  };

  const writeNote = async (folderName, text) => {
    const dir = getProjectDir(folderName);
    await fs.outputFile(path.join(dir, "layout.liquid"), "{% render 'note' %}");
    await fs.outputFile(path.join(dir, "snippets", "note.liquid"), text);
  };

  const publish = (project, folderName = project.folderName) =>
    renderPageLayout(
      {
        projectId: project.id,
        projectDir: getProjectDir(folderName),
        coreWidgetsDir: path.join(TEST_ROOT, "core-widgets"),
        coreSnippetsDir: path.join(TEST_ROOT, "core-snippets"),
        getProjectData: () => null,
        getMediaFiles: async () => ({ files: [] }),
        listPages: async () => [],
        sanitizeWidgetData: () => {},
        preprocessThemeSettings: (raw) => raw,
        buildRuntimeSiteIcons: () => ({}),
      },
      { mainContent: "" },
      { slug: "index" },
      {},
      "publish",
      {},
    );

  it("renders a new project's own snippets in a deleted project's folder", async () => {
    try {
      const a = await createTestProject("Reuse A", { folderName: "reused-after-delete" });
      await writeNote(a.folderName, "note of A");
      assert.equal(await publish(a), "note of A");

      assert.ok(global.iconsCache?.has(a.id), "the render cached A's icons");
      const deleted = await callController(deleteProject, { params: { id: a.id } });
      assert.equal(deleted._status, 200);
      assert.ok(!global.iconsCache.has(a.id), "deleting A drops its render caches");
      const b = await createTestProject("Reuse B", { folderName: "reused-after-delete" });
      assert.equal(b.folderName, "reused-after-delete");
      await writeNote(b.folderName, "note of B");
      assert.equal(await publish(b), "note of B");
    } finally {
      restoreEnv();
    }
  });

  it("renders a new project's own snippets in a renamed project's former folder", async () => {
    try {
      const a = await createTestProject("Rename A", { folderName: "reused-after-rename" });
      await writeNote(a.folderName, "note of A");
      assert.equal(await publish(a), "note of A");

      assert.ok(global.iconsCache?.has(a.id), "the render cached A's icons");
      const renamed = await callController(updateProject, {
        params: { id: a.id },
        body: { name: a.name, folderName: "rename-a-moved" },
      });
      assert.equal(renamed._status, 200);
      assert.ok(!global.iconsCache.has(a.id), "renaming A drops its former folder's render caches");
      assert.equal(await publish(a, "rename-a-moved"), "note of A");

      const b = await createTestProject("Rename B", { folderName: "reused-after-rename" });
      assert.equal(b.folderName, "reused-after-rename");
      await writeNote(b.folderName, "note of B");
      assert.equal(await publish(b), "note of B");
    } finally {
      restoreEnv();
    }
  });

  it("renders a project's current snippets after it is renamed away and back", async () => {
    try {
      const a = await createTestProject("Round Trip", { folderName: "round-trip-home" });
      await writeNote(a.folderName, "note v1");
      assert.equal(await publish(a), "note v1");

      const away = await callController(updateProject, {
        params: { id: a.id },
        body: { name: a.name, folderName: "round-trip-away" },
      });
      assert.equal(away._status, 200);
      await writeNote("round-trip-away", "note v2"); // e.g. a theme update while away

      const back = await callController(updateProject, {
        params: { id: a.id },
        body: { name: a.name, folderName: "round-trip-home" },
      });
      assert.equal(back._status, 200);
      assert.equal(await publish(a), "note v2");
    } finally {
      restoreEnv();
    }
  });
});
