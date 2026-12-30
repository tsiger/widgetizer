/**
 * Media Controller Test Suite
 *
 * Tests the media pipeline: readMediaFile/writeMediaFile (with locking),
 * atomicUpdateMediaFile, getProjectMedia, uploadProjectMedia (with sharp
 * image processing), updateMediaMetadata, deleteProjectMedia,
 * bulkDeleteProjectMedia, serveProjectMedia, getMediaFileUsage,
 * and refreshMediaUsage.
 *
 * Uses a realistic isolated project with actual image files processed
 * by sharp and media.json metadata tracking.
 *
 * Run with: node --test server/tests/media.test.js
 */

import { describe, it, before, after, afterEach, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "fs-extra";
import path from "node:path";
import os from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import sharp from "sharp";

// ============================================================================
// Isolated test environment
// ============================================================================

const TEST_ROOT = path.join(os.tmpdir(), `widgetizer-media-test-${Date.now()}`);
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

const {
  getProjectDir,
  getProjectPagesDir,
  getProjectImagesDir,
  getThemeDir,
} = await import("../config.js");

const projectRepo = await import("../db/repositories/projectRepository.js");
const mediaRepo = await import("../db/repositories/mediaRepository.js");

const { readMediaFile } = await import("../services/mediaService.js");

const {
  writeMediaFile,
  atomicUpdateMediaFile,
  getProjectMedia,
  uploadProjectMedia,
  updateMediaMetadata,
  deleteProjectMedia,
  bulkDeleteProjectMedia,
  serveProjectMedia,
  getMediaFileUsage,
  refreshMediaUsage,
} = await import("../controllers/mediaController.js");
const { closeDb } = await import("../db/index.js");
const { metadataValidators } = await import("../routes/media.js");
const { LocalAssetStorageAdapter, LocalStorageAdapter } = await import("@widgetizer/adapters-local");

// Real local asset adapter, rooted at the test data dir — so the byte-I/O the
// controllers now do through req.adapters.assetStorage lands at the same on-disk
// location the suite asserts against (DATA_DIR/projects/<folder>/uploads/...).
const testAssetStorage = new LocalAssetStorageAdapter({ dataRoot: TEST_DATA_DIR });
const testStorage = new LocalStorageAdapter({ dataRoot: TEST_DATA_DIR });

// ============================================================================
// Test constants
// ============================================================================

const PROJECT_ID = "media-test-uuid";
const PROJECT_FOLDER = "media-test-project";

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
// Mock helpers
// ============================================================================

function mockReq({ params = {}, body = {}, files = null, file = null, scope, query = {}, activeProject } = {}) {
  return {
    params,
    body,
    query,
    // resolveActiveProject supplies this in real routes; the language helpers
    // resolve a request's `?language=` against it.
    activeProject,
    files,
    file,
    // Migrated management handlers read the active project from req.scope (set by
    // resolveActiveProject in real routes); derive it from params here so these
    // direct-controller tests exercise the same code path. folderName is what the
    // asset adapter needs to resolve the on-disk uploads dir.
    scope: scope ?? { projectId: params.projectId, folderName: PROJECT_FOLDER },
    // setupBuilderServer attaches req.adapters per-router in real routes; inject the
    // real local adapters here so byte-I/O hits the test data dir.
    adapters: {
      assetStorage: testAssetStorage,
      storage: testStorage,
    },
    app: { locals: {} },
    [Symbol.for("express-validator#contexts")]: [],
  };
}

function mockRes() {
  const res = {
    _status: 200,
    _json: null,
    _headers: {},
    _piped: false,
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
    // For file streaming (serveProjectMedia pipes to res)
    write() {},
    end() {
      res._piped = true;
    },
    on() {
      return res;
    },
    once() {
      return res;
    },
    emit() {
      return res;
    },
    removeListener() {
      return res;
    },
  };
  return res;
}

async function callController(fn, { params, body, files, file, query, activeProject } = {}) {
  const req = mockReq({ params, body, files, file, query, activeProject });
  const res = mockRes();
  await fn(req, res);
  return res;
}

/**
 * Create a real test JPEG image using sharp.
 * Returns a Buffer.
 */
async function createTestJpeg(width = 200, height = 150) {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 100, g: 150, b: 200 },
    },
  })
    .jpeg({ quality: 80 })
    .toBuffer();
}

/**
 * Create a real test PNG image using sharp.
 */
async function createTestPng(width = 100, height = 100) {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 255, g: 0, b: 0, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

/**
 * Create a real test WebP image using sharp.
 */
async function createTestWebp(width = 100, height = 100) {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 0, g: 120, b: 255, alpha: 1 },
    },
  })
    .webp({ quality: 100 })
    .toBuffer();
}

/**
 * Create a tiny valid GIF buffer.
 */
function createTestGif() {
  return Buffer.from(
    "47494638396101000100800000000000ffffff21f90401000000002c00000000010001000002024401003b",
    "hex",
  );
}

async function withMockedPlatform(platform, fn) {
  const originalDescriptor = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", {
    configurable: true,
    value: platform,
  });

  try {
    return await fn();
  } finally {
    Object.defineProperty(process, "platform", originalDescriptor);
  }
}

// ============================================================================
// Setup
// ============================================================================

before(async () => {
  // Seed projects in the test DB
  await projectRepo.writeProjectsData({
    projects: [
      {
        id: PROJECT_ID,
        folderName: PROJECT_FOLDER,
        name: "Media Test Project",
        theme: "__media_test_theme__",
        siteUrl: "https://example.com",
        created: new Date().toISOString(),
      },
    ],
    activeProjectId: PROJECT_ID,
  });

  const projectDir = getProjectDir(PROJECT_FOLDER);
  await fs.ensureDir(projectDir);
  await fs.ensureDir(getProjectPagesDir(PROJECT_FOLDER));
  await fs.ensureDir(getProjectImagesDir(PROJECT_FOLDER));
});

// ============================================================================
// readMediaFile
// ============================================================================

describe("readMediaFile", () => {
  beforeEach(async () => {
    // Clear media data before each test
    await writeMediaFile(PROJECT_ID, { files: [] });
  });

  it("returns empty files array when no media exists", async () => {
    const data = await readMediaFile(PROJECT_ID);
    assert.ok(Array.isArray(data.files));
    assert.equal(data.files.length, 0);
  });

  it("returns existing media data", async () => {
    await writeMediaFile(
      PROJECT_ID,
      {
        files: [{ id: "test-1", filename: "photo.jpg", path: "/uploads/images/photo.jpg", type: "image/jpeg" }],
      },
    );

    const data = await readMediaFile(PROJECT_ID);
    assert.equal(data.files.length, 1);
    assert.equal(data.files[0].id, "test-1");
    assert.equal(data.files[0].filename, "photo.jpg");
  });

  it("throws when project does not exist", async () => {
    await assert.rejects(
      () => readMediaFile("nonexistent-project-uuid"),
      (err) => {
        assert.ok(err.message.includes("not found") || err.code === "PROJECT_NOT_FOUND");
        return true;
      },
    );
  });
});

// ============================================================================
// writeMediaFile
// ============================================================================

describe("writeMediaFile", () => {
  it("writes media data", async () => {
    const testData = {
      files: [{ id: "write-1", filename: "test.jpg", path: "/uploads/images/test.jpg", type: "image/jpeg" }],
    };
    await writeMediaFile(PROJECT_ID, testData);

    const saved = await readMediaFile(PROJECT_ID);
    assert.equal(saved.files.length, 1);
    assert.equal(saved.files[0].id, "write-1");
  });

  it("overwrites existing data", async () => {
    await writeMediaFile(PROJECT_ID, { files: [{ id: "old" }] });
    await writeMediaFile(PROJECT_ID, { files: [{ id: "new-1" }, { id: "new-2" }] });

    const saved = await readMediaFile(PROJECT_ID);
    assert.equal(saved.files.length, 2);
  });

  it("handles concurrent writes safely (no data corruption)", async () => {
    // Fire multiple writes concurrently — SQLite serializes them
    const writes = [];
    for (let i = 0; i < 5; i++) {
      writes.push(writeMediaFile(PROJECT_ID, { files: [{ id: `concurrent-${i}` }] }));
    }
    await Promise.all(writes);

    // The last write to complete should be the final state
    const data = await readMediaFile(PROJECT_ID);
    assert.equal(data.files.length, 1);
    assert.ok(data.files[0].id.startsWith("concurrent-"));
  });
});

// ============================================================================
// atomicUpdateMediaFile
// ============================================================================

describe("atomicUpdateMediaFile", () => {
  beforeEach(async () => {
    // Seed with known state
    await writeMediaFile(
      PROJECT_ID,
      {
        files: [
          { id: "atomic-1", filename: "a.jpg", usedIn: [] },
          { id: "atomic-2", filename: "b.jpg", usedIn: ["page:index"] },
        ],
      },
    );
  });

  it("reads, transforms, and writes atomically", async () => {
    const result = await atomicUpdateMediaFile(
      PROJECT_ID,
      (data) => {
        data.files.push({ id: "atomic-3", filename: "c.jpg", usedIn: [] });
      },
    );

    assert.equal(result.files.length, 3);
    assert.equal(result.files[2].id, "atomic-3");

    // Verify persisted
    const saved = await readMediaFile(PROJECT_ID);
    assert.equal(saved.files.length, 3);
  });

  it("can modify existing entries in-place", async () => {
    await atomicUpdateMediaFile(
      PROJECT_ID,
      (data) => {
        const file = data.files.find((f) => f.id === "atomic-1");
        file.usedIn = ["page:about", "page:contact"];
      },
    );

    const saved = await readMediaFile(PROJECT_ID);
    const file = saved.files.find((f) => f.id === "atomic-1");
    assert.deepEqual(file.usedIn, ["page:about", "page:contact"]);
  });

  it("works when no media exists yet", async () => {
    await writeMediaFile(PROJECT_ID, { files: [] });

    const result = await atomicUpdateMediaFile(
      PROJECT_ID,
      (data) => {
        data.files.push({ id: "new-file" });
      },
    );

    assert.equal(result.files.length, 1);
  });
});

// ============================================================================
// getProjectMedia (controller)
// ============================================================================

describe("getProjectMedia", () => {
  before(async () => {
    await writeMediaFile(
      PROJECT_ID,
      {
        files: [
          {
            id: "get-1",
            filename: "hero.jpg",
            type: "image/jpeg",
            path: "/uploads/images/hero.jpg",
            usedIn: ["page:index"],
          },
          { id: "get-2", filename: "logo.png", type: "image/png", path: "/uploads/images/logo.png", usedIn: [] },
        ],
      },
    );
  });

  it("returns 200 with media data", async () => {
    const res = await callController(getProjectMedia, {
      params: { projectId: PROJECT_ID },
    });
    assert.equal(res._status, 200);
    assert.ok(Array.isArray(res._json.files));
    assert.equal(res._json.files.length, 2);
  });

  it("returns all file metadata", async () => {
    const res = await callController(getProjectMedia, {
      params: { projectId: PROJECT_ID },
    });
    const hero = res._json.files.find((f) => f.id === "get-1");
    assert.equal(hero.filename, "hero.jpg");
    assert.equal(hero.type, "image/jpeg");
    assert.deepEqual(hero.usedIn, ["page:index"]);
  });

  it("returns 404 for nonexistent project", async () => {
    const res = await callController(getProjectMedia, {
      params: { projectId: "nonexistent-uuid-999" },
    });
    assert.equal(res._status, 404);
  });
});

// ============================================================================
// uploadProjectMedia — real image processing with sharp
// ============================================================================

// Uploads arrive as temp files outside the project (the route's parser writes
// them under the OS temp dir); stage each test's source the same way, so the
// stored copy is never the file it is read from.
const STAGING_DIR = path.join(TEST_ROOT, "staging");
async function stage(name, content) {
  await fs.ensureDir(STAGING_DIR);
  const dir = await fs.mkdtemp(path.join(STAGING_DIR, "src-"));
  const filePath = path.join(dir, name);
  await fs.writeFile(filePath, content);
  return filePath;
}

describe("uploadProjectMedia", () => {
  beforeEach(async () => {
    // Reset media data
    await writeMediaFile(PROJECT_ID, { files: [] });
    // Clean upload directories
    await fs.emptyDir(getProjectImagesDir(PROJECT_FOLDER));
  });

  it("uploads a JPEG image and processes with sharp", async () => {
    // Create a real JPEG on disk (600x400)
    const jpegBuffer = await createTestJpeg(600, 400);
    const imgDir = getProjectImagesDir(PROJECT_FOLDER);
    const filePath = path.join(imgDir, "test-photo.jpg");
    const srcPath = await stage(path.basename(filePath), jpegBuffer);

    const res = await callController(uploadProjectMedia, {
      params: { projectId: PROJECT_ID },
      files: [
        {
          originalname: "Test Photo.jpg",
          filename: "test-photo.jpg",
          mimetype: "image/jpeg",
          size: jpegBuffer.length,
          path: srcPath,
        },
      ],
    });

    assert.equal(res._status, 201);
    assert.equal(res._json.processedFiles.length, 1);
    assert.equal(res._json.rejectedFiles.length, 0);

    const processed = res._json.processedFiles[0];
    assert.equal(processed.type, "image/jpeg");
    assert.equal(processed.width, 600);
    assert.equal(processed.height, 400);
    assert.equal(processed.path, "/uploads/images/test-photo.jpg");
    assert.ok(processed.id, "Should have a generated UUID");
    assert.ok(processed.uploaded, "Should have uploaded timestamp");
  });

  it("does not hand out a name that would overwrite a legacy upper-case extension", async () => {
    // Stored names are lower case now, but older uploads kept the name's own case —
    // and on Windows/macOS `photo.JPG` and `photo.jpg` are the same file.
    const imgDir = getProjectImagesDir(PROJECT_FOLDER);
    const legacyPath = path.join(imgDir, "photo.JPG");
    const legacyBuffer = await createTestJpeg(120, 90);
    await fs.writeFile(legacyPath, legacyBuffer);

    const uploadBuffer = await createTestJpeg(300, 200);
    const res = await callController(uploadProjectMedia, {
      params: { projectId: PROJECT_ID },
      files: [
        {
          originalname: "PHOTO.JPG",
          mimetype: "image/jpeg",
          size: uploadBuffer.length,
          path: await stage("PHOTO.JPG", uploadBuffer),
        },
      ],
    });

    assert.equal(res._status, 201);
    assert.equal(res._json.processedFiles[0].path, "/uploads/images/photo-1.jpg");
    assert.deepEqual(await fs.readFile(legacyPath), legacyBuffer, "the existing file must be untouched");
  });

  it("generates resized versions for images larger than size thresholds", async () => {
    // Create a large image (2000x1500) that should generate multiple sizes
    const largeBuffer = await createTestJpeg(2000, 1500);
    const imgDir = getProjectImagesDir(PROJECT_FOLDER);
    const filePath = path.join(imgDir, "large-image.jpg");
    const srcPath = await stage(path.basename(filePath), largeBuffer);

    const res = await callController(uploadProjectMedia, {
      params: { projectId: PROJECT_ID },
      files: [
        {
          originalname: "large-image.jpg",
          filename: "large-image.jpg",
          mimetype: "image/jpeg",
          size: largeBuffer.length,
          path: srcPath,
        },
      ],
    });

    assert.equal(res._status, 201);
    const processed = res._json.processedFiles[0];

    // Should have generated sizes for thumb (150), small (480), medium (1024), large (1920)
    // since original is 2000px wide
    assert.ok(processed.sizes, "Should have sizes object");
    assert.ok(processed.sizes.thumb, "Should have thumb size");
    assert.ok(processed.sizes.small, "Should have small size");
    assert.ok(processed.sizes.medium, "Should have medium size");
    assert.ok(processed.sizes.large, "Should have large size");

    // Verify thumb dimensions
    assert.equal(processed.sizes.thumb.width, 150);
    assert.ok(processed.sizes.thumb.height > 0);

    // Verify the sized files actually exist on disk
    const thumbFile = path.join(imgDir, "large-image-thumb.jpg");
    assert.ok(await fs.pathExists(thumbFile), "Thumb file should exist on disk");
  });

  it("skips size generation when image is smaller than threshold", async () => {
    // Create a tiny image (100x80) — smaller than all size thresholds
    const tinyBuffer = await createTestJpeg(100, 80);
    const imgDir = getProjectImagesDir(PROJECT_FOLDER);
    const filePath = path.join(imgDir, "tiny.jpg");
    const srcPath = await stage(path.basename(filePath), tinyBuffer);

    const res = await callController(uploadProjectMedia, {
      params: { projectId: PROJECT_ID },
      files: [
        {
          originalname: "tiny.jpg",
          filename: "tiny.jpg",
          mimetype: "image/jpeg",
          size: tinyBuffer.length,
          path: srcPath,
        },
      ],
    });

    assert.equal(res._status, 201);
    const processed = res._json.processedFiles[0];
    // Sizes should be empty — image is smaller than all thresholds
    assert.deepEqual(processed.sizes, {});
  });

  it("uploads a PNG image and reads dimensions", async () => {
    const pngBuffer = await createTestPng(300, 250);
    const imgDir = getProjectImagesDir(PROJECT_FOLDER);
    const filePath = path.join(imgDir, "icon.png");
    const srcPath = await stage(path.basename(filePath), pngBuffer);

    const res = await callController(uploadProjectMedia, {
      params: { projectId: PROJECT_ID },
      files: [
        {
          originalname: "icon.png",
          filename: "icon.png",
          mimetype: "image/png",
          size: pngBuffer.length,
          path: srcPath,
        },
      ],
    });

    assert.equal(res._status, 201);
    const processed = res._json.processedFiles[0];
    assert.equal(processed.width, 300);
    assert.equal(processed.height, 250);
    assert.equal(processed.type, "image/png");
  });

  it("uploads a WebP image and preserves a valid original file", async () => {
    const webpBuffer = await createTestWebp(300, 250);
    const imgDir = getProjectImagesDir(PROJECT_FOLDER);
    const filePath = path.join(imgDir, "test.webp");
    const srcPath = await stage(path.basename(filePath), webpBuffer);

    const res = await callController(uploadProjectMedia, {
      params: { projectId: PROJECT_ID },
      files: [
        {
          originalname: "test.webp",
          filename: "test.webp",
          mimetype: "image/webp",
          size: webpBuffer.length,
          path: srcPath,
        },
      ],
    });

    assert.equal(res._status, 201);
    const processed = res._json.processedFiles[0];
    assert.equal(processed.width, 300);
    assert.equal(processed.height, 250);
    assert.equal(processed.type, "image/webp");

    const storedWebpBuffer = await fs.readFile(filePath);
    const meta = await sharp(storedWebpBuffer).metadata();
    assert.equal(meta.format, "webp");
    assert.equal(meta.width, 300);
    assert.equal(meta.height, 250);
  });

  it("uploads and deletes a GIF cleanly with Windows-safe processing", async () => {
    const gifBuffer = createTestGif();
    const imgDir = getProjectImagesDir(PROJECT_FOLDER);
    const filePath = path.join(imgDir, "test.gif");
    const srcPath = await stage(path.basename(filePath), gifBuffer);

    const uploadRes = await withMockedPlatform("win32", async () => callController(uploadProjectMedia, {
      params: { projectId: PROJECT_ID },
      files: [
        {
          originalname: "test.gif",
          filename: "test.gif",
          mimetype: "image/gif",
          size: gifBuffer.length,
          path: srcPath,
        },
      ],
    }));

    assert.equal(uploadRes._status, 201);
    const processed = uploadRes._json.processedFiles[0];
    assert.equal(processed.type, "image/gif");
    assert.ok(processed.id);

    const deleteRes = await callController(deleteProjectMedia, {
      params: { projectId: PROJECT_ID, fileId: processed.id },
    });

    assert.equal(deleteRes._status, 200);
    assert.ok(!(await fs.pathExists(filePath)));
  });

  it("rejects files exceeding size limit", async () => {
    const imgDir = getProjectImagesDir(PROJECT_FOLDER);
    const filePath = path.join(imgDir, "huge.jpg");
    // Create a small file but claim it's 100MB in the mock
    const srcPath = await stage(path.basename(filePath), "tiny-content");

    const res = await callController(uploadProjectMedia, {
      params: { projectId: PROJECT_ID },
      files: [
        {
          originalname: "huge.jpg",
          filename: "huge.jpg",
          mimetype: "image/jpeg",
          size: 100 * 1024 * 1024, // 100MB — over the 10 MB default (no limits adapter here)
          path: srcPath,
        },
      ],
    });

    // All files rejected -> 400
    assert.equal(res._status, 400);
    assert.equal(res._json.processedFiles.length, 0);
    assert.equal(res._json.rejectedFiles.length, 1);
    // The reason is type-agnostic ("File size…"), not image-specific — the
    // pipeline also carries audio/PDF, which can be the oversized file.
    const reason = res._json.rejectedFiles[0].reason;
    assert.ok(reason.includes("exceeds"));
    assert.ok(reason.startsWith("File size ("), `expected "File size (…" prefix, got: ${reason}`);
    assert.ok(!reason.includes("Image size"), "size-limit copy must not be image-specific");
  });

  it("handles mixed success and rejection", async () => {
    // Good file
    const goodBuffer = await createTestJpeg(200, 150);
    const goodSrc = await stage("good.jpg", goodBuffer);

    // Oversized file
    const badSrc = await stage("bad.jpg", "tiny");

    const res = await callController(uploadProjectMedia, {
      params: { projectId: PROJECT_ID },
      files: [
        {
          originalname: "good.jpg",
          filename: "good.jpg",
          mimetype: "image/jpeg",
          size: goodBuffer.length,
          path: goodSrc,
        },
        {
          originalname: "bad.jpg",
          filename: "bad.jpg",
          mimetype: "image/jpeg",
          size: 50 * 1024 * 1024, // Over limit
          path: badSrc,
        },
      ],
    });

    // At least one succeeded -> 201
    assert.equal(res._status, 201);
    assert.equal(res._json.processedFiles.length, 1);
    assert.equal(res._json.rejectedFiles.length, 1);
    assert.ok(res._json.message.includes("Processed: 1"));
    assert.ok(res._json.message.includes("Rejected: 1"));
  });

  it("returns 400 when no files are provided", async () => {
    const res = await callController(uploadProjectMedia, {
      params: { projectId: PROJECT_ID },
      files: [],
    });
    assert.equal(res._status, 400);
    assert.ok(res._json.error.toLowerCase().includes("no valid files"));
  });

  it("compresses original in-place when image is smaller than largest enabled size", async () => {
    // Create a 600x400 JPEG — smaller than the largest default size (1920px large)
    // Use quality 100 to ensure the uncompressed buffer is as large as possible
    const uncompressedBuffer = await sharp({
      create: { width: 600, height: 400, channels: 3, background: { r: 100, g: 150, b: 200 } },
    })
      .jpeg({ quality: 100 })
      .toBuffer();

    const imgDir = getProjectImagesDir(PROJECT_FOLDER);
    const filePath = path.join(imgDir, "compress-test.jpg");
    const srcPath = await stage(path.basename(filePath), uncompressedBuffer);
    const originalSize = uncompressedBuffer.length;

    const res = await callController(uploadProjectMedia, {
      params: { projectId: PROJECT_ID },
      files: [
        {
          originalname: "compress-test.jpg",
          filename: "compress-test.jpg",
          mimetype: "image/jpeg",
          size: originalSize,
          path: srcPath,
        },
      ],
    });

    assert.equal(res._status, 201);
    const processed = res._json.processedFiles[0];

    // Dimensions should be unchanged
    assert.equal(processed.width, 600);
    assert.equal(processed.height, 400);

    // File on disk should be smaller than the uncompressed original
    const compressedStats = await fs.stat(filePath);
    assert.ok(compressedStats.size < originalSize, "Compressed file should be smaller than uncompressed original");

    // Reported size should match actual file size
    assert.equal(processed.size, compressedStats.size);

    // File should still be a valid JPEG
    const meta = await sharp(filePath).metadata();
    assert.equal(meta.format, "jpeg");
    assert.equal(meta.width, 600);
  });

  it("does not compress original when image is larger than largest enabled size", async () => {
    // Create a 2000x1500 JPEG — larger than the default large size (1920px)
    const largeBuffer = await createTestJpeg(2000, 1500);
    const imgDir = getProjectImagesDir(PROJECT_FOLDER);
    const filePath = path.join(imgDir, "no-compress.jpg");
    const srcPath = await stage(path.basename(filePath), largeBuffer);
    const originalSize = largeBuffer.length;

    const res = await callController(uploadProjectMedia, {
      params: { projectId: PROJECT_ID },
      files: [
        {
          originalname: "no-compress.jpg",
          filename: "no-compress.jpg",
          mimetype: "image/jpeg",
          size: originalSize,
          path: srcPath,
        },
      ],
    });

    assert.equal(res._status, 201);

    // Original file size should be unchanged (not compressed)
    const stats = await fs.stat(filePath);
    assert.equal(stats.size, originalSize, "Original should not be compressed when larger than largest enabled size");
  });

  it("persists uploaded files in media.json", async () => {
    const jpegBuffer = await createTestJpeg(200, 150);
    const imgDir = getProjectImagesDir(PROJECT_FOLDER);
    const filePath = path.join(imgDir, "persisted.jpg");
    const srcPath = await stage(path.basename(filePath), jpegBuffer);

    await callController(uploadProjectMedia, {
      params: { projectId: PROJECT_ID },
      files: [
        {
          originalname: "persisted.jpg",
          filename: "persisted.jpg",
          mimetype: "image/jpeg",
          size: jpegBuffer.length,
          path: srcPath,
        },
      ],
    });

    // Read back and verify
    const mediaData = await readMediaFile(PROJECT_ID);
    const file = mediaData.files.find((f) => f.filename === "persisted.jpg");
    assert.ok(file, "Uploaded file should be in media.json");
    assert.equal(file.type, "image/jpeg");
  });

  it("sanitizes SVG files with DOMPurify", async () => {
    const imgDir = getProjectImagesDir(PROJECT_FOLDER);
    const filePath = path.join(imgDir, "icon.svg");
    // SVG with an onload XSS attack vector
    const maliciousSvg = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><circle r="10"/></svg>';
    const srcPath = await stage(path.basename(filePath), maliciousSvg);

    const res = await callController(uploadProjectMedia, {
      params: { projectId: PROJECT_ID },
      files: [
        {
          originalname: "icon.svg",
          filename: "icon.svg",
          mimetype: "image/svg+xml",
          size: maliciousSvg.length,
          path: srcPath,
        },
      ],
    });

    assert.equal(res._status, 201);

    // Verify the SVG was sanitized on disk
    const sanitized = await fs.readFile(filePath, "utf8");
    assert.ok(!sanitized.includes("onload"), "onload handler should be stripped");
    assert.ok(sanitized.includes("<circle"), "Valid SVG content should remain");
  });

  // An upload sent with the browser's name, as the route sends it (no `filename`).
  async function jpegUpload(originalname, width, height) {
    const buffer = await createTestJpeg(width, height);
    return { originalname, mimetype: "image/jpeg", size: buffer.length, path: await stage(originalname, buffer) };
  }
  const upload = (file) => callController(uploadProjectMedia, { params: { projectId: PROJECT_ID }, files: [file] });
  const storedWidth = async (name) =>
    (await sharp(path.join(getProjectImagesDir(PROJECT_FOLDER), name)).metadata()).width;

  // Hold the nth call of an asset storage method until release(). `reached`
  // resolves when the call arrives. With `stale`, the call runs before it is
  // held, so it returns what was true then.
  function holdCall(method, { nth = 1, stale = false } = {}) {
    const real = testAssetStorage[method].bind(testAssetStorage);
    const reached = Promise.withResolvers();
    const gate = Promise.withResolvers();
    let calls = 0;
    mock.method(testAssetStorage, method, async (...args) => {
      if (++calls !== nth) return real(...args);
      const early = stale ? await real(...args) : undefined;
      reached.resolve();
      await gate.promise;
      return stale ? early : real(...args);
    });
    return { reached: reached.promise, release: gate.resolve };
  }

  it("refuses the upload when the folder can't be listed, and leaves the file with that name alone", async () => {
    const existingPath = path.join(getProjectImagesDir(PROJECT_FOLDER), "photo.jpg");
    const existing = await createTestJpeg(120, 90);
    await fs.writeFile(existingPath, existing);

    mock.method(testAssetStorage, "list", async () => {
      throw new Error("EACCES: permission denied, scandir '/srv/data/uploads/images'");
    });
    let res;
    try {
      res = await upload(await jpegUpload("photo.jpg", 300, 200));
    } finally {
      mock.restoreAll();
    }

    assert.equal(res._status, 500);
    assert.equal(
      res._json.error,
      "Couldn't check the media folder, so nothing was uploaded.",
      "the person uploading isn't shown the system error or its path",
    );
    assert.deepEqual(await fs.readFile(existingPath), existing, "the existing file must be untouched");
    assert.equal((await readMediaFile(PROJECT_ID)).files.length, 0, "nothing was recorded");

    // The failed request holds no name and no lock: the next upload goes through.
    const next = await upload(await jpegUpload("photo.jpg", 300, 200));
    assert.equal(next._status, 201);
    assert.equal(next._json.processedFiles[0].path, "/uploads/images/photo-1.jpg");
  });

  it("holds no name when a batch's second folder can't be listed", async () => {
    const realList = testAssetStorage.list.bind(testAssetStorage);
    mock.method(testAssetStorage, "list", async (scope, prefix) => {
      if (prefix === "files/") throw new Error("listing unavailable");
      return realList(scope, prefix);
    });
    const pdf = Buffer.from("%PDF-1.4 test");
    let res;
    try {
      res = await callController(uploadProjectMedia, {
        params: { projectId: PROJECT_ID },
        files: [
          await jpegUpload("mixed.jpg", 100, 80),
          { originalname: "mixed.pdf", mimetype: "application/pdf", size: pdf.length, path: await stage("mixed.pdf", pdf) },
        ],
      });
    } finally {
      mock.restoreAll();
    }
    assert.equal(res._status, 500);

    // The image was given its name before the files listing failed.
    const next = await upload(await jpegUpload("mixed.jpg", 100, 80));
    assert.equal(next._json.processedFiles[0].path, "/uploads/images/mixed.jpg");
  });

  it("gives two overlapping uploads of one name different names", async () => {
    // Hold the first upload at its write, so the second lists the folder while
    // the first's file is not in it yet.
    const firstWrite = holdCall("upload");
    let first, second;
    try {
      const firstPending = upload(await jpegUpload("photo.jpg", 100, 80));
      await firstWrite.reached;
      second = await upload(await jpegUpload("photo.jpg", 160, 120));
      firstWrite.release();
      first = await firstPending;
    } finally {
      firstWrite.release();
      mock.restoreAll();
    }

    assert.equal(first._status, 201, JSON.stringify(first._json));
    assert.equal(second._status, 201, JSON.stringify(second._json));
    assert.equal(first._json.processedFiles[0].path, "/uploads/images/photo.jpg");
    assert.equal(second._json.processedFiles[0].path, "/uploads/images/photo-1.jpg");
    assert.equal(await storedWidth("photo.jpg"), 100, "the first upload's file is its own");
    assert.equal(await storedWidth("photo-1.jpg"), 160, "the second upload's file is its own");
    const records = (await readMediaFile(PROJECT_ID)).files.map((file) => file.path).sort();
    assert.deepEqual(records, ["/uploads/images/photo-1.jpg", "/uploads/images/photo.jpg"]);
  });

  it("keeps a name taken while another upload is choosing from an older listing", async () => {
    // The second upload lists the folder before the first one's file is in it,
    // and chooses its name only after that file is stored.
    const firstWrite = holdCall("upload");
    const secondListing = holdCall("list", { nth: 2, stale: true });
    let first, second;
    try {
      const firstPending = upload(await jpegUpload("photo.jpg", 100, 80));
      await firstWrite.reached;
      const secondPending = upload(await jpegUpload("photo.jpg", 160, 120));
      await secondListing.reached;
      firstWrite.release();
      // Give the first upload every chance to finish and free its name.
      for (let i = 0; i < 200 && (await readMediaFile(PROJECT_ID)).files.length === 0; i++) await delay(10);
      await Promise.race([firstPending, delay(100)]);
      secondListing.release();
      [first, second] = await Promise.all([firstPending, secondPending]);
    } finally {
      firstWrite.release();
      secondListing.release();
      mock.restoreAll();
    }

    assert.equal(first._json.processedFiles[0].path, "/uploads/images/photo.jpg");
    assert.equal(second._json.processedFiles[0].path, "/uploads/images/photo-1.jpg");
    assert.equal(await storedWidth("photo.jpg"), 100, "the first upload's file is its own");
    assert.equal(await storedWidth("photo-1.jpg"), 160, "the second upload's file is its own");
  });

  it("refuses an upload whose listing never finishes, and lets the project's other uploads go on", async () => {
    const firstWrite = holdCall("upload");
    const secondListing = holdCall("list", { nth: 2 });
    mock.timers.enable({ apis: ["setTimeout"] });
    let first, second, third;
    try {
      // One upload is being stored when the second's listing gets stuck; a third comes after it.
      const firstPending = upload(await jpegUpload("first.jpg", 100, 80));
      await firstWrite.reached;
      const secondPending = upload(await jpegUpload("second.jpg", 100, 80));
      await secondListing.reached;
      const thirdPending = upload(await jpegUpload("third.jpg", 100, 80));
      firstWrite.release();

      let refused = false;
      secondPending.then(() => (refused = true));
      mock.timers.tick(59_999);
      await new Promise(setImmediate);
      assert.equal(refused, false, "a slow listing gets 60 seconds");

      mock.timers.tick(1);
      [first, second, third] = await Promise.all([firstPending, secondPending, thirdPending]);
    } finally {
      firstWrite.release();
      secondListing.release();
      mock.timers.reset();
      mock.restoreAll();
    }

    assert.equal(second._status, 500);
    assert.equal(second._json.error, "Couldn't check the media folder, so nothing was uploaded.");
    assert.equal(first._status, 201);
    assert.equal(third._status, 201);
    const records = (await readMediaFile(PROJECT_ID)).files.map((file) => file.path).sort();
    assert.deepEqual(records, ["/uploads/images/first.jpg", "/uploads/images/third.jpg"]);
  });

  it("keeps the names of an image's size copies taken while it is being stored", async () => {
    // Wide enough for a thumb copy, photo-thumb.jpg, written after the original.
    const firstWrite = holdCall("upload");
    let first, second;
    try {
      const firstPending = upload(await jpegUpload("photo.jpg", 300, 200));
      await firstWrite.reached;
      second = await upload(await jpegUpload("photo-thumb.jpg", 120, 90));
      firstWrite.release();
      first = await firstPending;
    } finally {
      firstWrite.release();
      mock.restoreAll();
    }

    assert.equal(first._json.processedFiles[0].sizes.thumb.path, "/uploads/images/photo-thumb.jpg");
    assert.equal(second._json.processedFiles[0].path, "/uploads/images/photo-thumb-1.jpg");
    assert.equal(await storedWidth("photo-thumb.jpg"), 150, "the first image's copy is its own");
    assert.equal(await storedWidth("photo-thumb-1.jpg"), 120, "the second upload's file is its own");
  });

  it("frees a name when its upload is done, so it can be used again after a delete", async () => {
    const first = await upload(await jpegUpload("photo.jpg", 100, 80));
    assert.equal(first._json.processedFiles[0].path, "/uploads/images/photo.jpg");

    const deleted = await callController(deleteProjectMedia, {
      params: { projectId: PROJECT_ID, fileId: first._json.processedFiles[0].id },
    });
    assert.equal(deleted._status, 200, JSON.stringify(deleted._json));

    const again = await upload(await jpegUpload("photo.jpg", 160, 120));
    assert.equal(again._json.processedFiles[0].path, "/uploads/images/photo.jpg");
  });

  it("frees the names of an upload that was refused or failed", async () => {
    mock.method(testAssetStorage, "upload", async () => {
      throw new Error("disk full");
    });
    let failed;
    try {
      failed = await upload(await jpegUpload("photo.jpg", 100, 80));
    } finally {
      mock.restoreAll();
    }
    assert.equal(failed._status, 400);
    assert.match(failed._json.rejectedFiles[0].reason, /disk full/);

    const next = await upload(await jpegUpload("photo.jpg", 100, 80));
    assert.equal(next._json.processedFiles[0].path, "/uploads/images/photo.jpg");
  });
});

// ============================================================================
// updateMediaMetadata
// ============================================================================

describe("the image sizes an upload makes", () => {
  const INSTALLED_THEME_JSON = path.join(getThemeDir("__media_test_theme__"), "theme.json");
  const PROJECT_THEME_JSON = path.join(getProjectDir(PROJECT_FOLDER), "theme.json");

  afterEach(async () => {
    await fs.remove(path.dirname(INSTALLED_THEME_JSON));
    await fs.remove(PROJECT_THEME_JSON);
  });

  /** Uploads a 1200px JPEG under the given project theme; name -> width of the copies made. */
  async function uploadedSizes(projectTheme) {
    if (projectTheme !== undefined) {
      await fs.outputFile(
        PROJECT_THEME_JSON,
        typeof projectTheme === "string" ? projectTheme : JSON.stringify({ settings: { imageSizes: projectTheme } }),
      );
    }
    await writeMediaFile(PROJECT_ID, { files: [] });
    await fs.emptyDir(getProjectImagesDir(PROJECT_FOLDER));
    const buffer = await createTestJpeg(1200, 800);
    const res = await callController(uploadProjectMedia, {
      params: { projectId: PROJECT_ID },
      files: [
        {
          originalname: "sized.jpg",
          filename: "sized.jpg",
          mimetype: "image/jpeg",
          size: buffer.length,
          path: await stage("sized.jpg", buffer),
        },
      ],
    });
    assert.equal(res._status, 201, JSON.stringify(res._json));
    assert.deepEqual(res._json.rejectedFiles, []);
    const { sizes } = res._json.processedFiles[0];
    return Object.fromEntries(Object.entries(sizes).map(([name, size]) => [name, size.width]));
  }

  const APP_SIZES = { thumb: 150, small: 480, medium: 1024 };

  it("come from the project's own theme, not the installed one", async () => {
    await fs.outputJson(INSTALLED_THEME_JSON, { settings: { imageSizes: { card: { width: 1000 } } } });
    assert.deepEqual(await uploadedSizes({ card: { width: 500 } }), { thumb: 150, card: 500 });
  });

  it("come from the project's own theme when that theme isn't installed", async () => {
    assert.deepEqual(await uploadedSizes({ card: { width: 500 } }), { thumb: 150, card: 500 });
  });

  it("are the app's when the project's theme has none, whatever the installed one has", async () => {
    await fs.outputJson(INSTALLED_THEME_JSON, { settings: { imageSizes: { card: { width: 1000 } } } });
    assert.deepEqual(await uploadedSizes('{ "settings": {} }'), APP_SIZES);
  });

  it("leave out only the sizes the app can't use", async () => {
    const sizes = {
      nothing: null,
      "../../escape": { width: 300 },
      wide: { width: 20000 },
      off: { enabled: false },
      card: { width: 500, quality: 400 },
    };
    assert.deepEqual(await uploadedSizes(sizes), { thumb: 150, card: 500 });
  });

  it("are the app's when none of the theme's can be used, or its file can't be read", async () => {
    assert.deepEqual(await uploadedSizes({ wide: { width: 20000 } }), APP_SIZES);
    assert.deepEqual(await uploadedSizes("{ not json"), APP_SIZES);
  });

  it("always include a thumbnail", async () => {
    assert.deepEqual(await uploadedSizes({ thumb: { width: 200, enabled: false } }), { thumb: 200 });
  });
});

describe("updateMediaMetadata", () => {
  before(async () => {
    await writeMediaFile(
      PROJECT_ID,
      {
        files: [
          { id: "meta-img", filename: "photo.jpg", type: "image/jpeg", metadata: { alt: "", title: "", caption: "" } },
          { id: "meta-pdf", filename: "doc.pdf", type: "application/pdf", metadata: { alt: "", title: "", caption: "" } },
        ],
      },
    );
  });

  it("updates image metadata (alt + title)", async () => {
    const res = await callController(updateMediaMetadata, {
      params: { projectId: PROJECT_ID, fileId: "meta-img" },
      body: { alt: "A beautiful sunset", title: "Sunset Photo" },
    });
    assert.equal(res._status, 200);
    assert.equal(res._json.file.metadata.alt, "A beautiful sunset");
    assert.equal(res._json.file.metadata.title, "Sunset Photo");
  });

  it("requires alt text for images", async () => {
    const res = await callController(updateMediaMetadata, {
      params: { projectId: PROJECT_ID, fileId: "meta-img" },
      body: { title: "No alt provided" }, // missing alt
    });
    assert.equal(res._status, 400);
    assert.ok(res._json.error.toLowerCase().includes("alt"));
  });

  it("returns 404 for nonexistent file", async () => {
    const res = await callController(updateMediaMetadata, {
      params: { projectId: PROJECT_ID, fileId: "nonexistent-file-id" },
      body: { alt: "test" },
    });
    assert.equal(res._status, 404);
  });

  it("persists metadata changes", async () => {
    await callController(updateMediaMetadata, {
      params: { projectId: PROJECT_ID, fileId: "meta-img" },
      body: { alt: "Persisted alt text", title: "Persisted title" },
    });

    const mediaData = await readMediaFile(PROJECT_ID);
    const file = mediaData.files.find((f) => f.id === "meta-img");
    assert.equal(file.metadata.alt, "Persisted alt text");
  });

  it("updates and persists an image caption", async () => {
    const res = await callController(updateMediaMetadata, {
      params: { projectId: PROJECT_ID, fileId: "meta-img" },
      body: { alt: "Alt", title: "Title", caption: "A lovely caption" },
    });
    assert.equal(res._status, 200);
    assert.equal(res._json.file.metadata.caption, "A lovely caption");

    const mediaData = await readMediaFile(PROJECT_ID);
    const file = mediaData.files.find((f) => f.id === "meta-img");
    assert.equal(file.metadata.caption, "A lovely caption");
  });

  it("ignores caption for non-image files (image-only concept)", async () => {
    const res = await callController(updateMediaMetadata, {
      params: { projectId: PROJECT_ID, fileId: "meta-pdf" },
      body: { alt: "Doc", title: "Doc", caption: "Should be dropped" },
    });
    assert.equal(res._status, 200);
    assert.equal(res._json.file.metadata.caption, "", "caption must not be stored for a non-image");

    const mediaData = await readMediaFile(PROJECT_ID);
    const file = mediaData.files.find((f) => f.id === "meta-pdf");
    assert.equal(file.metadata.caption, "");
  });

  it("strips HTML from caption", async () => {
    const res = await callController(updateMediaMetadata, {
      params: { projectId: PROJECT_ID, fileId: "meta-img" },
      body: { alt: "Alt", title: "Title", caption: "Nice <script>alert(1)</script> caption" },
    });
    assert.equal(res._status, 200);
    assert.ok(!res._json.file.metadata.caption.includes("<script>"), "caption should not contain script tags");
    assert.ok(res._json.file.metadata.caption.includes("Nice"), "caption should preserve text content");
  });

  it("strips HTML from alt text", async () => {
    const res = await callController(updateMediaMetadata, {
      params: { projectId: PROJECT_ID, fileId: "meta-img" },
      body: { alt: 'Photo <script>alert(1)</script> alt', title: "Clean" },
    });
    assert.equal(res._status, 200);
    assert.ok(!res._json.file.metadata.alt.includes("<script>"), "alt should not contain script tags");
    assert.ok(res._json.file.metadata.alt.includes("Photo"), "alt should preserve text content");
  });

  it("strips HTML from title", async () => {
    const res = await callController(updateMediaMetadata, {
      params: { projectId: PROJECT_ID, fileId: "meta-img" },
      body: { alt: "Clean alt", title: '<img onerror="alert(1)">My Title' },
    });
    assert.equal(res._status, 200);
    assert.ok(!res._json.file.metadata.title.includes("<img"), "title should not contain img tags");
    assert.ok(res._json.file.metadata.title.includes("My Title"), "title should preserve text content");
  });
});

// ============================================================================
// deleteProjectMedia
// ============================================================================

describe("deleteProjectMedia", () => {
  beforeEach(async () => {
    // Create physical files and seed media data
    const imgDir = getProjectImagesDir(PROJECT_FOLDER);
    await fs.writeFile(path.join(imgDir, "deletable.jpg"), "fake-img");
    await fs.writeFile(path.join(imgDir, "deletable-thumb.jpg"), "fake-thumb");
    await fs.writeFile(path.join(imgDir, "in-use.jpg"), "fake-img");

    await writeMediaFile(
      PROJECT_ID,
      {
        files: [
          {
            id: "del-1",
            filename: "deletable.jpg",
            type: "image/jpeg",
            path: "/uploads/images/deletable.jpg",
            usedIn: [],
            sizes: {
              thumb: { path: "/uploads/images/deletable-thumb.jpg", width: 150, height: 100 },
            },
          },
          {
            id: "del-2",
            filename: "in-use.jpg",
            type: "image/jpeg",
            path: "/uploads/images/in-use.jpg",
            usedIn: ["page:index", "page:about"],
          },
        ],
      },
    );
  });

  it("deletes unused file and its sizes from disk", async () => {
    const res = await callController(deleteProjectMedia, {
      params: { projectId: PROJECT_ID, fileId: "del-1" },
    });
    assert.equal(res._status, 200);
    assert.ok(res._json.message.includes("deleted"));

    // Verify physical files are gone
    const imgDir = getProjectImagesDir(PROJECT_FOLDER);
    assert.ok(!(await fs.pathExists(path.join(imgDir, "deletable.jpg"))));
    assert.ok(!(await fs.pathExists(path.join(imgDir, "deletable-thumb.jpg"))));
  });

  it("removes file entry from media.json", async () => {
    await callController(deleteProjectMedia, {
      params: { projectId: PROJECT_ID, fileId: "del-1" },
    });

    const mediaData = await readMediaFile(PROJECT_ID);
    assert.ok(!mediaData.files.find((f) => f.id === "del-1"));
    // The in-use file should still be there
    assert.ok(mediaData.files.find((f) => f.id === "del-2"));
  });

  it("refuses to delete file that is in use", async () => {
    const res = await callController(deleteProjectMedia, {
      params: { projectId: PROJECT_ID, fileId: "del-2" },
    });
    assert.equal(res._status, 400);
    assert.ok(res._json.error.toLowerCase().includes("in use"));
    assert.deepEqual([...res._json.usedIn].sort(), ["page:about", "page:index"]);
  });

  it("returns 404 for nonexistent file", async () => {
    const res = await callController(deleteProjectMedia, {
      params: { projectId: PROJECT_ID, fileId: "ghost-file" },
    });
    assert.equal(res._status, 404);
  });
});

// ============================================================================
// bulkDeleteProjectMedia
// ============================================================================

describe("bulkDeleteProjectMedia", () => {
  beforeEach(async () => {
    const imgDir = getProjectImagesDir(PROJECT_FOLDER);
    await fs.writeFile(path.join(imgDir, "bulk-a.jpg"), "a");
    await fs.writeFile(path.join(imgDir, "bulk-b.jpg"), "b");
    await fs.writeFile(path.join(imgDir, "bulk-c.jpg"), "c");

    await writeMediaFile(
      PROJECT_ID,
      {
        files: [
          {
            id: "bulk-1",
            filename: "bulk-a.jpg",
            type: "image/jpeg",
            path: "/uploads/images/bulk-a.jpg",
            usedIn: [],
          },
          {
            id: "bulk-2",
            filename: "bulk-b.jpg",
            type: "image/jpeg",
            path: "/uploads/images/bulk-b.jpg",
            usedIn: ["page:index"],
          },
          {
            id: "bulk-3",
            filename: "bulk-c.jpg",
            type: "image/jpeg",
            path: "/uploads/images/bulk-c.jpg",
            usedIn: [],
          },
        ],
      },
    );
  });

  it("deletes multiple unused files at once", async () => {
    const res = await callController(bulkDeleteProjectMedia, {
      params: { projectId: PROJECT_ID },
      body: { fileIds: ["bulk-1", "bulk-3"] },
    });
    assert.equal(res._status, 200);
    assert.equal(res._json.deletedCount, 2);

    const mediaData = await readMediaFile(PROJECT_ID);
    assert.equal(mediaData.files.length, 1);
    assert.equal(mediaData.files[0].id, "bulk-2");
  });

  it("skips in-use files and reports them", async () => {
    const res = await callController(bulkDeleteProjectMedia, {
      params: { projectId: PROJECT_ID },
      body: { fileIds: ["bulk-1", "bulk-2"] }, // bulk-2 is in use
    });
    assert.equal(res._status, 200);
    assert.equal(res._json.deletedCount, 1);
    assert.ok(res._json.filesInUse);
    assert.equal(res._json.filesInUse.length, 1);
    assert.equal(res._json.filesInUse[0].id, "bulk-2");
    assert.ok(res._json.warning);
  });

  it("returns info when all requested files are in use", async () => {
    const res = await callController(bulkDeleteProjectMedia, {
      params: { projectId: PROJECT_ID },
      body: { fileIds: ["bulk-2"] },
    });
    assert.equal(res._status, 200);
    assert.equal(res._json.deletedCount, 0);
    assert.ok(res._json.message.includes("in use"));
  });

  it("returns 404 when no matching files found", async () => {
    const res = await callController(bulkDeleteProjectMedia, {
      params: { projectId: PROJECT_ID },
      body: { fileIds: ["nonexistent-1", "nonexistent-2"] },
    });
    assert.equal(res._status, 404);
  });

  it("returns 400 when fileIds is not an array", async () => {
    const res = await callController(bulkDeleteProjectMedia, {
      params: { projectId: PROJECT_ID },
      body: { fileIds: "not-an-array" },
    });
    assert.equal(res._status, 400);
  });

  it("returns 400 when fileIds is empty", async () => {
    const res = await callController(bulkDeleteProjectMedia, {
      params: { projectId: PROJECT_ID },
      body: { fileIds: [] },
    });
    assert.equal(res._status, 400);
  });
});

// ============================================================================
// serveProjectMedia
// ============================================================================

describe("serveProjectMedia", () => {
  before(async () => {
    // Create real files to serve
    const imgDir = getProjectImagesDir(PROJECT_FOLDER);

    const jpegBuffer = await createTestJpeg(50, 50);
    await fs.writeFile(path.join(imgDir, "serve-test.jpg"), jpegBuffer);

    // Media data with file by ID
    await writeMediaFile(
      PROJECT_ID,
      {
        files: [
          {
            id: "serve-1",
            filename: "serve-test.jpg",
            type: "image/jpeg",
            path: "/uploads/images/serve-test.jpg",
          },
        ],
      },
    );
  });

  it("serves file by filename with correct Content-Type", async () => {
    const req = mockReq({
      params: { projectId: PROJECT_ID, filename: "serve-test.jpg" },
    });
    const res = mockRes();

    await serveProjectMedia(req, res);

    assert.equal(res._headers["Content-Type"], "image/jpeg");
  });

  it("returns 404 for nonexistent filename", async () => {
    const res = await callController(serveProjectMedia, {
      params: { projectId: PROJECT_ID, filename: "does-not-exist.jpg" },
    });
    assert.equal(res._status, 404);
  });

  it("serves file by ID", async () => {
    const req = mockReq({
      params: { projectId: PROJECT_ID, fileId: "serve-1" },
    });
    const res = mockRes();
    await serveProjectMedia(req, res);
    assert.equal(res._headers["Content-Type"], "image/jpeg");
  });

  it("returns 404 when file ID not found", async () => {
    const res = await callController(serveProjectMedia, {
      params: { projectId: PROJECT_ID, fileId: "ghost-id" },
    });
    assert.equal(res._status, 404);
  });

  it("returns 400 when neither fileId nor filename provided", async () => {
    const res = await callController(serveProjectMedia, {
      params: { projectId: PROJECT_ID },
    });
    assert.equal(res._status, 400);
  });
});

// ============================================================================
// getMediaFileUsage / refreshMediaUsage
// ============================================================================

describe("getMediaFileUsage", () => {
  before(async () => {
    // Set up media data with a tracked file
    await writeMediaFile(
      PROJECT_ID,
      {
        files: [
          {
            id: "usage-1",
            filename: "tracked.jpg",
            type: "image/jpeg",
            path: "/uploads/images/tracked.jpg",
            usedIn: ["page:index"],
          },
        ],
      },
    );
  });

  it("returns usage info for a media file", async () => {
    const res = await callController(getMediaFileUsage, {
      params: { projectId: PROJECT_ID, fileId: "usage-1" },
    });
    // Should succeed (200) — the exact response depends on mediaUsageService
    assert.equal(res._status, 200);
  });

  it("returns 404 for nonexistent file", async () => {
    const res = await callController(getMediaFileUsage, {
      params: { projectId: PROJECT_ID, fileId: "no-such-file" },
    });
    assert.equal(res._status, 404);
  });
});

describe("refreshMediaUsage", () => {
  before(async () => {
    // Create a page that references an image
    const pagesDir = getProjectPagesDir(PROJECT_FOLDER);
    await fs.ensureDir(pagesDir);
    await fs.writeFile(
      path.join(pagesDir, "index.json"),
      JSON.stringify(
        {
          name: "Home",
          slug: "index",
          widgets: {
            w1: {
              type: "test-widget",
              settings: { image: "/uploads/images/tracked.jpg" },
            },
          },
          widgetsOrder: ["w1"],
        },
        null,
        2,
      ),
    );

    // Create media data with stale usedIn
    await writeMediaFile(
      PROJECT_ID,
      {
        files: [
          {
            id: "refresh-1",
            filename: "tracked.jpg",
            type: "image/jpeg",
            path: "/uploads/images/tracked.jpg",
            usedIn: [], // <-- stale: should be ["page:index"] after refresh
          },
        ],
      },
    );
  });

  it("refreshes media usage tracking", async () => {
    const res = await callController(refreshMediaUsage, {
      params: { projectId: PROJECT_ID },
    });
    assert.equal(res._status, 200);

    // Assert usedIn was actually rebuilt (the tracked image is used on index), not
    // merely that the handler returned a non-500.
    const media = await readMediaFile(PROJECT_ID);
    const tracked = media.files.find((f) => f.id === "refresh-1");
    // The rebuild stamps a uuid on a page file that has none, and keys usage by it.
    const indexPage = await fs.readJSON(path.join(getProjectPagesDir(PROJECT_FOLDER), "index.json"));
    assert.ok(indexPage.uuid, "the rebuild stamps a uuid on the page file");
    assert.deepEqual(tracked.usedIn, [`page:${indexPage.uuid}`], "refreshed usage must record the index page");
  });
});

// ============================================================================
// Per-language media metadata (multilang step 17)
// ============================================================================

// The library is shared across languages — same binaries, same grid. Only
// alt/title/caption vary, and only where someone wrote them: NULL (no row, or a
// null column) inherits the default language, "" is a deliberate blank.
describe("updateMediaMetadata across languages", () => {
  const multilang = { id: PROJECT_ID, defaultLanguage: "en", languages: ["el"] };

  before(async () => {
    projectRepo.updateProject(PROJECT_ID, { languages: ["el"] });
    await writeMediaFile(PROJECT_ID, {
      files: [
        {
          id: "lang-img",
          filename: "lang.jpg",
          type: "image/jpeg",
          metadata: { alt: "A dog", title: "Our dog", caption: "Summer" },
        },
      ],
    });
  });

  after(() => {
    projectRepo.updateProject(PROJECT_ID, { languages: [] });
  });

  it("writes a translation without touching the default language", async () => {
    const res = await callController(updateMediaMetadata, {
      params: { projectId: PROJECT_ID, fileId: "lang-img" },
      query: { language: "el" },
      activeProject: multilang,
      body: { alt: "Enas skylos" },
    });

    assert.equal(res._status, 200);
    assert.equal(res._json.file.metadata.alt, "A dog");
    assert.equal(res._json.file.translations.el.alt, "Enas skylos");
    // Nothing was written for the other two, so they inherit.
    assert.equal(res._json.file.translations.el.title, null);
    assert.equal(res._json.file.translations.el.caption, null);
  });

  it("does not require alt in a translated language — leaving it out means inherit", async () => {
    const res = await callController(updateMediaMetadata, {
      params: { projectId: PROJECT_ID, fileId: "lang-img" },
      query: { language: "el" },
      activeProject: multilang,
      body: { title: "O skylos mas" },
    });

    assert.equal(res._status, 200);
    assert.equal(res._json.file.translations.el.alt, null);
    assert.equal(res._json.file.translations.el.title, "O skylos mas");
  });

  it("keeps a deliberately empty alt apart from an absent one", async () => {
    const res = await callController(updateMediaMetadata, {
      params: { projectId: PROJECT_ID, fileId: "lang-img" },
      query: { language: "el" },
      activeProject: multilang,
      body: { alt: "" },
    });

    assert.equal(res._status, 200);
    assert.equal(res._json.file.translations.el.alt, "");
  });

  it("drops the row once every field is inherited again", async () => {
    await callController(updateMediaMetadata, {
      params: { projectId: PROJECT_ID, fileId: "lang-img" },
      query: { language: "el" },
      activeProject: multilang,
      body: {},
    });

    const file = mediaRepo.getMediaFileById(PROJECT_ID, "lang-img");
    assert.deepEqual(file.translations, {});
    assert.equal(file.metadata.alt, "A dog");
  });

  it("still writes the default language into media_files itself", async () => {
    const res = await callController(updateMediaMetadata, {
      params: { projectId: PROJECT_ID, fileId: "lang-img" },
      query: { language: "en" },
      activeProject: multilang,
      body: { alt: "A dog on a beach", title: "Our dog", caption: "Summer" },
    });

    assert.equal(res._status, 200);
    assert.equal(res._json.file.metadata.alt, "A dog on a beach");
    assert.deepEqual(mediaRepo.getMediaFileById(PROJECT_ID, "lang-img").translations, {});
  });

  // Project duplication and ZIP import both go through writeMediaData, which
  // re-inserts every file under a new id. A translation lost there is lost for
  // good, and a deliberate blank would come back as "inherit".
  it("survives the full rewrite that duplication and import use", async () => {
    await writeMediaFile(PROJECT_ID, {
      files: [
        {
          id: "copied-img",
          filename: "copied.jpg",
          type: "image/jpeg",
          metadata: { alt: "A dog", title: "Our dog", caption: "Summer" },
          translations: {
            el: { alt: "Enas skylos", title: null, caption: null },
            de: { alt: "", title: null, caption: null },
          },
        },
      ],
    });

    const file = mediaRepo.getMediaFileById(PROJECT_ID, "copied-img");
    assert.equal(file.translations.el.alt, "Enas skylos");
    assert.equal(file.translations.el.title, null);
    // The deliberate blank stays a blank, not an inherit.
    assert.equal(file.translations.de.alt, "");
  });

  it("refuses a language the project has not enabled", async () => {
    const res = await callController(updateMediaMetadata, {
      params: { projectId: PROJECT_ID, fileId: "lang-img" },
      query: { language: "fr" },
      activeProject: multilang,
      body: { alt: "Un chien" },
    });

    assert.equal(res._status, 400);
  });
});

// The controller reads req.body AFTER the route's sanitizers have run, so the
// inherit/blank distinction has to survive them: a controller-only test cannot
// see a `null` that was turned into `""` on the way in.
describe("the metadata route's sanitizers", () => {
  async function sanitize(body) {
    const req = { body, params: { projectId: PROJECT_ID, fileId: "lang-img" }, query: {}, cookies: {}, headers: {} };
    for (const validator of metadataValidators) await validator.run(req);
    return req.body;
  }

  it("leaves an explicit null alone, so it still means inherit", async () => {
    const body = await sanitize({ alt: null, title: null, caption: null });
    assert.equal(body.alt, null);
    assert.equal(body.title, null);
    assert.equal(body.caption, null);
  });

  it("keeps an empty string an empty string, so a deliberate blank stays one", async () => {
    const body = await sanitize({ alt: "" });
    assert.equal(body.alt, "");
  });

  it("still trims and strips real text", async () => {
    const body = await sanitize({ alt: "  <b>A dog</b>  " });
    assert.equal(body.alt, "A dog");
  });
});
