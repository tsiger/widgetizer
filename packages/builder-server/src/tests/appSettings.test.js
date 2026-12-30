/**
 * App Settings Test Suite
 *
 * Tests the appSettingsController which manages application settings
 * (language, media limits, image processing, export config, developer mode).
 *
 * Uses an isolated DATA_DIR so tests never touch real settings.
 *
 * Run with: node --test server/tests/appSettings.test.js
 */

import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs-extra";
import path from "node:path";
import os from "node:os";

// ============================================================================
// Isolated test environment
// ============================================================================

const TEST_ROOT = path.join(os.tmpdir(), `widgetizer-appsettings-test-${Date.now()}`);
const TEST_DATA_DIR = path.join(TEST_ROOT, "data");

process.env.DATA_ROOT = TEST_DATA_DIR;
process.env.NODE_ENV = "test";

const { getAppSettings, updateAppSettings, readAppSettingsFile, getSetting } =
  await import("../controllers/appSettingsController.js");
const { saveSettings, defaultSettings, onSettingsChanged, setSettingsUpdatePolicy } = await import(
  "../db/repositories/settingsRepository.js"
);
const { AuthorizationError } = await import("@widgetizer/core/errors");
const { getDb, closeDb } = await import("../db/index.js");

// ============================================================================
// Test helpers
// ============================================================================

function mockReq({ body = {} } = {}) {
  return {
    body,
    app: { locals: {} },
    [Symbol.for("express-validator#contexts")]: [],
  };
}

function mockRes() {
  const res = {
    _status: 200,
    _json: null,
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
  };
  return res;
}

async function callController(controllerFn, { body } = {}) {
  const req = mockReq({ body });
  const res = mockRes();
  await controllerFn(req, res);
  return res;
}

// ============================================================================
// Global setup / teardown
// ============================================================================

before(async () => {
  await fs.ensureDir(TEST_DATA_DIR);
});

beforeEach(async () => {
  // Wipe all settings rows then seed defaults
  const db = getDb();
  db.prepare("DELETE FROM app_settings WHERE key LIKE 'config:%'").run();
  saveSettings({ ...defaultSettings });
});

after(async () => {
  closeDb();
  await fs.remove(TEST_ROOT);
});

// ============================================================================
// readAppSettingsFile / getAppSettings
// ============================================================================

describe("readAppSettingsFile", () => {
  it("returns defaults when no settings exist", async () => {
    // Clear settings
    saveSettings({});
    const settings = await readAppSettingsFile();
    assert.equal(settings.general.language, "en");
    assert.equal(settings.media.maxFileSizeMB, 50);
    assert.equal(settings.developer.enabled, false);
  });

  it("returns saved settings after update", async () => {
    saveSettings({ ...defaultSettings, general: { ...defaultSettings.general, language: "de" } });
    const settings = await readAppSettingsFile();
    assert.equal(settings.general.language, "de");
  });

  it("merges saved settings with defaults (missing keys get defaults)", async () => {
    saveSettings({ general: { language: "fr" } });
    const settings = await readAppSettingsFile();
    assert.equal(settings.general.language, "fr");
    // media should come from defaults
    assert.equal(settings.media.maxFileSizeMB, 50);
  });
});

describe("getAppSettings (controller)", () => {
  it("returns 200 with settings", async () => {
    const res = await callController(getAppSettings);
    assert.equal(res._status, 200);
    assert.ok(res._json.general);
    assert.ok(res._json.media);
    assert.ok(res._json.export);
    assert.ok("enabled" in res._json.developer);
  });

  it("includes all default sections", async () => {
    const res = await callController(getAppSettings);
    assert.equal(res._json.general.language, "en");
    assert.equal(res._json.media.maxFileSizeMB, 50);
    assert.equal(res._json.export.maxVersionsToKeep, 10);
    assert.equal(res._json.export.maxImportSizeMB, 500);
    assert.equal(res._json.developer.enabled, false);
  });

  it("includes default image processing settings", async () => {
    const res = await callController(getAppSettings);
    const imgProc = res._json.media.imageProcessing;
    assert.equal(imgProc.quality, 85);
    assert.equal(imgProc.sizes.thumb.width, 150);
    assert.equal(imgProc.sizes.small.width, 480);
    assert.equal(imgProc.sizes.medium.width, 1024);
    assert.equal(imgProc.sizes.large.width, 1920);
  });
});

// ========================================================================
// updateAppSettings
// ========================================================================

describe("updateAppSettings", () => {
  it("updates and persists settings", async () => {
    const res = await callController(updateAppSettings, {
      body: { general: { language: "el" } },
    });
    assert.equal(res._status, 200);
    assert.ok(res._json.message.includes("updated"));

    // Verify persistence
    const saved = await readAppSettingsFile();
    assert.equal(saved.general.language, "el");
  });

  it("merges with existing settings (does not wipe)", async () => {
    // First set language
    await callController(updateAppSettings, {
      body: { general: { language: "it" } },
    });
    // Then update developer mode only
    await callController(updateAppSettings, {
      body: { developer: { enabled: true } },
    });

    const saved = await readAppSettingsFile();
    assert.equal(saved.developer.enabled, true);
    // media defaults should still be present
    assert.equal(saved.media.maxFileSizeMB, 50);
  });

  it("rejects negative maxFileSizeMB", async () => {
    const res = await callController(updateAppSettings, {
      body: { media: { maxFileSizeMB: -1 } },
    });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /max upload size/i);
  });

  it("validates maxFileSizeMB rejects negative string", async () => {
    const res = await callController(updateAppSettings, {
      body: { media: { maxFileSizeMB: "-5" } },
    });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /max upload size/i);
  });

  it("validates maxFileSizeMB rejects non-numeric string", async () => {
    const res = await callController(updateAppSettings, {
      body: { media: { maxFileSizeMB: "abc" } },
    });
    assert.equal(res._status, 400);
  });

  it("parses maxFileSizeMB from numeric string", async () => {
    const res = await callController(updateAppSettings, {
      body: { media: { maxFileSizeMB: "10" } },
    });
    assert.equal(res._status, 200);
    assert.equal(res._json.settings.media.maxFileSizeMB, 10);
  });

  // Export option ranges: versions-to-keep is 1-50; import size must be at least 1.
  it("rejects maxVersionsToKeep below 1", async () => {
    const res = await callController(updateAppSettings, { body: { export: { maxVersionsToKeep: 0 } } });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /versions to keep/i);
  });

  it("rejects maxVersionsToKeep above 50", async () => {
    const res = await callController(updateAppSettings, { body: { export: { maxVersionsToKeep: 51 } } });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /versions to keep/i);
  });

  it("accepts maxVersionsToKeep within 1-50", async () => {
    const res = await callController(updateAppSettings, { body: { export: { maxVersionsToKeep: 50 } } });
    assert.equal(res._status, 200);
    assert.equal(res._json.settings.export.maxVersionsToKeep, 50);
  });

  it("rejects maxImportSizeMB below 1", async () => {
    const res = await callController(updateAppSettings, { body: { export: { maxImportSizeMB: 0 } } });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /import size/i);
  });

  it("accepts a small maxImportSizeMB (no artificial floor)", async () => {
    const res = await callController(updateAppSettings, { body: { export: { maxImportSizeMB: 5 } } });
    assert.equal(res._status, 200);
    assert.equal(res._json.settings.export.maxImportSizeMB, 5);
  });

  it("rejects maxImportSizeMB above 2000", async () => {
    const res = await callController(updateAppSettings, { body: { export: { maxImportSizeMB: 2001 } } });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /import size/i);
  });

  it("validates image quality range (1-100)", async () => {
    const res = await callController(updateAppSettings, {
      body: { media: { maxFileSizeMB: 5, imageProcessing: { quality: 0 } } },
    });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /quality/i);

    const res2 = await callController(updateAppSettings, {
      body: { media: { maxFileSizeMB: 5, imageProcessing: { quality: 101 } } },
    });
    assert.equal(res2._status, 400);
  });

  it("accepts valid image quality", async () => {
    const res = await callController(updateAppSettings, {
      body: { media: { maxFileSizeMB: 5, imageProcessing: { quality: 50 } } },
    });
    assert.equal(res._status, 200);
    assert.equal(res._json.settings.media.imageProcessing.quality, 50);
  });

  it("validates image size width is positive", async () => {
    const res = await callController(updateAppSettings, {
      body: {
        media: {
          maxFileSizeMB: 5,
          imageProcessing: {
            sizes: { thumb: { width: 0, enabled: true } },
          },
        },
      },
    });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /width/i);
  });

  it("validates image size enabled flag must be boolean", async () => {
    const res = await callController(updateAppSettings, {
      body: {
        media: {
          maxFileSizeMB: 5,
          imageProcessing: {
            sizes: { thumb: { width: 150, enabled: "yes" } },
          },
        },
      },
    });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /enabled/i);
  });

  it("rejects non-object request body", async () => {
    const req = mockReq({ body: "not-an-object" });
    const res = mockRes();
    await updateAppSettings(req, res);
    assert.equal(res._status, 400);
  });

  it("deep merges: partial section preserves sibling nested keys", async () => {
    // Update only language — dateFormat should survive
    const res = await callController(updateAppSettings, {
      body: { general: { language: "de" } },
    });
    assert.equal(res._status, 200);
    const saved = await readAppSettingsFile();
    assert.equal(saved.general.language, "de");
    assert.equal(saved.general.dateFormat, "MMMM D, YYYY h:mm A");
  });

  it("deep merges: partial media update preserves imageProcessing", async () => {
    // Update only maxFileSizeMB — imageProcessing should survive
    const res = await callController(updateAppSettings, {
      body: { media: { maxFileSizeMB: 20 } },
    });
    assert.equal(res._status, 200);
    const saved = await readAppSettingsFile();
    assert.equal(saved.media.maxFileSizeMB, 20);
    assert.equal(saved.media.imageProcessing.quality, 85);
    assert.equal(saved.media.imageProcessing.sizes.thumb.width, 150);
  });

  it("deep merges: updating nested key preserves siblings at same level", async () => {
    // Update only thumb width — other sizes should survive
    const res = await callController(updateAppSettings, {
      body: { media: { imageProcessing: { sizes: { thumb: { width: 200 } } } } },
    });
    assert.equal(res._status, 200);
    const saved = await readAppSettingsFile();
    assert.equal(saved.media.imageProcessing.sizes.thumb.width, 200);
    assert.equal(saved.media.imageProcessing.sizes.thumb.enabled, true);
    assert.equal(saved.media.imageProcessing.sizes.small.width, 480);
    assert.equal(saved.media.imageProcessing.sizes.large.width, 1920);
    assert.equal(saved.media.imageProcessing.quality, 85);
  });
});

// ========================================================================
// getSetting (dot-notation lookup)
// ========================================================================

describe("getSetting", () => {
  it("retrieves a top-level setting", async () => {
    const language = await getSetting("general.language");
    assert.equal(language, "en");
  });

  it("retrieves a nested setting", async () => {
    const quality = await getSetting("media.imageProcessing.quality");
    assert.equal(quality, 85);
  });

  it("retrieves a deeply nested setting", async () => {
    const thumbWidth = await getSetting("media.imageProcessing.sizes.thumb.width");
    assert.equal(thumbWidth, 150);
  });

  it("returns default when key is missing from saved settings", async () => {
    // Save settings without media section
    saveSettings({ general: { language: "de" } });

    // media.maxFileSizeMB should fall back to default
    const maxSize = await getSetting("media.maxFileSizeMB");
    assert.equal(maxSize, 50);
  });

  it("returns null for a key that doesn't exist in defaults either", async () => {
    const result = await getSetting("nonexistent.key.path");
    assert.equal(result, null);
  });

  it("returns saved value when it differs from default", async () => {
    saveSettings({
      general: { language: "en" },
      media: { maxFileSizeMB: 20 },
      developer: { enabled: true },
    });
    const result = await getSetting("developer.enabled");
    assert.equal(result, true);
  });

  it("retrieves boolean false correctly", async () => {
    const result = await getSetting("developer.enabled");
    assert.equal(result, false);
  });
});

describe("assistant access setting", () => {
  it("is off by default", async () => {
    const settings = await readAppSettingsFile();
    assert.deepEqual(settings.assistant, { enabled: false });
  });

  it("accepts a boolean and rejects anything else", async () => {
    assert.equal((await callController(updateAppSettings, { body: { assistant: { enabled: true } } }))._status, 200);
    assert.equal((await readAppSettingsFile()).assistant.enabled, true);
    assert.equal((await callController(updateAppSettings, { body: { assistant: { enabled: "yes" } } }))._status, 400);
    assert.equal((await callController(updateAppSettings, { body: { assistant: true } }))._status, 400);
    assert.equal((await readAppSettingsFile()).assistant.enabled, true);
  });

  it("a partial save of another section leaves it alone", async () => {
    await callController(updateAppSettings, { body: { assistant: { enabled: true } } });
    await callController(updateAppSettings, { body: { general: { language: "el" } } });
    assert.equal((await readAppSettingsFile()).assistant.enabled, true);
  });
});

describe("settings update policy", () => {
  it("refuses the whole update with the policy's status and code, saving nothing", async () => {
    setSettingsUpdatePolicy((previous, next) => {
      if (!previous.assistant.enabled && next.assistant.enabled) {
        throw new AuthorizationError("Not from here.", { code: "DECISION_REQUIRED" });
      }
    });
    try {
      const res = await callController(updateAppSettings, {
        body: { assistant: { enabled: true }, general: { language: "el" } },
      });
      assert.equal(res._status, 403);
      assert.equal(res._json.code, "DECISION_REQUIRED");
      const settings = await readAppSettingsFile();
      assert.equal(settings.assistant.enabled, false);
      assert.equal(settings.general.language, defaultSettings.general.language);
      assert.equal((await callController(updateAppSettings, { body: { general: { language: "el" } } }))._status, 200);
    } finally {
      setSettingsUpdatePolicy(null);
    }
  });
});

describe("onSettingsChanged", () => {
  it("tells listeners the committed settings and what they replaced", async () => {
    const seen = [];
    const unsubscribe = onSettingsChanged((next, previous) => seen.push([previous.assistant.enabled, next.assistant.enabled]));
    try {
      await callController(updateAppSettings, { body: { assistant: { enabled: true } } });
    } finally {
      unsubscribe();
    }
    assert.deepEqual(seen, [[false, true]]);
  });

  it("a failing listener doesn't fail a save that was already committed", async () => {
    const unsubscribe = onSettingsChanged(() => {
      throw new Error("listener broke");
    });
    const originalError = console.error;
    console.error = () => {};
    try {
      const res = await callController(updateAppSettings, { body: { general: { language: "el" } } });
      assert.equal(res._status, 200);
    } finally {
      console.error = originalError;
      unsubscribe();
    }
    assert.equal((await readAppSettingsFile()).general.language, "el");
  });
});
