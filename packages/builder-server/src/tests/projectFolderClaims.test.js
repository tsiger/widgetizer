/**
 * Two projects reaching for the same folder name at the same moment.
 *
 * A name that is only checked can be taken before it is used: the later request
 * then merged its files into the other project's folder, and removed that folder
 * when its own row was refused. A folder is taken by creating it, and a request
 * only ever removes one it created.
 *
 * Run with: node --test packages/builder-server/src/tests/projectFolderClaims.test.js
 */

import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs-extra";
import path from "node:path";
import os from "node:os";

const TEST_ROOT = path.join(os.tmpdir(), `widgetizer-folder-claims-${Date.now()}`);
process.env.DATA_ROOT = path.join(TEST_ROOT, "data");
process.env.THEMES_ROOT = path.join(TEST_ROOT, "themes");
process.env.NODE_ENV = "test";

const original = { warn: console.warn, error: console.error, log: console.log };
console.warn = console.error = console.log = () => {};

const { DATA_DIR, getProjectDir, getThemeDir } = await import("../config.js");
const projectRepo = await import("../db/repositories/projectRepository.js");
const { createProject, duplicateProject, importProject, updateProject } = await import("../controllers/projectController.js");
const { deleteProjectById } = await import("../services/projectService.js");
const { withContentWriteLock } = await import("../services/contentCoordination.js");
const { closeDb } = await import("../db/index.js");
const { LocalAssetStorageAdapter, LocalStorageAdapter } = await import("@widgetizer/adapters-local");
const AdmZip = (await import("adm-zip")).default;

const THEME = "__folder_claims_theme__";
const adapters = {
  storage: new LocalStorageAdapter({ dataRoot: DATA_DIR }),
  assetStorage: new LocalAssetStorageAdapter({ dataRoot: DATA_DIR }),
};

async function call(handler, { params = {}, body = {}, file } = {}) {
  const res = {
    _status: 200,
    status(code) {
      res._status = code;
      return res;
    },
    setHeader: () => res,
    json(data) {
      res._json = data;
      return res;
    },
  };
  await handler({ params, body, file, query: {}, headers: {}, app: { locals: {} }, adapters }, res);
  return res;
}

const rename = (project, folderName) =>
  call(updateProject, { params: { id: project.id }, body: { name: project.name, folderName } });
const create = (name) => call(createProject, { body: { name, theme: THEME } });
const folderOf = (project) => projectRepo.getProjectById(project.id).folderName;
const markerOf = (folderName) => fs.readFile(path.join(getProjectDir(folderName), "marker.txt"), "utf8");

/** A project whose folder holds a file naming it. */
async function projectNamed(name) {
  const res = await create(name);
  assert.equal(res._status, 201, JSON.stringify(res._json));
  await fs.writeFile(path.join(getProjectDir(res._json.folderName), "marker.txt"), name);
  return res._json;
}

let uploads = 0;
async function importBackup(name, extraFiles = {}) {
  const zip = new AdmZip();
  const files = {
    "project-export.json": JSON.stringify({ project: { name, theme: THEME } }),
    "theme.json": "{}",
    "marker.txt": "the backup",
    ...extraFiles,
  };
  for (const [file, content] of Object.entries(files)) zip.addFile(file, Buffer.from(content));
  const upload = path.join(DATA_DIR, "temp", `upload-${(uploads += 1)}.zip`);
  await fs.outputFile(upload, zip.toBuffer());
  return call(importProject, { file: { path: upload, size: zip.toBuffer().length } });
}

/** Start `request`, and run `meanwhile` once it has chosen its folder name and begins unpacking. */
async function whileUnpacking(request, meanwhile) {
  const { ensureDir } = fs;
  let met = null;
  fs.ensureDir = async (target, ...rest) => {
    if (!met && path.basename(String(target)).startsWith("import-")) {
      met = meanwhile();
      await met;
    }
    return ensureDir(target, ...rest);
  };
  try {
    const answer = await request();
    assert.ok(met, "the import reached its unpacking");
    return [answer, await met];
  } finally {
    fs.ensureDir = ensureDir;
  }
}

/** Every answer made a project of its own, in a folder of its own. */
async function assertSeparateProjects(answers) {
  assert.deepEqual(answers.map((res) => res._status), answers.map(() => 201), JSON.stringify(answers.map((res) => res._json)));
  assert.equal(new Set(answers.map((res) => res._json.folderName)).size, answers.length);
  for (const { _json } of answers) assert.equal(await fs.pathExists(path.join(getProjectDir(_json.folderName), "theme.json")), true);
}

before(async () => {
  const themeDir = getThemeDir(THEME);
  await fs.outputJson(path.join(themeDir, "theme.json"), { name: "Claims", version: "1.0.0", settings: { global: {} } });
  await fs.outputFile(path.join(themeDir, "layout.liquid"), "<html></html>");
  await fs.outputJson(path.join(themeDir, "templates", "index.json"), { name: "Home", slug: "index", widgets: {} });
});

after(async () => {
  Object.assign(console, original);
  closeDb();
  await fs.remove(TEST_ROOT);
});

beforeEach(async () => {
  await projectRepo.writeProjectsData({ projects: [], activeProjectId: null });
  await fs.emptyDir(path.join(DATA_DIR, "projects"));
});

/** Start a rename and wait until it is queued: after its look at the disk nothing holds it up. */
async function queuedRename(project, folderName) {
  const { pathExists } = fs;
  let looked;
  const look = new Promise((resolve) => (looked = resolve));
  fs.pathExists = async (target) => {
    const exists = await pathExists(target);
    if (target === getProjectDir(folderName)) looked();
    return exists;
  };
  try {
    const answer = rename(project, folderName);
    await look;
    await new Promise((resolve) => setImmediate(resolve));
    return { answer };
  } finally {
    fs.pathExists = pathExists;
  }
}

describe("a rename waiting for its turn", () => {
  it("is refused when another project was renamed to its name meanwhile, and leaves both as they were", async () => {
    const [a, b] = [await projectNamed("First"), await projectNamed("Second")];
    let waiting;
    await withContentWriteLock(a.id, async () => {
      waiting = await queuedRename(a, "shop");
      assert.equal((await rename(b, "shop"))._status, 200);
    });
    const answer = await waiting.answer;
    assert.equal(answer._status, 400, JSON.stringify(answer._json));
    assert.match(answer._json.error, /folder name "shop" already exists/i);
    assert.equal(folderOf(b), "shop");
    assert.equal(await markerOf("shop"), "Second");
    assert.equal(folderOf(a), "first");
    assert.equal(await markerOf("first"), "First");
  });

  it("moves the folder the project has by then, when another rename went first", async () => {
    const a = await projectNamed("First");
    let one;
    let two;
    await withContentWriteLock(a.id, async () => {
      one = await queuedRename(a, "one");
      two = await queuedRename(a, "two");
    });
    const answers = await Promise.all([one.answer, two.answer]);
    assert.deepEqual(answers.map((res) => res._status), [200, 200], JSON.stringify(answers[1]._json));
    assert.equal(folderOf(a), "two");
    assert.equal(await markerOf("two"), "First");
    assert.deepEqual(await fs.readdir(path.join(DATA_DIR, "projects")), ["two"]);
  });

  it("isn't undone by a details save that waited behind it, with the old folder name or none", async () => {
    for (const details of [{}, { folderName: "first" }]) {
      const a = await projectNamed("First");
      let renaming;
      let saving;
      await withContentWriteLock(a.id, async () => {
        renaming = await queuedRename(a, "renamed");
        saving = call(updateProject, { params: { id: a.id }, body: { name: a.name, description: "New", ...details } });
      });
      assert.deepEqual([(await renaming.answer)._status, (await saving)._status], [200, 200]);
      assert.equal(folderOf(a), "renamed");
      assert.equal((await saving)._json.description, "New");
      assert.equal(await markerOf(folderOf(a)), "First");
      await projectRepo.writeProjectsData({ projects: [], activeProjectId: null });
      await fs.emptyDir(path.join(DATA_DIR, "projects"));
    }
  });
});

describe("a duplicate waiting for its turn", () => {
  const duplicate = (project) => call(duplicateProject, { params: { id: project.id } });

  it("copies its own project, renamed meanwhile, and not the one that took the old folder name", async () => {
    const source = await projectNamed("Shop");
    let renaming;
    let duplicating;
    await withContentWriteLock(source.id, async () => {
      renaming = await queuedRename(source, "moved");
      duplicating = duplicate(source);
    });
    assert.equal((await renaming.answer)._status, 200);
    const copy = await duplicating;
    assert.equal(copy._status, 201, JSON.stringify(copy._json));
    assert.equal(await markerOf(copy._json.folderName), "Shop");
  });

  it("copies its own files when the project is renamed and its old folder name taken as copying starts", async () => {
    const source = await projectNamed("Shop");
    const { mkdir } = fs;
    let others;
    fs.mkdir = async (target, ...rest) => {
      if (target === getProjectDir("shop-copy") && !others) {
        others = (async () => {
          assert.equal((await rename(source, "moved"))._status, 200);
          const other = await call(createProject, { body: { name: "Other", folderName: "shop", theme: THEME } });
          await fs.writeFile(path.join(getProjectDir(other._json.folderName), "marker.txt"), "Other");
        })();
        // They finish here only if nothing makes them wait for the copy.
        await Promise.race([others, new Promise((resolve) => setTimeout(resolve, 1000))]);
      }
      return mkdir(target, ...rest);
    };
    try {
      const copy = await duplicate(source);
      await others;
      assert.equal(copy._status, 201, JSON.stringify(copy._json));
      assert.equal(await markerOf(copy._json.folderName), "Shop");
      assert.deepEqual([folderOf(source), await markerOf("moved"), await markerOf("shop")], ["moved", "Shop", "Other"]);
    } finally {
      fs.mkdir = mkdir;
    }
  });

  it("starts copying only when a save that is running has ended", async () => {
    const source = await projectNamed("Shop");
    const { copy } = fs;
    let copying = false;
    let started;
    const start = new Promise((resolve) => (started = resolve));
    fs.copy = async (from, ...rest) => {
      if (from === getProjectDir("shop")) {
        copying = true;
        started();
      }
      return copy(from, ...rest);
    };
    try {
      let duplicating;
      await withContentWriteLock(source.id, async () => {
        duplicating = duplicate(source);
        await Promise.race([start, new Promise((resolve) => setTimeout(resolve, 500))]);
        assert.equal(copying, false);
        await fs.writeFile(path.join(getProjectDir("shop"), "marker.txt"), "saved");
      });
      assert.equal(await markerOf((await duplicating)._json.folderName), "saved");
      assert.equal(copying, true);
    } finally {
      fs.copy = copy;
    }
  });

  it("makes no copy of a project deleted meanwhile, and says so", async () => {
    const source = await projectNamed("Shop");
    let deleting;
    let duplicating;
    await withContentWriteLock(source.id, async () => {
      duplicating = duplicate(source);
      deleting = deleteProjectById(source.id);
    });
    await deleting;
    const answer = await duplicating;
    assert.equal(answer._status, 404, JSON.stringify(answer._json));
    assert.equal(answer._json.error, "This project was deleted, so no copy was made.");
    assert.deepEqual(await fs.readdir(path.join(DATA_DIR, "projects")), []);
  });
});

describe("a claimed folder", () => {
  const modeOf = async (folderName) => (await fs.stat(getProjectDir(folderName))).mode & 0o777;

  it("gets the permissions of the folder copied into it", { skip: process.platform === "win32" }, async () => {
    const source = await projectNamed("Private");
    await fs.chmod(getProjectDir(source.folderName), 0o700);
    const copy = await call(duplicateProject, { params: { id: source.id } });
    assert.equal(copy._status, 201);
    assert.equal((await rename(source, "moved"))._status, 200);
    assert.deepEqual([await modeOf(copy._json.folderName), await modeOf("moved")], [0o700, 0o700]);
  });

  it("goes when the project can't be filled", async () => {
    const { ensureDir } = fs;
    fs.ensureDir = async (target, ...rest) => {
      if (target === getProjectDir("shop")) throw new Error("disk trouble");
      return ensureDir(target, ...rest);
    };
    try {
      assert.equal((await create("Shop"))._status, 500);
    } finally {
      fs.ensureDir = ensureDir;
    }
    assert.deepEqual(await fs.readdir(path.join(DATA_DIR, "projects")), []);
  });
});

describe("a creation that fails", () => {
  it("removes its folder once, and not the project that takes the name right after", async () => {
    const { cp, remove } = fs;
    let failed = false;
    let next;
    // The theme's files can't be written, once.
    fs.cp = async (source, target, ...rest) => {
      if (target === getProjectDir("shop") && !failed) {
        failed = true;
        throw new Error("disk trouble");
      }
      return cp(source, target, ...rest);
    };
    fs.remove = async (target) => {
      await remove(target);
      if (target === getProjectDir("shop") && !next) next = await create("Shop");
    };
    try {
      assert.equal((await create("Shop"))._status, 500);
      assert.ok(failed && next, "the creation failed and cleaned up");
      await assertSeparateProjects([next]);
      assert.equal(next._json.folderName, "shop");
    } finally {
      Object.assign(fs, { cp, remove });
    }
  });
});

describe("a new project", () => {
  it("gets a folder of its own when two are created with one name at once", async () => {
    await assertSeparateProjects(await Promise.all([create("Shop"), create("Shop")]));
  });

  it("gets a folder of its own when a project is duplicated twice at once", async () => {
    const source = await projectNamed("Shop");
    const duplicate = () => call(duplicateProject, { params: { id: source.id } });
    await assertSeparateProjects(await Promise.all([duplicate(), duplicate()]));
  });

  it("gets a folder of its own when a backup is imported twice at once", async () => {
    await assertSeparateProjects(await Promise.all([importBackup("Shop"), importBackup("Shop")]));
  });

  it("keeps the name it chose from a project renamed while the backup unpacks", async () => {
    const other = await projectNamed("Other");
    const [imported, renamed] = await whileUnpacking(() => importBackup("Shop"), () => rename(other, "shop"));
    await assertSeparateProjects([imported]);
    assert.equal(renamed._status, 400);
    assert.equal(await markerOf(imported._json.folderName), "the backup");
    assert.equal(await markerOf(folderOf(other)), "Other");
  });

  it("removes only its own folder when the import fails", async () => {
    const before = await projectNamed("Shop");
    const badLibrary = { "uploads/media.json": "{}" };
    const [imported, created] = await whileUnpacking(() => importBackup("Shop", badLibrary), () => create("Shop"));
    assert.notEqual(imported._status, 201);
    await assertSeparateProjects([created]);
    assert.equal(await markerOf(folderOf(before)), "Shop");
    assert.deepEqual(
      (await fs.readdir(path.join(DATA_DIR, "projects"))).sort(),
      projectRepo.getAllProjects().map((p) => p.folderName).sort(),
    );
  });
});
