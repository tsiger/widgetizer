/**
 * Theme Update Service Test Suite
 *
 * Tests checkForUpdates, applyThemeUpdate, toggleThemeUpdates,
 * and mergeThemeSettings from themeUpdateService.js.
 *
 * Sets up a full project+theme environment with versioned updates
 * to verify the end-to-end update flow: detecting available updates,
 * applying files (layout, assets, widgets), merging theme.json,
 * adding new menus/templates without overwriting, and updating
 * project metadata.
 *
 * Run with: node --test server/tests/themeUpdateService.test.js
 */

import { describe, it, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs-extra";
import path from "node:path";
import os from "node:os";

// ============================================================================
// Isolated test environment
// ============================================================================

const TEST_ROOT = path.join(os.tmpdir(), `widgetizer-theme-update-svc-${Date.now()}`);
const TEST_DATA_DIR = path.join(TEST_ROOT, "data");
const TEST_THEMES_DIR = path.join(TEST_ROOT, "themes");

process.env.DATA_ROOT = TEST_DATA_DIR;
process.env.THEMES_ROOT = TEST_THEMES_DIR;
process.env.NODE_ENV = "test";

// Silence console output from production code
const _origLog = console.log;
const _origWarn = console.warn;
const _origError = console.error;
console.log = () => {};
console.warn = () => {};
console.error = () => {};

const { getProjectDir, getProjectThemeJsonPath, getThemeDir } = await import("../config.js");

const projectRepo = await import("../db/repositories/projectRepository.js");
const mediaRepo = await import("../db/repositories/mediaRepository.js");
const { buildLatestSnapshot, invalidateThemeSourceCache } = await import("../controllers/themeController.js");
const { checkForUpdates, applyThemeUpdate, mergeThemeSettings, toggleThemeUpdates } =
  await import("../services/themeUpdateService.js");
const { closeDb } = await import("../db/index.js");
const { renderPageLayout } = await import("@widgetizer/render-engine");
const { withContentWriteLock } = await import("../services/contentCoordination.js");

// ============================================================================
// Test constants
// ============================================================================

const PROJECT_ID = "update-svc-uuid";
const PROJECT_FOLDER = "update-svc-project";
const THEME_NAME = "test-update-theme";

// ============================================================================
// Global teardown
// ============================================================================

after(async () => {
  console.log = _origLog;
  console.warn = _origWarn;
  console.error = _origError;
  closeDb();
  await fs.remove(TEST_ROOT);
});

// ============================================================================
// Fixture helpers
// ============================================================================

/**
 * Create a theme on disk with base version and optional updates.
 */
async function createTheme(version, opts = {}) {
  const { updates = [], extraSettings = {} } = opts;
  const themeDir = getThemeDir(THEME_NAME);
  await fs.ensureDir(themeDir);

  // Base theme.json
  await fs.writeJson(
    path.join(themeDir, "theme.json"),
    {
      name: "Test Update Theme",
      version,
      author: "Test",
      settings: {
        colors: [{ id: "primary_color", label: "Primary", type: "color", value: "#ff0000", default: "#ff0000" }],
        ...extraSettings,
      },
    },
    { spaces: 2 },
  );

  // Base files
  await fs.writeFile(
    path.join(themeDir, "layout.liquid"),
    `<!DOCTYPE html><html><body>{{ main_content | raw }}</body></html>`,
  );
  await fs.writeFile(path.join(themeDir, "screenshot.webp"), "fake-screenshot");
  await fs.ensureDir(path.join(themeDir, "assets"));
  await fs.writeFile(path.join(themeDir, "assets", "base.css"), "body { margin: 0; }");
  await fs.ensureDir(path.join(themeDir, "widgets", "hero"));
  await fs.writeFile(path.join(themeDir, "widgets", "hero", "widget.liquid"), "<div class='hero'>v1</div>");
  await fs.writeJson(path.join(themeDir, "widgets", "hero", "schema.json"), { type: "hero" });
  await fs.ensureDir(path.join(themeDir, "locales"));
  await fs.writeJson(path.join(themeDir, "locales", "en.json"), { greeting: "Hello v1" }, { spaces: 2 });
  await fs.ensureDir(path.join(themeDir, "templates"));
  await fs.writeJson(path.join(themeDir, "templates", "home.json"), { slug: "index", name: "Home" });
  await fs.ensureDir(path.join(themeDir, "menus"));
  await fs.writeJson(path.join(themeDir, "menus", "main.json"), { name: "Main", items: [] });

  // Create update versions
  for (const update of updates) {
    const updateDir = path.join(themeDir, "updates", update.version);
    await fs.ensureDir(updateDir);
    await fs.writeJson(
      path.join(updateDir, "theme.json"),
      {
        name: "Test Update Theme",
        version: update.version,
        author: "Test",
        settings: update.settings || {
          colors: [
            { id: "primary_color", label: "Primary", type: "color", value: "#0000ff", default: "#0000ff" },
            { id: "accent_color", label: "Accent", type: "color", value: "#00ff00", default: "#00ff00" },
          ],
        },
      },
      { spaces: 2 },
    );

    // Optional updated files
    if (update.files) {
      for (const [filePath, content] of Object.entries(update.files)) {
        const fullPath = path.join(updateDir, filePath);
        await fs.ensureDir(path.dirname(fullPath));
        if (typeof content === "object") {
          await fs.writeJson(fullPath, content, { spaces: 2 });
        } else {
          await fs.writeFile(fullPath, content);
        }
      }
    }
  }
}

/**
 * Create a project with a given theme version.
 */
async function createProject(themeVersion) {
  await projectRepo.writeProjectsData({
    projects: [
      {
        id: PROJECT_ID,
        folderName: PROJECT_FOLDER,
        name: "Update Service Test",
        theme: THEME_NAME,
        themeVersion,
        receiveThemeUpdates: true,
        created: new Date().toISOString(),
        updated: new Date().toISOString(),
      },
    ],
    activeProjectId: PROJECT_ID,
  });

  const projectDir = getProjectDir(PROJECT_FOLDER);
  await fs.ensureDir(projectDir);
  await fs.ensureDir(path.join(projectDir, "pages"));
  await fs.ensureDir(path.join(projectDir, "menus"));

  // Copy base theme to project (simulating initial project creation)
  const themeDir = getThemeDir(THEME_NAME);
  await fs.copy(path.join(themeDir, "layout.liquid"), path.join(projectDir, "layout.liquid"));
  await fs.copy(path.join(themeDir, "assets"), path.join(projectDir, "assets"));
  await fs.copy(path.join(themeDir, "widgets"), path.join(projectDir, "widgets"));
  await fs.copy(path.join(themeDir, "locales"), path.join(projectDir, "locales"));

  // Project theme.json
  await fs.writeJson(
    getProjectThemeJsonPath(PROJECT_FOLDER),
    {
      name: "Test Update Theme",
      version: themeVersion,
      author: "Test",
      settings: {
        colors: [{ id: "primary_color", label: "Primary", type: "color", value: "#ff0000", default: "#ff0000" }],
      },
    },
    { spaces: 2 },
  );

  // Create a user menu (should NOT be overwritten by update)
  await fs.writeJson(
    path.join(projectDir, "menus", "main.json"),
    {
      name: "Main (customized)",
      items: [{ label: "My Custom Link", link: "/custom" }],
    },
    { spaces: 2 },
  );

  // Create a user page (should NOT be overwritten by templates from update)
  await fs.ensureDir(path.join(projectDir, "pages"));
  await fs.writeJson(
    path.join(projectDir, "pages", "index.json"),
    {
      slug: "index",
      name: "Home (customized)",
      widgets: {},
    },
    { spaces: 2 },
  );
}

// ============================================================================
// checkForUpdates
// ============================================================================

describe("checkForUpdates", () => {
  beforeEach(async () => {
    closeDb();
    await fs.remove(TEST_DATA_DIR);
    await fs.remove(TEST_THEMES_DIR);
    invalidateThemeSourceCache();
  });

  it("detects when update is available", async () => {
    // Theme at v1.0.0, has update v1.1.0, latest/ built at v1.1.0
    await createTheme("1.0.0", {
      updates: [{ version: "1.1.0", files: { "layout.liquid": "<html>v1.1</html>" } }],
    });
    // Build latest/ so getThemeSourceDir returns latest/ with v1.1.0
    await buildLatestSnapshot(THEME_NAME);

    // Project still at v1.0.0
    await createProject("1.0.0");

    const result = await checkForUpdates(PROJECT_ID);
    assert.equal(result.hasUpdate, true);
    assert.equal(result.currentVersion, "1.0.0");
    assert.equal(result.latestVersion, "1.1.0");
  });

  it("returns false when project is up-to-date", async () => {
    await createTheme("1.0.0");
    await createProject("1.0.0");

    const result = await checkForUpdates(PROJECT_ID);
    assert.equal(result.hasUpdate, false);
    assert.equal(result.currentVersion, "1.0.0");
    assert.equal(result.latestVersion, "1.0.0");
  });

  it("returns false when update is available but receiveThemeUpdates is disabled", async () => {
    await createTheme("1.0.0");
    // Create project at older version but with updates disabled
    await projectRepo.writeProjectsData({
      projects: [
        {
          id: PROJECT_ID,
          folderName: PROJECT_FOLDER,
          name: "Update Service Test",
          theme: THEME_NAME,
          themeVersion: "0.9.0",
          receiveThemeUpdates: false,
          created: new Date().toISOString(),
          updated: new Date().toISOString(),
        },
      ],
      activeProjectId: PROJECT_ID,
    });

    const result = await checkForUpdates(PROJECT_ID);
    assert.equal(result.hasUpdate, false);
    // Versions should still be reported even when updates are disabled
    assert.equal(result.currentVersion, "0.9.0");
    assert.equal(result.latestVersion, "1.0.0");
  });

  it("handles missing theme gracefully", async () => {
    // Create project referencing a theme that doesn't exist on disk
    await projectRepo.writeProjectsData({
      projects: [
        {
          id: PROJECT_ID,
          folderName: PROJECT_FOLDER,
          name: "Test",
          theme: "nonexistent-theme",
          themeVersion: "1.0.0",
          created: new Date().toISOString(),
        },
      ],
      activeProjectId: PROJECT_ID,
    });

    const result = await checkForUpdates(PROJECT_ID);
    assert.equal(result.hasUpdate, false);
    assert.equal(result.latestVersion, "unknown");
  });

  it("throws for nonexistent project", async () => {
    // Seed an empty project list — target project is intentionally absent
    await projectRepo.writeProjectsData({ projects: [], activeProjectId: null });

    await assert.rejects(
      () => checkForUpdates("nonexistent-uuid"),
      (err) => {
        assert.ok(err.message.includes("not found"));
        return true;
      },
    );
  });
});

// ============================================================================
// applyThemeUpdate
// ============================================================================

describe("applyThemeUpdate", () => {
  beforeEach(async () => {
    closeDb();
    await fs.remove(TEST_DATA_DIR);
    await fs.remove(TEST_THEMES_DIR);
    invalidateThemeSourceCache();
  });

  it("copies updatable paths from theme to project", async () => {
    await createTheme("1.0.0", {
      updates: [
        {
          version: "1.1.0",
          files: {
            "layout.liquid": "<html>UPDATED v1.1</html>",
            "assets/new-feature.css": ".new { display: block; }",
            "widgets/hero/widget.liquid": "<div class='hero'>v1.1</div>",
          },
        },
      ],
    });
    await buildLatestSnapshot(THEME_NAME);
    await createProject("1.0.0");

    const result = await applyThemeUpdate(PROJECT_ID);
    assert.ok(result.success);
    assert.equal(result.previousVersion, "1.0.0");
    assert.equal(result.newVersion, "1.1.0");

    // Verify updated files in project
    const projectDir = getProjectDir(PROJECT_FOLDER);
    const layout = await fs.readFile(path.join(projectDir, "layout.liquid"), "utf8");
    assert.ok(layout.includes("UPDATED v1.1"), "Layout should be updated to v1.1");

    const heroWidget = await fs.readFile(path.join(projectDir, "widgets", "hero", "widget.liquid"), "utf8");
    assert.ok(heroWidget.includes("v1.1"), "Hero widget should be updated");

    const newCss = await fs.readFile(path.join(projectDir, "assets", "new-feature.css"), "utf8");
    assert.ok(newCss.includes(".new"), "New asset file should be added");
  });

  it("replaces collection-types from the theme but preserves user collections", async () => {
    await createTheme("1.0.0", {
      updates: [
        {
          version: "1.1.0",
          files: {
            // theme ships an updated portfolio schema in the update
            "collection-types/portfolio/schema.json": { type: "portfolio", schemaVersion: 2 },
          },
        },
      ],
    });
    // base theme collection-types (v1) so latest snapshot starts from it
    const themeDir = getThemeDir(THEME_NAME);
    await fs.outputJson(path.join(themeDir, "collection-types", "portfolio", "schema.json"), {
      type: "portfolio",
      schemaVersion: 1,
    });
    await buildLatestSnapshot(THEME_NAME);
    await createProject("1.0.0");

    const projectDir = getProjectDir(PROJECT_FOLDER);
    // project's copied (base) schema + user-authored item data
    await fs.outputJson(path.join(projectDir, "collection-types", "portfolio", "schema.json"), {
      type: "portfolio",
      schemaVersion: 1,
    });
    await fs.outputJson(path.join(projectDir, "collections", "portfolio", "alpha.json"), {
      id: "alpha",
      slug: "alpha",
      uuid: "u-alpha",
      settings: { title: "Alpha" },
    });

    await applyThemeUpdate(PROJECT_ID);

    // collection-types REPLACED from the theme (now schemaVersion 2) — a
    // preset-derived project ends up identical to a non-preset one.
    const schema = await fs.readJson(path.join(projectDir, "collection-types", "portfolio", "schema.json"));
    assert.equal(schema.schemaVersion, 2, "collection-types should be replaced from the theme");

    // collections/ (user item data) is PROTECTED — untouched by the update.
    const item = await fs.readJson(path.join(projectDir, "collections", "portfolio", "alpha.json"));
    assert.equal(item.uuid, "u-alpha");
    assert.equal(item.settings.title, "Alpha");
  });

  it("renders with the updated snippets straight after the update", async () => {
    await createTheme("1.0.0", {
      updates: [
        { version: "1.1.0", files: { "layout.liquid": "{% render 'note' %}", "snippets/note.liquid": "note v1.1" } },
      ],
    });
    await fs.outputFile(path.join(getThemeDir(THEME_NAME), "snippets", "note.liquid"), "note v1");
    await buildLatestSnapshot(THEME_NAME);
    await createProject("1.0.0");
    const projectDir = getProjectDir(PROJECT_FOLDER);
    await fs.outputFile(path.join(projectDir, "snippets", "note.liquid"), "note v1");
    await fs.writeFile(path.join(projectDir, "layout.liquid"), "{% render 'note' %}");

    const deps = {
      projectId: PROJECT_ID,
      projectDir,
      coreWidgetsDir: path.join(TEST_ROOT, "core-widgets"),
      coreSnippetsDir: path.join(TEST_ROOT, "core-snippets"),
      getProjectData: () => null,
      getMediaFiles: async () => ({ files: [] }),
      listPages: async () => [],
      sanitizeWidgetData: () => {},
      preprocessThemeSettings: (raw) => raw,
      buildRuntimeSiteIcons: () => ({}),
    };
    const render = () => renderPageLayout(deps, { mainContent: "" }, { slug: "index" }, {}, "publish", {});

    // The packaged app runs in production, where the engine caches parsed snippets.
    process.env.NODE_ENV = "production";
    try {
      assert.equal(await render(), "note v1");
      await applyThemeUpdate(PROJECT_ID);
      assert.equal(await render(), "note v1.1");
    } finally {
      process.env.NODE_ENV = "test";
    }
  });

  it("adds new menus without overwriting existing user menus", async () => {
    await createTheme("1.0.0", {
      updates: [
        {
          version: "1.1.0",
          files: {
            // The update's theme source will include a new menu
            "menus/footer.json": { name: "Footer", items: [{ label: "About", link: "/about" }] },
          },
        },
      ],
    });
    await buildLatestSnapshot(THEME_NAME);
    await createProject("1.0.0");

    await applyThemeUpdate(PROJECT_ID);

    const projectDir = getProjectDir(PROJECT_FOLDER);

    // User's main.json should be PRESERVED (not overwritten)
    const mainMenu = await fs.readJson(path.join(projectDir, "menus", "main.json"));
    assert.ok(mainMenu.name.includes("customized"), "User's main menu should be preserved");
    assert.ok(mainMenu.items[0].label === "My Custom Link", "User's menu items should be preserved");

    // New footer.json should be ADDED
    const footerMenu = await fs.readJson(path.join(projectDir, "menus", "footer.json"));
    assert.equal(footerMenu.name, "Footer");
  });

  it("adds new templates as pages without overwriting existing", async () => {
    await createTheme("1.0.0", {
      updates: [
        {
          version: "1.1.0",
          files: {
            "templates/contact.json": { slug: "contact", name: "Contact Page" },
          },
        },
      ],
    });
    await buildLatestSnapshot(THEME_NAME);
    await createProject("1.0.0");

    await applyThemeUpdate(PROJECT_ID);

    const projectDir = getProjectDir(PROJECT_FOLDER);

    // index.json (mapped from home template) should be PRESERVED
    const homePage = await fs.readJson(path.join(projectDir, "pages", "index.json"));
    assert.ok(homePage.name.includes("customized"), "User's home page should be preserved");

    // contact.json should be ADDED
    const contactPage = await fs.readJson(path.join(projectDir, "pages", "contact.json"));
    assert.equal(contactPage.name, "Contact Page");
  });

  it("merges theme.json settings preserving user values", async () => {
    await createTheme("1.0.0", {
      updates: [
        {
          version: "1.1.0",
          settings: {
            colors: [
              // primary_color exists in user's settings — user value should be preserved
              { id: "primary_color", label: "Primary", type: "color", value: "#0000ff", default: "#0000ff" },
              // accent_color is NEW — should use the new default value
              { id: "accent_color", label: "Accent", type: "color", value: "#00ff00", default: "#00ff00" },
            ],
          },
        },
      ],
    });
    await buildLatestSnapshot(THEME_NAME);
    await createProject("1.0.0");

    await applyThemeUpdate(PROJECT_ID);

    const projectTheme = await fs.readJson(getProjectThemeJsonPath(PROJECT_FOLDER));

    // Version should be updated
    assert.equal(projectTheme.version, "1.1.0");

    // User's primary_color value (#ff0000) should be preserved, not overwritten with #0000ff
    const primary = projectTheme.settings.colors.find((s) => s.id === "primary_color");
    assert.equal(primary.value, "#ff0000", "User's customized primary color should be preserved");

    // New accent_color should use the new default
    const accent = projectTheme.settings.colors.find((s) => s.id === "accent_color");
    assert.ok(accent, "New accent_color setting should be added");
    assert.equal(accent.value, "#00ff00");
  });

  it("keeps the look of the preset the project was created from", async () => {
    const globalSettings = (accent) => ({
      global: {
        colors: [
          { id: "accent_color", label: "Accent", type: "color", default: accent },
          { id: "text_color", label: "Text", type: "color", default: "#111111" },
        ],
      },
    });
    await createTheme("1.0.0", {
      updates: [
        {
          version: "1.1.0",
          settings: globalSettings("#00ff00"),
          files: { "presets/warm/preset.json": { settings: { accent_color: "#ff6600" } } },
        },
      ],
    });
    await buildLatestSnapshot(THEME_NAME);
    await createProject("1.0.0");
    projectRepo.updateProject(PROJECT_ID, { preset: "warm" });
    // As creation leaves it: the preset's colour is the default, and the owner set the text colour.
    const created = globalSettings("#ff6600");
    created.global.colors[1].value = "#222222";
    await fs.writeJson(getProjectThemeJsonPath(PROJECT_FOLDER), { version: "1.0.0", settings: created });

    await applyThemeUpdate(PROJECT_ID);

    const colors = (await fs.readJson(getProjectThemeJsonPath(PROJECT_FOLDER))).settings.global.colors;
    assert.equal(colors.find((s) => s.id === "accent_color").default, "#ff6600", "the preset's colour is kept");
    assert.equal(colors.find((s) => s.id === "text_color").value, "#222222", "the owner's colour is kept");
  });

  it("keeps old project locales until apply and then replaces them", async () => {
    await createTheme("1.0.0", {
      updates: [
        {
          version: "1.1.0",
          files: {
            "locales/en.json": { greeting: "Hello v1.1", badge: "New" },
          },
        },
      ],
    });
    await buildLatestSnapshot(THEME_NAME);
    await createProject("1.0.0");

    const projectDir = getProjectDir(PROJECT_FOLDER);
    const projectLocalesPath = path.join(projectDir, "locales", "en.json");

    const beforeApply = await fs.readJson(projectLocalesPath);
    assert.equal(beforeApply.greeting, "Hello v1");
    assert.equal(beforeApply.badge, undefined);

    await applyThemeUpdate(PROJECT_ID);

    const afterApply = await fs.readJson(projectLocalesPath);
    assert.equal(afterApply.greeting, "Hello v1.1");
    assert.equal(afterApply.badge, "New");
  });

  it("refreshes media usage after theme updates add pages and theme media", async () => {
    await createTheme("1.0.0", {
      updates: [
        {
          version: "1.1.0",
          settings: {
            colors: [
              { id: "primary_color", label: "Primary", type: "color", value: "#0000ff", default: "#0000ff" },
            ],
            global: {
              branding: [
                {
                  id: "site_logo",
                  label: "Site Logo",
                  type: "image",
                  value: "/uploads/images/photo.jpg",
                  default: "/uploads/images/photo.jpg",
                },
              ],
            },
          },
          files: {
            "templates/gallery.json": {
              slug: "gallery",
              name: "Gallery",
              widgets: {
                hero: {
                  settings: {
                    image: "/uploads/images/banner.png",
                  },
                },
              },
            },
          },
        },
      ],
    });
    await buildLatestSnapshot(THEME_NAME);
    await createProject("1.0.0");

    mediaRepo.writeMediaData(PROJECT_ID, {
      files: [
        {
          id: "photo-1",
          filename: "photo.jpg",
          type: "image/jpeg",
          path: "/uploads/images/photo.jpg",
          usedIn: [],
        },
        {
          id: "banner-1",
          filename: "banner.png",
          type: "image/png",
          path: "/uploads/images/banner.png",
          usedIn: [],
        },
      ],
    });

    await applyThemeUpdate(PROJECT_ID);

    const media = mediaRepo.getMediaFiles(PROJECT_ID);
    const photo = media.files.find((file) => file.filename === "photo.jpg");
    const banner = media.files.find((file) => file.filename === "banner.png");

    assert.deepEqual(photo.usedIn, ["global:theme-settings"]);
    const galleryPage = await fs.readJSON(path.join(getProjectDir(PROJECT_FOLDER), "pages", "gallery.json"));
    assert.deepEqual(banner.usedIn, [`page:${galleryPage.uuid}`]);
  });

  it("updates project metadata in the projects table", async () => {
    await createTheme("1.0.0", {
      updates: [{ version: "1.1.0", files: { "layout.liquid": "updated" } }],
    });
    await buildLatestSnapshot(THEME_NAME);
    await createProject("1.0.0");

    await applyThemeUpdate(PROJECT_ID);

    const projectsData = await projectRepo.readProjectsData();
    const project = projectsData.projects.find((p) => p.id === PROJECT_ID);
    assert.equal(project.themeVersion, "1.1.0");
    assert.ok(project.lastThemeUpdateAt, "Should record update timestamp");
    assert.equal(project.lastThemeUpdateVersion, "1.1.0");
  });

  it("returns no-op when already up-to-date", async () => {
    await createTheme("1.0.0"); // No updates
    await createProject("1.0.0");

    const result = await applyThemeUpdate(PROJECT_ID);
    assert.equal(result.success, false);
    assert.ok(result.message.includes("No update"));
    assert.equal(result.previousVersion, "1.0.0");
  });

  it("handles missing updatable paths gracefully", async () => {
    // Create an update that only touches layout — no snippets dir exists
    await createTheme("1.0.0", {
      updates: [
        {
          version: "1.1.0",
          files: { "layout.liquid": "updated layout" },
        },
      ],
    });
    await buildLatestSnapshot(THEME_NAME);
    await createProject("1.0.0");

    // Should not throw even though snippets/ doesn't exist in theme
    const result = await applyThemeUpdate(PROJECT_ID);
    assert.ok(result.success);
    assert.equal(result.newVersion, "1.1.0");
  });
});

// ============================================================================
// mergeThemeSettings
// ============================================================================

describe("mergeThemeSettings", () => {
  it("preserves user values for existing settings", () => {
    const userTheme = {
      name: "My Theme",
      version: "1.0.0",
      settings: {
        colors: [{ id: "primary", value: "#custom-red" }],
      },
    };
    const newTheme = {
      name: "My Theme",
      version: "1.1.0",
      settings: {
        colors: [
          { id: "primary", value: "#new-default", default: "#new-default" },
          { id: "accent", value: "#green", default: "#green" },
        ],
      },
    };

    const merged = mergeThemeSettings(userTheme, newTheme);
    assert.equal(merged.version, "1.1.0");

    const primary = merged.settings.colors.find((s) => s.id === "primary");
    assert.equal(primary.value, "#custom-red", "User value should be preserved");

    const accent = merged.settings.colors.find((s) => s.id === "accent");
    assert.equal(accent.value, "#green", "New setting should use default");
  });

  it("takes the new theme's image sizes, whole", () => {
    const theme = (imageSizes) => ({ settings: { global: {}, ...(imageSizes && { imageSizes }) } });
    const old = theme({ card: { width: 500, enabled: false, quality: 60 }, gone: { width: 300 } });
    const sizesAfter = (from, to) => mergeThemeSettings(from, to).settings.imageSizes;

    assert.deepEqual(sizesAfter(old, theme({ card: { width: 1000, enabled: true } })), { card: { width: 1000, enabled: true } });
    assert.deepEqual(sizesAfter(theme(), theme({ card: { width: 1000 } })), { card: { width: 1000 } });
    assert.equal(sizesAfter(old, theme()), undefined);
  });

  it("keeps the owner's value for a setting the update moved to another group", () => {
    const userTheme = {
      version: "1.0.0",
      settings: { global: { advanced: [{ id: "custom_css", type: "code", value: "a{}" }] } },
    };
    const newTheme = {
      version: "1.1.0",
      settings: { global: { advanced: [], code: [{ id: "custom_css", type: "code", default: "" }] } },
    };

    const merged = mergeThemeSettings(userTheme, newTheme);
    assert.equal(merged.settings.global.code[0].value, "a{}");
  });

  it("keeps a moved setting's saved value over a value the new schema ships, however falsy", () => {
    for (const saved of ["", false, 0, null, "OWNER"]) {
      const userTheme = { settings: { global: { advanced: [{ id: "x", type: "text", value: saved }] } } };
      const newTheme = { settings: { global: { advanced: [], general: [{ id: "x", type: "text", value: "AUTHOR" }] } } };
      assert.equal(mergeThemeSettings(userTheme, newTheme).settings.global.general[0].value, saved);
    }
  });

  it("is not fooled by a header that shares the moved setting's id", () => {
    const userTheme = {
      settings: {
        global: {
          advanced: [{ id: "custom_css", type: "code", value: "OWNER" }],
          code: [{ id: "custom_css", type: "header", content: "Code" }],
        },
      },
    };
    const newTheme = { settings: { global: { code: [{ id: "custom_css", type: "code", default: "" }] } } };
    assert.equal(mergeThemeSettings(userTheme, newTheme).settings.global.code[0].value, "OWNER");
  });

  it("does not guess when the moved id was repeated in the old file", () => {
    const userTheme = {
      settings: { global: { a: [{ id: "x", type: "text", value: "A" }], b: [{ id: "x", type: "text", value: "B" }] } },
    };
    const newTheme = { settings: { global: { c: [{ id: "x", type: "text", default: "D" }] } } };
    assert.equal(mergeThemeSettings(userTheme, newTheme).settings.global.c[0].value, undefined);
  });

  it("leaves both inputs untouched, so one new schema can serve several projects", () => {
    const newTheme = { settings: { global: { advanced: [], code: [{ id: "custom_css", type: "code", default: "" }] } } };
    const schemaBefore = JSON.stringify(newTheme);
    const owner = (css) => ({ settings: { global: { advanced: [{ id: "custom_css", type: "code", value: css }], code: [] } } });
    const ownerA = owner("A");
    const ownerABefore = JSON.stringify(ownerA);

    assert.equal(mergeThemeSettings(ownerA, newTheme).settings.global.code[0].value, "A");
    assert.equal(mergeThemeSettings(owner("B"), newTheme).settings.global.code[0].value, "B");
    assert.equal(JSON.stringify(newTheme), schemaBefore);
    assert.equal(JSON.stringify(ownerA), ownerABefore);
  });

  it("does not resurrect a default the new schema removed", () => {
    // The merged item starts as a copy of the NEW schema item, so a `default`
    // the theme author removed must stay removed even when the user's stored
    // copy still carries one (only the user's `value` is preserved).
    const userTheme = {
      version: "1.0.0",
      settings: { colors: [{ id: "primary", value: "#custom", default: "#old-default" }] },
    };
    const newTheme = {
      version: "1.1.0",
      settings: { colors: [{ id: "primary", value: "#new" }] },
    };

    const merged = mergeThemeSettings(userTheme, newTheme);
    const primary = merged.settings.colors.find((s) => s.id === "primary");
    assert.equal(primary.value, "#custom", "User value should be preserved");
    assert.equal("default" in primary, false, "Removed default must not be resurrected");
  });

  it("drops settings removed by theme author", () => {
    const userTheme = {
      version: "1.0.0",
      settings: {
        colors: [
          { id: "primary", value: "#red" },
          { id: "deprecated", value: "#old" },
        ],
      },
    };
    const newTheme = {
      version: "1.1.0",
      settings: {
        colors: [
          { id: "primary", value: "#red", default: "#red" },
          // 'deprecated' is intentionally removed
        ],
      },
    };

    const merged = mergeThemeSettings(userTheme, newTheme);
    const deprecated = merged.settings.colors.find((s) => s.id === "deprecated");
    assert.equal(deprecated, undefined, "Removed settings should not appear");
  });

  it("handles nested settings objects", () => {
    const userTheme = {
      version: "1.0.0",
      settings: {
        typography: {
          heading: [{ id: "font_family", value: "Georgia" }],
        },
      },
    };
    const newTheme = {
      version: "1.1.0",
      settings: {
        typography: {
          heading: [
            { id: "font_family", value: "Arial", default: "Arial" },
            { id: "font_size", value: "2rem", default: "2rem" },
          ],
        },
      },
    };

    const merged = mergeThemeSettings(userTheme, newTheme);
    const fontFamily = merged.settings.typography.heading.find((s) => s.id === "font_family");
    assert.equal(fontFamily.value, "Georgia", "User's font choice should be preserved");

    const fontSize = merged.settings.typography.heading.find((s) => s.id === "font_size");
    assert.equal(fontSize.value, "2rem", "New setting should use default");
  });
});

// ============================================================================
// toggleThemeUpdates
// ============================================================================

describe("toggleThemeUpdates", () => {
  beforeEach(async () => {
    closeDb();
    await fs.remove(TEST_DATA_DIR);
    await fs.remove(TEST_THEMES_DIR);
    await createTheme("1.0.0");
    await createProject("1.0.0");
  });

  it("enables theme update notifications", async () => {
    const result = await toggleThemeUpdates(PROJECT_ID, true);
    assert.ok(result.success);
    assert.equal(result.receiveThemeUpdates, true);

    const data = await projectRepo.readProjectsData();
    const project = data.projects.find((p) => p.id === PROJECT_ID);
    assert.equal(project.receiveThemeUpdates, true);
  });

  it("disables theme update notifications", async () => {
    const result = await toggleThemeUpdates(PROJECT_ID, false);
    assert.ok(result.success);
    assert.equal(result.receiveThemeUpdates, false);

    const data = await projectRepo.readProjectsData();
    const project = data.projects.find((p) => p.id === PROJECT_ID);
    assert.equal(project.receiveThemeUpdates, false);
  });

  it("throws for nonexistent project", async () => {
    await assert.rejects(
      () => toggleThemeUpdates("fake-project-uuid", true),
      (err) => {
        assert.ok(err.message.includes("not found"));
        return true;
      },
    );
  });
});

// ============================================================================
// An update and a theme-settings save take turns
// ============================================================================

describe("applyThemeUpdate and concurrent content writes", () => {
  beforeEach(async () => {
    closeDb();
    await fs.remove(TEST_DATA_DIR);
    await fs.remove(TEST_THEMES_DIR);
    invalidateThemeSourceCache();
  });

  // The update reads and merges theme.json while preparing, and writes the merge
  // in its swap. A save landing in between used to be overwritten by the swap.
  it("holds the content-write section, so a save started mid-update lands on top of it", async () => {
    await createTheme("1.0.0", { updates: [{ version: "1.1.0" }] });
    await buildLatestSnapshot(THEME_NAME);
    await createProject("1.0.0");
    const themeJsonPath = getProjectThemeJsonPath(PROJECT_FOLDER);
    const stageDir = path.join(getProjectDir(PROJECT_FOLDER), ".theme-update-stage");

    const update = applyThemeUpdate(PROJECT_ID);
    // Wait until the update is preparing (its staging directory exists).
    for (let i = 0; i < 500 && !(await fs.pathExists(stageDir)); i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.ok(await fs.pathExists(stageDir), "the update had not started preparing; the test would prove nothing");
    let sawUpdateInProgress = null;
    const save = withContentWriteLock(PROJECT_ID, async () => {
      sawUpdateInProgress = await fs.pathExists(stageDir);
      const theme = await fs.readJson(themeJsonPath);
      theme.settings.colors[0].value = "#123456";
      await fs.writeJson(themeJsonPath, theme, { spaces: 2 });
    });
    const [result] = await Promise.all([update, save]);

    assert.ok(result.success);
    assert.equal(sawUpdateInProgress, false, "the save ran while the update was still in progress");
    const saved = await fs.readJson(themeJsonPath);
    assert.equal(saved.version, "1.1.0");
    assert.equal(saved.settings.colors.find((s) => s.id === "primary_color").value, "#123456");
  });
});
