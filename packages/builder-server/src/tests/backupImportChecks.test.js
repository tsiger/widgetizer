/**
 * What a restored backup or an uploaded theme may bring in.
 *
 * A backup or theme ZIP is a file anyone can hand the user. Import refuses one
 * that unpacks to more than 100 times its size (a ZIP bomb), drops the theme
 * update's working folders, and refuses media paths, item slugs, translation
 * languages and project details the app itself would never write. Theme
 * uploads get the same unpacking check.
 *
 * Run with: node --test packages/builder-server/src/tests/backupImportChecks.test.js
 */

import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs-extra";
import nodeFs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";

const TEST_ROOT = path.join(os.tmpdir(), `widgetizer-backup-checks-${Date.now()}`);
const TEST_DATA_DIR = path.join(TEST_ROOT, "data");
process.env.DATA_ROOT = TEST_DATA_DIR;
process.env.THEMES_ROOT = path.join(TEST_ROOT, "themes");
process.env.NODE_ENV = "test";

const { DATA_DIR, getThemeDir, getProjectDir } = await import("../config.js");
const { LocalAssetStorageAdapter, LocalStorageAdapter } = await import("@widgetizer/adapters-local");
const { createProject, exportProject, getAllProjects, importProject } = await import("../controllers/projectController.js");
const { invalidateThemeSourceCache, uploadTheme } = await import("../controllers/themeController.js");
const { extractZipSafely, openZip } = await import("../utils/zipSafety.js");
const { closeDb } = await import("../db/index.js");
const projectRepo = await import("../db/repositories/projectRepository.js");
const mediaRepo = await import("../db/repositories/mediaRepository.js");
const { PassThrough } = await import("node:stream");
const AdmZip = (await import("adm-zip")).default;
const { ZipArchive } = await import("archiver");

const THEME = "__backup_checks_theme__";

function mockReq({ params = {}, body = {}, file = null } = {}) {
  return {
    params,
    body,
    file,
    app: { locals: {} },
    adapters: {
      assetStorage: new LocalAssetStorageAdapter({ dataRoot: TEST_DATA_DIR }),
      storage: new LocalStorageAdapter({ dataRoot: TEST_DATA_DIR }),
    },
    [Symbol.for("express-validator#contexts")]: [],
  };
}

function mockRes() {
  const res = {
    _status: 200, _json: null, headersSent: false,
    status(c) { res._status = c; return res; },
    json(d) { res._json = d; res.headersSent = true; return res; },
    setHeader() { return res; },
  };
  return res;
}

async function backupOf(projectId) {
  const stream = new PassThrough();
  const chunks = [];
  stream.on("data", (c) => chunks.push(c));
  Object.assign(stream, {
    _status: 200, headersSent: false,
    status(c) { stream._status = c; return stream; },
    json(d) { stream._json = d; return stream; },
    setHeader() { return stream; },
  });
  const ended = new Promise((resolve) => stream.on("end", resolve));
  await exportProject(mockReq({ params: { projectId } }), stream);
  await ended;
  return Buffer.concat(chunks);
}

/** A ZIP built by archiver from [name, content] pairs, names kept exactly as given. */
function archiverZip(entries) {
  return new Promise((resolve, reject) => {
    const archive = new ZipArchive();
    const chunks = [];
    archive.on("data", (c) => chunks.push(c));
    archive.on("error", reject);
    archive.on("end", () => resolve(Buffer.concat(chunks)));
    for (const [name, data] of entries) archive.append(data, { name });
    archive.finalize();
  });
}

/** The backup's entries as name -> Buffer, with `changes` applied (null removes). */
function rebuilt(buffer, changes = {}) {
  const entries = {};
  for (const entry of new AdmZip(buffer).getEntries()) if (!entry.isDirectory) entries[entry.entryName] = entry.getData();
  for (const [name, value] of Object.entries(changes)) {
    if (value === null) delete entries[name];
    else entries[name] = Buffer.isBuffer(value) ? value : Buffer.from(typeof value === "string" ? value : JSON.stringify(value));
  }
  const out = new AdmZip();
  for (const [name, data] of Object.entries(entries)) out.addFile(name, data);
  return out.toBuffer();
}

async function toUpload(buffer, prefix = "upload") {
  const tmp = path.join(DATA_DIR, "temp", `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}.zip`);
  await fs.outputFile(tmp, buffer);
  return { path: tmp, size: buffer.length };
}

async function importBuffer(buffer) {
  const res = mockRes();
  await importProject(mockReq({ file: await toUpload(buffer) }), res);
  return res;
}

/** Import directories left in data/temp — a refusal must leave none behind. */
async function leftoverImportDirs() {
  const entries = await fs.readdir(path.join(DATA_DIR, "temp")).catch(() => []);
  return entries.filter((name) => name.startsWith("import-"));
}

let source;
let sourceBackup;
let manifest;

before(async () => {
  const themeDir = getThemeDir(THEME);
  await fs.ensureDir(path.join(themeDir, "templates"));
  await fs.writeJson(path.join(themeDir, "theme.json"), { name: "Backup Checks", version: "1.0.0", settings: { global: {} } });
  await fs.writeFile(path.join(themeDir, "layout.liquid"), "<html></html>");
  await fs.writeJson(path.join(themeDir, "templates", "index.json"), { name: "Home", slug: "index", widgets: {} });
  await fs.outputJson(path.join(themeDir, "collection-types", "news", "schema.json"), {
    type: "news", schemaVersion: 1, displayName: "News", displayNamePlural: "News",
    hasItemPages: true, slugPrefix: "news", defaultSort: "manual",
    settings: [{ type: "text", id: "title", label: "Title", usedAsTitle: true }],
  });

  const res = mockRes();
  await createProject(mockReq({ body: { name: "Checked Source", theme: THEME } }), res);
  assert.equal(res._status, 201, JSON.stringify(res._json));
  source = res._json;
  projectRepo.updateProject(source.id, { languages: ["el"] }, { seeded: true });
  const dir = getProjectDir(source.folderName);
  await fs.outputFile(path.join(dir, "uploads", "images", "photo.jpg"), "jpg");
  await fs.outputJson(path.join(dir, "collections", "news", "hello.json"), {
    id: "hello", uuid: "u-hello", slug: "hello", settings: { title: "Hello" },
  });
  mediaRepo.writeMediaData(source.id, {
    files: [{
      id: "m-photo", filename: "photo.jpg", path: "/uploads/images/photo.jpg", type: "image/jpeg",
      sizes: { medium: { path: "/uploads/images/photo-medium.jpg", width: 10, height: 10 } },
      translations: { el: { alt: "Fotografia", title: null, caption: null } },
    }],
  });
  sourceBackup = await backupOf(source.id);
  manifest = JSON.parse(new AdmZip(sourceBackup).getEntry("project-export.json").getData().toString("utf8"));
});

after(async () => {
  closeDb();
  await fs.remove(TEST_ROOT);
});

let projectsBefore;
beforeEach(() => {
  projectsBefore = projectRepo.getAllProjects().length;
});

/** Refused with a 400 naming `pattern`, with no project row and no files left behind. */
async function assertRefused(res, pattern) {
  assert.equal(res._status, 400, JSON.stringify(res._json));
  assert.match(res._json.error, pattern);
  assert.equal(projectRepo.getAllProjects().length, projectsBefore, "no project was created");
  assert.deepEqual(await leftoverImportDirs(), [], "the unpacked copy was removed");
}

describe("a backup whose paths fit while unpacking but not in the project's folder", () => {
  it("is refused with a reason, and leaves nothing behind", async (t) => {
    const copy = fs.copy;
    t.mock.method(fs, "copy", async (from, to, ...rest) => {
      if (path.basename(from) === "pages") throw Object.assign(new Error(`ENAMETOOLONG: name too long, lstat '${to}'`), { code: "ENAMETOOLONG" });
      return copy(from, to, ...rest);
    });
    const folders = await fs.readdir(path.join(DATA_DIR, "projects"));
    await assertRefused(await importBuffer(sourceBackup), /name or path too long for this computer/);
    assert.deepEqual(await fs.readdir(path.join(DATA_DIR, "projects")), folders);
  });
});

describe("a backup made by the app", () => {
  it("still imports, with its media library, translations and items", async () => {
    const res = await importBuffer(sourceBackup);
    assert.equal(res._status, 201, JSON.stringify(res._json));
    const dir = getProjectDir(res._json.folderName);
    assert.equal(await fs.pathExists(path.join(dir, "collections", "news", "hello.json")), true);
    const [file] = mediaRepo.getMediaFiles(res._json.id).files;
    assert.equal(file.path, "/uploads/images/photo.jpg");
    assert.equal(file.translations?.el?.alt, "Fotografia");
  });

  for (const name of ["project-export.json", "Project-Export.json"]) {
    it(`holds one manifest, its own, when the project folder has a ${name} left in it`, async () => {
      const stray = path.join(getProjectDir(source.folderName), name);
      await fs.writeJson(stray, { project: { name: "Someone else's", theme: "other" } });
      try {
        const res = await importBuffer(await backupOf(source.id));
        assert.equal(res._status, 201, JSON.stringify(res._json));
        assert.equal(res._json.theme, THEME);
      } finally {
        await fs.remove(stray);
      }
    });
  }

  it("imports with its theme not installed, and lists under the theme name it carries", async () => {
    const themeDir = getThemeDir(THEME);
    const away = path.join(TEST_ROOT, "theme-moved-away");
    await fs.move(themeDir, away);
    invalidateThemeSourceCache(THEME);
    try {
      const res = await importBuffer(sourceBackup);
      assert.equal(res._status, 201, JSON.stringify(res._json));
      assert.equal(await fs.pathExists(path.join(getProjectDir(res._json.folderName), "layout.liquid")), true);

      const list = mockRes();
      await getAllProjects(mockReq(), list);
      const listed = list._json.find((project) => project.id === res._json.id);
      assert.equal(listed.themeName, "Backup Checks");
      assert.equal(listed.hasThemeUpdate, false);
    } finally {
      await fs.move(away, themeDir);
      invalidateThemeSourceCache(THEME);
    }
  });

  it("imports a text-only project that compresses well", async () => {
    const pages = {};
    for (let i = 0; i < 40; i++) {
      pages[`pages/page-${i}.json`] = { name: `Page ${i}`, slug: `page-${i}`, widgets: {}, body: "lorem ipsum ".repeat(400) };
    }
    const res = await importBuffer(rebuilt(sourceBackup, pages));
    assert.equal(res._status, 201, JSON.stringify(res._json));
  });
});

describe("a backup download the client abandons", () => {
  it("stops and the request finishes", async () => {
    // Incompressible and large, so the download is still mid-file when the client leaves.
    const big = path.join(getProjectDir(source.folderName), "uploads", "files", "big.bin");
    await fs.outputFile(big, crypto.randomBytes(32 * 1024 * 1024));
    try {
      const res = new PassThrough();
      Object.assign(res, {
        _status: 200, headersSent: false,
        status(c) { res._status = c; return res; },
        json(d) { res._json = d; return res; },
        setHeader() { return res; },
      });
      // The client leaves a megabyte in, partway through the large file.
      let received = 0;
      res.on("data", (chunk) => {
        received += chunk.length;
        if (received > 1024 * 1024 && !res.destroyed) res.destroy();
      });
      const exporting = exportProject(mockReq({ params: { projectId: source.id } }), res);
      const outcome = await Promise.race([
        exporting.then(() => "finished"),
        new Promise((resolve) => setTimeout(() => resolve("still running"), 3000)),
      ]);
      assert.equal(outcome, "finished", "an abandoned backup download must stop, not run on");
    } finally {
      await fs.remove(big);
    }
  });
});

describe("unreadable project content in a backup", () => {
  const contentFiles = [
    "pages/index.json",
    "pages/el/index.json",
    "pages/global/header.json",
    "menus/el/main.json",
    "collections/news/el/hello.json",
    "collections/news/_order.json",
    "theme.json",
  ];

  for (const file of contentFiles) {
    it(`refuses malformed ${file} without changing projects or leaving files`, async () => {
      const projects = projectRepo.readProjectsData();
      const folders = await fs.readdir(path.join(DATA_DIR, "projects"));
      const library = mediaRepo.getMediaFiles(source.id);
      const upload = await toUpload(rebuilt(sourceBackup, { [file]: '{ "unfinished":' }));
      const res = mockRes();

      await importProject(mockReq({ file: upload }), res);

      await assertRefused(res, /not valid JSON/);
      assert.ok(res._json.error.includes(file), "the error names the damaged file");
      assert.deepEqual(projectRepo.readProjectsData(), projects, "existing projects and active selection are unchanged");
      assert.deepEqual(await fs.readdir(path.join(DATA_DIR, "projects")), folders, "no partial project folder remains");
      assert.deepEqual(mediaRepo.getMediaFiles(source.id), library, "the existing media library is unchanged");
      assert.equal(await fs.pathExists(upload.path), false, "the server's uploaded copy was removed");
    });
  }

  it("refuses a page that starts with a byte-order mark, which the app cannot read", async () => {
    const res = await importBuffer(rebuilt(sourceBackup, { "pages/index.json": '﻿{ "name": "Home" }' }));
    await assertRefused(res, /pages\/index\.json is not valid JSON/);
  });

  it("can import the original backup after refusing a damaged copy", async () => {
    await assertRefused(await importBuffer(rebuilt(sourceBackup, { "pages/index.json": "{" })), /pages\/index\.json/);
    const res = await importBuffer(sourceBackup);
    assert.equal(res._status, 201, JSON.stringify(res._json));
    const page = await fs.readJson(path.join(getProjectDir(res._json.folderName), "pages", "index.json"));
    assert.equal(page.name, "Home");
  });
});

describe("a ZIP bomb", () => {
  it("is refused when the backup unpacks to more than 100 times its size", async () => {
    const res = await importBuffer(rebuilt(sourceBackup, { "pages/padding.json": Buffer.alloc(30 * 1024 * 1024) }));
    await assertRefused(res, /more than 100 times its own size/);
  });

  // The sizes a ZIP records about itself can be false; the real bytes count.
  it("is stopped on the real bytes when the ZIP understates them", async () => {
    const source = new AdmZip();
    source.addFile("big.bin", Buffer.alloc(20 * 1024 * 1024));
    const buffer = source.toBuffer();
    const zip = new AdmZip(buffer);
    zip.getEntries()[0].header.size = 10; // what a forged header would claim
    const dest = path.join(TEST_ROOT, "lying-zip");
    await assert.rejects(() => extractZipSafely(zip, buffer.length, dest), /more than 100 times/);
    const written = await fs.stat(path.join(dest, "big.bin")).then((st) => st.size, () => 0);
    assert.ok(written <= buffer.length * 100, "nothing past the budget was written");
  });

  it("is refused as a theme upload too, and nothing is installed", async () => {
    const zip = new AdmZip();
    zip.addFile("bomb-theme/theme.json", Buffer.from(JSON.stringify({ name: "Bomb", version: "1.0.0", author: "x" })));
    zip.addFile("bomb-theme/screenshot.webp", Buffer.from("png"));
    zip.addFile("bomb-theme/layout.liquid", Buffer.from("<html></html>"));
    zip.addFile("bomb-theme/assets/padding.css", Buffer.alloc(30 * 1024 * 1024));
    zip.addFile("bomb-theme/templates/index.json", Buffer.from("{}"));
    zip.addFile("bomb-theme/widgets/hero/schema.json", Buffer.from(JSON.stringify({ type: "hero" })));
    const res = mockRes();
    await uploadTheme(mockReq({ file: await toUpload(zip.toBuffer(), "theme") }), res);
    assert.equal(res._status, 400, JSON.stringify(res._json));
    assert.match(res._json.message, /more than 100 times its own size/);
    assert.equal(await fs.pathExists(getThemeDir("bomb-theme")), false);
  });
});

/**
 * A ZIP of empty files with exactly these names, written by hand: the libraries
 * tidy or refuse names like these, and take minutes over this many.
 */
function zipOfNames(names) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const name of names) {
    const bytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(bytes.length, 26);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(bytes.length, 28);
    header.writeUInt32LE(offset, 42);
    locals.push(local, bytes);
    central.push(header, bytes);
    offset += local.length + bytes.length;
  }
  const directory = Buffer.concat(central);
  // The end record counts up to 65,535 files; past that a ZIP64 record before it holds the count.
  const counted = Math.min(names.length, 0xffff);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(counted, 8);
  end.writeUInt16LE(counted, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  if (counted === names.length) return Buffer.concat([...locals, directory, end]);
  const zip64 = Buffer.alloc(56);
  zip64.writeUInt32LE(0x06064b50, 0);
  zip64.writeBigUInt64LE(44n, 4);
  zip64.writeUInt16LE(45, 12);
  zip64.writeUInt16LE(45, 14);
  zip64.writeBigUInt64LE(BigInt(names.length), 24);
  zip64.writeBigUInt64LE(BigInt(names.length), 32);
  zip64.writeBigUInt64LE(BigInt(directory.length), 40);
  zip64.writeBigUInt64LE(BigInt(offset), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(BigInt(offset + directory.length), 8);
  locator.writeUInt32LE(1, 16);
  return Buffer.concat([...locals, directory, zip64, locator, end]);
}

describe("a ZIP with more folders or files than any project or theme has", () => {
  const nested = (levels, first = "a") => `${first}/${"a/".repeat(levels - 1)}x.txt`;
  const opened = async (names) => openZip((await toUpload(zipOfNames(names))).path);

  it("opens with folders 20 levels deep, and is refused past that", async () => {
    assert.equal((await opened([nested(20)])).getEntries().length, 1);
    await assert.rejects(() => opened([nested(21)]), /more than 20 folders deep/);
    await assert.rejects(() => opened([nested(21).replaceAll("/", "\\")]), /more than 20 folders deep/);
  });

  it("is refused for a very long path", async () => {
    const folders = `${"é".repeat(100)}/`.repeat(5); // 201 bytes each
    const long = (bytes) => folders + "x".repeat(bytes - Buffer.byteLength(folders));
    assert.equal((await opened([long(1_024)])).getEntries().filter((entry) => !entry.isDirectory).length, 1);
    await assert.rejects(() => opened([long(1_025)]), /path longer than 1,024 bytes/);
  });

  // Every disk has its own maximum: 255 characters for one name on most.
  it("says so when the disk can't hold a name that long", async () => {
    for (const name of [`${"n".repeat(300)}.txt`, `${"n".repeat(300)}/x.txt`]) {
      const { path: zipPath, size } = await toUpload(zipOfNames([name]));
      const zip = await openZip(zipPath);
      await assert.rejects(
        () => extractZipSafely(zip, size, `${zipPath}-unpacked`),
        (error) => error.statusCode === 400 && /name or path too long for this computer/.test(error.message),
      );
    }
  });

  it("is refused for too many folders, even when each file is only 20 deep", async () => {
    const names = Array.from({ length: 1_100 }, (_, i) => nested(20, `f${i}`));
    await assert.rejects(() => opened(names), /more than 20,000 folders/);
  });

  it("is refused for too many files", async () => {
    assert.equal((await opened(Array.from({ length: 50_000 }, (_, i) => `${i}`))).getEntries().length, 50_000);
    await assert.rejects(() => opened(Array.from({ length: 50_001 }, (_, i) => `${i}`)), /more than 50,000 files and folders/);
  });

  it("has room in a project backup for the largest image library, five files an image", async () => {
    const names = Array.from({ length: 33_000 * 5 }, (_, i) => `uploads/images/${i}.jpg`);
    const { path: zipPath } = await toUpload(zipOfNames(names));
    const zip = await openZip(zipPath, { projectBackup: true });
    assert.equal(zip.getEntries().filter((entry) => !entry.isDirectory).length, names.length);
    await assert.rejects(() => openZip(zipPath), /more than 50,000 files and folders/);

    const larger = await toUpload(zipOfNames([...names, "one-more.jpg"]));
    await assert.rejects(() => openZip(larger.path, { projectBackup: true }), /more than 165,000 files and folders/);
  });

  it("limits only the paths, not the comments a ZIP may carry", async () => {
    const zip = new AdmZip();
    zip.addFile("é.txt", Buffer.from("x"), "c".repeat(2000));
    zip.addZipComment("z".repeat(2000));
    const reopened = await openZip((await toUpload(zip.toBuffer())).path);
    assert.equal(reopened.getZipComment(), "z".repeat(2000));
    assert.equal(reopened.getZipEntryComment("é.txt"), "c".repeat(2000));
  });

  it("is refused as an import and as a theme upload, and leaves nothing behind", async () => {
    const buffer = zipOfNames([nested(30_000)]);
    await assertRefused(await importBuffer(buffer), /path longer than|folders deep/);
    const res = mockRes();
    await uploadTheme(mockReq({ file: await toUpload(buffer, "theme") }), res);
    assert.equal(res._status, 400, JSON.stringify(res._json));
    assert.match(res._json.message, /path longer than|folders deep/);
  });
});

describe("a content file too large to read", () => {
  const MB = 1024 * 1024;
  // Compresses to almost nothing, beside bytes that don't: the ZIP as a whole stays under 100 times.
  const json = (bytes) => Buffer.from(`{"text":"${"a".repeat(bytes)}"}`);
  const filler = crypto.randomBytes(MB);

  it("is refused in a project backup, by name", async () => {
    const res = await importBuffer(rebuilt(sourceBackup, { "uploads/files/filler.pdf": filler, "pages/huge.json": json(17 * MB) }));
    await assertRefused(res, /pages\/huge\.json in this ZIP file is larger than 16 MB/);
  });

  /** Upload a theme in the folder `root`, with `files` added; its reply. */
  const uploadThemeWith = async (root, files) => {
    const zip = new AdmZip();
    zip.addFile(`${root}/theme.json`, Buffer.from(JSON.stringify({ name: "Huge", version: "1.0.0", author: "x" })));
    zip.addFile(`${root}/screenshot.webp`, filler);
    zip.addFile(`${root}/layout.liquid`, Buffer.from("<html></html>"));
    zip.addFile(`${root}/assets/a.css`, Buffer.from("a{}"));
    zip.addFile(`${root}/templates/index.json`, Buffer.from("{}"));
    for (const [name, content] of Object.entries(files)) zip.addFile(`${root}/${name}`, content);
    const res = mockRes();
    await uploadTheme(mockReq({ file: await toUpload(zip.toBuffer(), "theme") }), res);
    return res;
  };

  // `uploads` holds the user's own files in a backup; as a theme's name it means nothing.
  // The long s, and the ending after a colon, are read as schema.json by some disks.
  for (const [root, file] of [
    ["huge-theme", "schema.json"],
    ["uploads", "schema.json"],
    ["huge-theme", "schema.j\u017fon"],
    ["huge-theme", "schema.json::$DATA"],
    ["huge-theme", "schema.js\u200bon"],
  ]) {
    it(`is refused in a theme upload as ${root}/…/${file}, and nothing is installed`, async () => {
      const res = await uploadThemeWith(root, { [`widgets/hero/${file}`]: json(17 * MB) });
      assert.equal(res._status, 400, JSON.stringify(res._json));
      assert.match(res._json.message, /in this ZIP file is larger than 16 MB/);
      assert.equal(await fs.pathExists(getThemeDir(root)), false);
    });
  }

  it("is only a limit on JSON: a large theme image may have any name", async () => {
    const res = await uploadThemeWith("large-image", {
      "widgets/hero/schema.json": Buffer.from(JSON.stringify({ type: "hero" })),
      "assets/café.png": Buffer.concat([filler, Buffer.alloc(17 * MB)]),
    });
    assert.equal(res._status, 201, JSON.stringify(res._json));
  });

  it("is refused in a backup under a name the disk reads as the image list", async () => {
    const res = await importBuffer(rebuilt(sourceBackup, { "uploads/files/filler.pdf": filler, "uploads/media.j\u017fon": json(25 * MB) }));
    await assertRefused(res, /in this ZIP file is larger than 16 MB/);
  });

  it("does not count indentation, so a large page of small values restores", async () => {
    // 400,000 small values: 3 MB as saved, over 16 MB as the app writes it.
    const page = { ...(await fs.readJson(path.join(getProjectDir(source.folderName), "pages", "index.json"))) };
    page.widgets = { w1: { type: "text", settings: { rows: Array.from({ length: 400_000 }, () => ({ a: 1 })) } } };
    const written = Buffer.from(JSON.stringify(page, null, 2));
    assert.ok(written.length > 16 * MB, "precondition: past the limit with its indentation");
    const res = await importBuffer(rebuilt(sourceBackup, { "uploads/files/filler.pdf": filler, "pages/index.json": written }));
    assert.equal(res._status, 201, JSON.stringify(res._json));
  });

  it("lists every wrong name in a theme, however many one file has", async () => {
    const presets = Array.from({ length: 150_000 }, (_, i) => ({ id: `p${i}`, name: 1 }));
    const res = await uploadThemeWith("many-names", {
      "widgets/hero/schema.json": Buffer.from(JSON.stringify({ type: "hero" })),
      "presets/presets.json": Buffer.from(JSON.stringify({ presets })),
    });
    assert.equal(res._status, 400, JSON.stringify(res._json).slice(0, 300));
    assert.equal(res._json.errors.length, 150_000);
  });

  it("lets other requests in between the files of a theme it checks", async () => {
    const zip = new AdmZip();
    zip.addFile("many-theme/theme.json", Buffer.from(JSON.stringify({ name: "Many", version: "1.0.0", author: "x" })));
    zip.addFile("many-theme/screenshot.webp", Buffer.from("x"));
    zip.addFile("many-theme/layout.liquid", Buffer.from("<html></html>"));
    zip.addFile("many-theme/assets/a.css", Buffer.from("a{}"));
    zip.addFile("many-theme/templates/index.json", Buffer.from("{}"));
    for (let i = 0; i < 20; i += 1) {
      // A label that isn't text, so the check that reads these files is what refuses the theme.
      zip.addFile(`many-theme/widgets/w${i}/schema.json`, Buffer.from(JSON.stringify({ type: `w${i}`, displayName: { no: 1 } })));
    }

    let turn = 0;
    let running = true;
    const nextTurn = () => running && setImmediate(() => ((turn += 1), nextTurn()));
    nextTurn();
    const readIn = [];
    const { readFileSync } = nodeFs;
    nodeFs.readFileSync = (file, ...rest) => {
      if (String(file).endsWith("schema.json")) readIn.push(turn);
      return readFileSync.call(nodeFs, file, ...rest);
    };
    const res = mockRes();
    try {
      await uploadTheme(mockReq({ file: await toUpload(zip.toBuffer(), "theme") }), res);
    } finally {
      nodeFs.readFileSync = readFileSync;
      running = false;
    }
    assert.equal(res._status, 400, JSON.stringify(res._json));
    assert.equal(res._json.errors.length, 20);
    assert.ok(readIn.length >= 20, "precondition: the check read the schemas");
    assert.equal(new Set(readIn).size, readIn.length, "no two files are read without a break between them");
  });

  it("has more room as the image list, which grows with the library, and none as an uploaded file", async () => {
    const unpacked = async (name, content) => {
      const zip = new AdmZip();
      zip.addFile(name, content);
      zip.addFile("filler.bin", filler);
      const buffer = zip.toBuffer();
      await extractZipSafely(new AdmZip(buffer), buffer.length, path.join(TEST_ROOT, `sized-${crypto.randomUUID()}`), { projectBackup: true });
    };
    await unpacked("uploads/media.json", json(60 * MB));
    await unpacked("uploads/files/data.json", json(17 * MB));
    await assert.rejects(() => unpacked("uploads/media.json", json(65 * MB)), /media\.json in this ZIP file is larger than 64 MB/);
  });
});

describe("two ZIPs sent at the same time", () => {
  it("are worked on one after the other, since each is held in memory whole", async () => {
    const { default: projectRoutes } = await import("../routes/projects.js");
    const { default: themeRoutes } = await import("../routes/themes.js");
    const handler = (router, url) => router.stack.find((layer) => layer.route?.path === url).route.stack.at(-1).handle;
    const first = await toUpload(sourceBackup, "first");
    const second = await toUpload(Buffer.from("not a zip"), "second");

    let firstDoneWhenSecondOpened;
    const { readFileSync } = nodeFs;
    nodeFs.readFileSync = (file, ...rest) => {
      if (file === second.path) firstDoneWhenSecondOpened = !nodeFs.existsSync(first.path);
      return readFileSync.call(nodeFs, file, ...rest);
    };
    const [a, b] = [mockRes(), mockRes()];
    try {
      await Promise.all([handler(projectRoutes, "/import")(mockReq({ file: first }), a), handler(themeRoutes, "/upload")(mockReq({ file: second }), b)]);
    } finally {
      nodeFs.readFileSync = readFileSync;
    }
    assert.equal(a._status, 201, JSON.stringify(a._json));
    assert.equal(b._status, 400, JSON.stringify(b._json));
    assert.equal(firstDoneWhenSecondOpened, true);
  });
});

describe("ZIP entries that are not plain paths, or not intact", () => {
  const unpack = async (zip, name) => {
    const buffer = zip.toBuffer();
    const dest = path.join(TEST_ROOT, name);
    await extractZipSafely(new AdmZip(buffer), buffer.length, dest);
    return dest;
  };

  // Built with archiver, which keeps names as given; adm-zip tidies them on write.
  it("refuses a name that stands for another path", async () => {
    const aliases = ["pages/../.theme-update-backup/.in-progress", "./pages/x.json", "pages/./y.json", "theme/updates/1.1.0/x/../theme.json"];
    for (const name of aliases) {
      const buffer = await archiverZip([["pages/index.json", "{}"], [name, "{}"]]);
      const zip = new AdmZip(buffer);
      assert.ok(zip.getEntries().some((entry) => entry.entryName === name), `precondition: ${name} kept`);
      const dest = path.join(TEST_ROOT, `alias-${Math.random().toString(36).slice(2)}`);
      await assert.rejects(() => extractZipSafely(zip, buffer.length, dest), /unsafe path/, name);
    }
  });

  it("refuses the same file twice, even in a different case", async () => {
    const zip = new AdmZip();
    zip.addFile("theme/theme.json", Buffer.from("{}"));
    zip.addFile("theme/THEME.json", Buffer.from("{}"));
    await assert.rejects(() => unpack(zip, "duplicate"), /same file twice/);
  });

  it("refuses a stored entry whose content does not match its checksum", async () => {
    const source = new AdmZip();
    source.addFile("photo.jpg", Buffer.from("not really compressible?".repeat(2)));
    const buffer = source.toBuffer();
    const zip = new AdmZip(buffer);
    zip.getEntries()[0].header.crc = 12345;
    await assert.rejects(() => extractZipSafely(zip, buffer.length, path.join(TEST_ROOT, "bad-crc")), /damaged/);
  });

  // A refused entry must not get its target opened: a write stream opened and
  // then abandoned keeps its file descriptor until the process exits.
  for (const [label, spoil, refusal] of [
    ["is encrypted", (entry) => (entry.header.flags |= 1), /encrypted entry/],
    ["uses an unknown compression method", (entry) => (entry.header.method = 99), /compression method/],
    [
      "cannot be read",
      (entry) => (entry.getCompressedData = () => {
        throw new Error("bad data");
      }),
      /damaged/,
    ],
  ]) {
    it(`never opens the target of an entry that ${label}`, async () => {
      const source = new AdmZip();
      source.addFile("theme/refused.txt", Buffer.from("refused content"));
      const buffer = source.toBuffer();
      const zip = new AdmZip(buffer);
      spoil(zip.getEntries()[0]);
      const dest = path.join(TEST_ROOT, `refused-${Math.random().toString(36).slice(2)}`);
      const opened = [];
      const createWriteStream = fs.createWriteStream;
      fs.createWriteStream = (target, ...rest) => {
        opened.push(target);
        return createWriteStream.call(fs, target, ...rest);
      };
      try {
        await assert.rejects(() => extractZipSafely(zip, buffer.length, dest), refusal);
      } finally {
        fs.createWriteStream = createWriteStream;
      }
      assert.deepEqual(opened, [], "no write stream may be opened for a refused entry");
    });
  }

  it("reads backslash folders and empty files as adm-zip did", async () => {
    const zip = new AdmZip();
    zip.addFile("theme\\sub\\a.txt", Buffer.from("a"));
    zip.addFile("theme/empty.txt", Buffer.alloc(0));
    const dest = await unpack(zip, "windows-names");
    assert.equal(await fs.readFile(path.join(dest, "theme", "sub", "a.txt"), "utf8"), "a");
    assert.equal(await fs.readFile(path.join(dest, "theme", "empty.txt"), "utf8"), "");
  });

  it("refuses a file that is not a ZIP at all", async () => {
    const res = await importBuffer(Buffer.from("this is not a zip"));
    assert.equal(res._status, 400, JSON.stringify(res._json));
    assert.match(res._json.error, /not a readable ZIP/);
  });

  it("refuses a ZIP holding two files under one name", async () => {
    const entries = new AdmZip(sourceBackup)
      .getEntries()
      .filter((entry) => !entry.isDirectory)
      .map((entry) => [entry.entryName, entry.getData()]);
    const [name, data] = entries.find(([n]) => n.startsWith("pages/"));
    const res = await importBuffer(await archiverZip([...entries, [name, data]]));
    assert.equal(res._status, 400, JSON.stringify(res._json));
    assert.match(res._json.error, /more than one file under the same name/);
  });
});

describe("theme-update working folders in a backup", () => {
  it("are left out of the imported project", async () => {
    const res = await importBuffer(
      rebuilt(sourceBackup, {
        ".theme-update-backup/.in-progress": { added: ["pages/index.json"], placedWhereAbsent: [] },
        ".theme-update-backup/layout.liquid": "planted",
        ".theme-update-stage/widgets/x.liquid": "planted",
      }),
    );
    assert.equal(res._status, 201, JSON.stringify(res._json));
    const dir = getProjectDir(res._json.folderName);
    assert.equal(await fs.pathExists(path.join(dir, ".theme-update-backup")), false);
    assert.equal(await fs.pathExists(path.join(dir, ".theme-update-stage")), false);
  });
});

describe("content a backup made by the app never holds", () => {
  const withMedia = (file) => rebuilt(sourceBackup, { "uploads/media.json": { files: [file] } });
  const photo = { id: "m", filename: "photo.jpg", path: "/uploads/images/photo.jpg", type: "image/jpeg" };

  it("refuses a media path outside the uploads folder", async () => {
    for (const badPath of ["/uploads/images/../../../etc/hosts", "/etc/hosts", "/uploads/images/a/b.jpg", "/uploads/other/x.jpg", null]) {
      await assertRefused(await importBuffer(withMedia({ ...photo, path: badPath })), /outside the project's uploads folder/);
    }
  });

  it("refuses a size whose path leads outside the images folder", async () => {
    const file = { ...photo, sizes: { medium: { path: "/uploads/images/../../../etc/hosts", width: 1, height: 1 } } };
    await assertRefused(await importBuffer(withMedia(file)), /medium size of photo\.jpg/);
  });

  it("refuses media text for the default language or one the project lacks", async () => {
    for (const language of ["en", "fr"]) {
      const file = { ...photo, translations: { [language]: { alt: "x", title: null, caption: null } } };
      await assertRefused(await importBuffer(withMedia(file)), new RegExp(`"${language}" text for photo\\.jpg`));
    }
  });

  it("still accepts files, and the audio and video folders older versions wrote", async () => {
    const files = [
      { ...photo },
      { id: "f", filename: "guide.pdf", path: "/uploads/files/guide.pdf", type: "application/pdf" },
      { id: "m4", filename: "tour.mp4", path: "/uploads/files/tour.mp4", type: "video/mp4" },
      { id: "v", filename: "clip.mp4", path: "/uploads/videos/clip.mp4", type: "video/mp4" },
      { id: "a", filename: "song.mp3", path: "/uploads/audios/song.mp3", type: "audio/mpeg" },
    ];
    const res = await importBuffer(rebuilt(sourceBackup, { "uploads/media.json": { files } }));
    assert.equal(res._status, 201, JSON.stringify(res._json));
  });

  it("accepts an item that has an id but no slug", async () => {
    const res = await importBuffer(rebuilt(sourceBackup, { "collections/news/plain.json": { id: "plain", uuid: "u-p" } }));
    assert.equal(res._status, 201, JSON.stringify(res._json));
  });

  it("refuses an entry that does not describe a file", async () => {
    await assertRefused(await importBuffer(rebuilt(sourceBackup, { "uploads/media.json": { files: ["x"] } })), /does not describe a file/);
  });

  it("refuses a collection item whose stored slug is not an item address", async () => {
    for (const slug of ["../../../escaped", "Hello World", 42]) {
      const res = await importBuffer(rebuilt(sourceBackup, { "collections/news/el/sneaky.json": { id: "sneaky", uuid: "u-s", slug } }));
      await assertRefused(res, /collections\/news\/el\/sneaky\.json/);
    }
  });
});

describe("the backup format version", () => {
  const withFormat = (fields) => rebuilt(sourceBackup, { "project-export.json": { ...manifest, ...fields } });

  it("refuses a newer format, naming the version that made it", async () => {
    for (const formatVersion of ["1.2", "2.0"]) {
      const res = await importBuffer(withFormat({ formatVersion, widgetizerVersion: "1.4.0" }));
      await assertRefused(res, /newer version of Widgetizer \(1\.4\.0\).*Update Widgetizer/);
    }
  });

  it("refuses a version that is not a version number", async () => {
    for (const formatVersion of ["999.0-invalid-qa", 1.1, "", null]) {
      await assertRefused(await importBuffer(withFormat({ formatVersion })), /format version .* is not a version number/);
    }
  });

  it("imports the formats it knows, and older backups that carry none", async () => {
    for (const formatVersion of ["1.0", "1.1", undefined]) {
      const res = await importBuffer(withFormat({ formatVersion }));
      assert.equal(res._status, 201, `${formatVersion}: ${JSON.stringify(res._json)}`);
    }
  });

  it("writes the format it reads", () => {
    assert.equal(manifest.formatVersion, "1.1");
  });
});

describe("project details a backup made by the app never holds", () => {
  const withProject = (changes) =>
    rebuilt(sourceBackup, { "project-export.json": { ...manifest, project: { ...manifest.project, ...changes } } });

  it("refuses a theme or preset name that is not a single folder name", async () => {
    await assertRefused(await importBuffer(withProject({ theme: "../projects" })), /theme name/);
    await assertRefused(await importBuffer(withProject({ preset: "a/b" })), /preset name/);
  });

  it("refuses details that are not the right kind of value", async () => {
    await assertRefused(await importBuffer(withProject({ name: 42 })), /project name is not text/);
    await assertRefused(await importBuffer(withProject({ siteTitle: { a: 1 } })), /siteTitle is not text/);
    await assertRefused(await importBuffer(withProject({ siteUrl: ["https://a.com"] })), /siteUrl is not text/);
    await assertRefused(await importBuffer(withProject({ cleanUrls: "yes" })), /cleanUrls setting/);
  });

  // Projects saved before the Site Address was checked can still hold one like
  // this; it imports as it was, and output treats it as no address.
  it("keeps a Site Address an older project saved without the current checks", async () => {
    const res = await importBuffer(withProject({ siteUrl: "mysite.com" }));
    assert.equal(res._status, 201, JSON.stringify(res._json));
    assert.equal(projectRepo.getProjectById(res._json.id).siteUrl, "mysite.com");
  });

  it("reads 0 and 1 as the yes/no settings they stand for", async () => {
    const res = await importBuffer(withProject({ cleanUrls: 1, receiveThemeUpdates: 0 }));
    assert.equal(res._status, 201, JSON.stringify(res._json));
    const row = projectRepo.getProjectById(res._json.id);
    assert.equal(row.cleanUrls, true);
    assert.equal(row.receiveThemeUpdates, false);
  });

  it("strips markup from the name, title and notes, as the create form does", async () => {
    const res = await importBuffer(
      withProject({ name: "<b>Bold</b> Site", siteTitle: "<i>Title</i>", description: "<script>x</script>Notes" }),
    );
    assert.equal(res._status, 201, JSON.stringify(res._json));
    const row = projectRepo.getProjectById(res._json.id);
    assert.equal(row.name, "Bold Site");
    assert.equal(row.siteTitle, "Title");
    assert.doesNotMatch(row.description, /</);
  });
});
