/**
 * A save that was on its way when its project was deleted.
 *
 * The request passed the project check on arrival, then waited while the deletion
 * ran. Writing its file would bring the project's folder back, with nothing in the
 * database behind it, so it is refused instead, and says why.
 *
 * Run with: node --test packages/builder-server/src/tests/deletedProjectSaves.test.js
 */

import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs-extra";
import path from "node:path";
import os from "node:os";

const TEST_ROOT = path.join(os.tmpdir(), `widgetizer-deleted-project-saves-${Date.now()}`);
process.env.DATA_ROOT = path.join(TEST_ROOT, "data");
process.env.THEMES_ROOT = path.join(TEST_ROOT, "themes");
process.env.NODE_ENV = "test";

const original = { warn: console.warn, error: console.error, log: console.log };
console.warn = console.error = console.log = () => {};

const { getProjectDir } = await import("../config.js");
const projectRepo = await import("../db/repositories/projectRepository.js");
const pages = await import("../controllers/pageController.js");
const menus = await import("../controllers/menuController.js");
const collections = await import("../controllers/collectionController.js");
const { saveGlobalWidget } = await import("../controllers/previewController.js");
const { withExportOpLock } = await import("../controllers/exportController.js");
const { deleteProject, updateProject } = await import("../controllers/projectController.js");
const { saveProjectThemeSettingChanges } = await import("../controllers/themeController.js");
const { deleteProjectById } = await import("../services/projectService.js");
const { withContentWriteLock, withProjectDeletion } = await import("../services/contentCoordination.js");
const { closeDb } = await import("../db/index.js");
const { LocalAssetStorageAdapter, LocalStorageAdapter } = await import("@widgetizer/adapters-local");

const PROJECT = { id: "going-uuid", folderName: "going", name: "Going", theme: "arch" };
const scope = { actor: { id: "default", kind: "local" }, projectId: PROJECT.id, folderName: PROJECT.folderName };

// Counts the storage calls still running, to tell when a request has read all it needs.
let storageCalls = 0;
const storage = new Proxy(new LocalStorageAdapter({ dataRoot: process.env.DATA_ROOT }), {
  get(target, name) {
    if (typeof target[name] !== "function") return target[name];
    return async (...args) => {
      storageCalls += 1;
      try {
        return await target[name](...args);
      } finally {
        storageCalls -= 1;
      }
    };
  },
});
const adapters = {
  storage,
  assetStorage: new LocalAssetStorageAdapter({ dataRoot: process.env.DATA_ROOT }),
};
const dir = getProjectDir(PROJECT.folderName);
const page = { id: "about", uuid: "page-uuid", slug: "about", name: "About", widgets: {}, widgetsOrder: [] };
const menu = { id: "main", uuid: "menu-uuid", name: "Main", items: [] };

async function call(handler, { params = {}, body = {} }) {
  const res = {
    _status: 200,
    status(code) {
      res._status = code;
      return res;
    },
    set: () => res,
    setHeader: () => res,
    json(data) {
      res._json = data;
      return res;
    },
  };
  await handler({ params, body, query: {}, headers: {}, get: () => undefined, scope, adapters, activeProject: PROJECT }, res);
  return res;
}

/** Wait until the request can only be queued behind the deletion: it reads nothing any more. */
async function untilQueued() {
  for (let quietTurns = 0; quietTurns < 50; quietTurns = storageCalls ? 0 : quietTurns + 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** Delete the project, with `request` arriving once its row is gone but its files are not. */
async function deleteDuring(request) {
  const { remove } = fs;
  let answer;
  fs.remove = async (target) => {
    if (target === dir && !answer) {
      answer = request();
      await untilQueued();
    }
    return remove(target);
  };
  try {
    await deleteProjectById(PROJECT.id);
  } finally {
    fs.remove = remove;
  }
  return answer;
}

before(() => fs.ensureDir(process.env.THEMES_ROOT));

after(async () => {
  Object.assign(console, original);
  closeDb();
  await fs.remove(TEST_ROOT);
});

beforeEach(async () => {
  await projectRepo.writeProjectsData({ projects: [{ ...PROJECT, created: new Date().toISOString() }], activeProjectId: PROJECT.id });
  await fs.outputJson(path.join(dir, "theme.json"), { settings: { global: { texts: [{ id: "tagline", type: "text" }] } } });
  await fs.outputJson(path.join(dir, "pages/about.json"), page);
  await fs.outputJson(path.join(dir, "menus/main.json"), menu);
  await fs.outputJson(path.join(dir, "collection-types/news/schema.json"), {
    type: "news",
    displayName: "News",
    slugPrefix: "news",
    settings: [{ id: "title", type: "text", label: "Title", usedAsTitle: true, required: true }],
  });
});

describe("a save waiting while its project is deleted", () => {
  const saves = {
    "a page's content": () => call(pages.savePageContent, { params: { id: "about" }, body: page }),
    "a page's details": () => call(pages.updatePage, { params: { id: "about" }, body: page }),
    "a new page": () => call(pages.createPage, { body: { name: "New" } }),
    "a copy of a page": () => call(pages.duplicatePage, { params: { id: "about" } }),
    "a deleted page": () => call(pages.deletePage, { params: { id: "about" } }),
    "several deleted pages": () => call(pages.bulkDeletePages, { body: { pageIds: ["about"] } }),
    "a new menu": () => call(menus.createMenu, { body: { name: "New" } }),
    "a menu": () => call(menus.updateMenu, { params: { id: "main" }, body: menu }),
    "a copy of a menu": () => call(menus.duplicateMenu, { params: { id: "main" } }),
    "a deleted menu": () => call(menus.deleteMenu, { params: { id: "main" } }),
    "a new collection item": () => call(collections.createItem, { params: { collectionType: "news" }, body: { settings: { title: "New" } } }),
    "a header": () => call(saveGlobalWidget, { params: { type: "header" }, body: { type: "header", settings: {} } }),
    "theme settings": () =>
      call(saveProjectThemeSettingChanges, { body: { changes: [{ group: "texts", id: "tagline", value: "Hi" }] } }),
  };

  for (const [name, save] of Object.entries(saves)) {
    it(`refuses ${name}, and doesn't bring the folder back`, async () => {
      const res = await deleteDuring(save);
      const cameBack = await fs.pathExists(dir);
      assert.equal(res._status, 404, JSON.stringify(res._json));
      assert.match(res._json.message, /This project is being deleted, so the change wasn't saved/);
      assert.equal(cameBack, false);
    });
  }
});

describe("a deletion waiting behind other work on the project", () => {
  const rename = () => call(updateProject, { params: { id: PROJECT.id }, body: { name: "Renamed", folderName: "renamed" } });

  it("refuses a rename that arrives while it waits for an export", async () => {
    let deleting;
    let answer;
    await withExportOpLock(PROJECT.id, async () => {
      deleting = deleteProjectById(PROJECT.id);
      answer = await rename();
      assert.equal(projectRepo.getProjectById(PROJECT.id).folderName, PROJECT.folderName);
    });
    assert.equal(answer._status, 404);
    assert.match(answer._json.message, /This project is being deleted/);
    assert.equal((await deleting).success, true);
    assert.equal(await fs.pathExists(dir), false);
  });

  it("refuses a save at once, not after the work it waits for itself", async () => {
    let deleting;
    let answered = false;
    await withContentWriteLock(PROJECT.id, async () => {
      deleting = deleteProjectById(PROJECT.id);
      const saving = call(menus.createMenu, { body: { name: "New" } }).then((res) => (answered = res._status));
      await Promise.race([saving, new Promise((resolve) => setTimeout(resolve, 1000))]);
      assert.equal(answered, 404);
    });
    assert.equal((await deleting).success, true);
  });

  it("refuses a save that was already queued when it started", async () => {
    let saving;
    let deleting;
    await withContentWriteLock(PROJECT.id, async () => {
      saving = call(menus.createMenu, { body: { name: "New" } });
      await untilQueued();
      deleting = deleteProjectById(PROJECT.id);
    });
    assert.equal((await saving)._status, 404);
    assert.equal((await deleting).success, true);
  });

  /** Start the deletion while the section is held, and run `meanwhile` before letting go. */
  async function deleteAfter(meanwhile) {
    let deleting;
    await withContentWriteLock(PROJECT.id, async () => {
      deleting = deleteProjectById(PROJECT.id);
      await meanwhile();
    });
    return deleting;
  }
  const other = { ...PROJECT, id: "other-uuid", name: "Other", created: new Date().toISOString() };

  it("removes the folder the project has by then, not one that took its old name", async () => {
    const renamedDir = getProjectDir("renamed");
    await deleteAfter(async () => {
      await fs.move(dir, renamedDir);
      await projectRepo.writeProjectsData({ projects: [{ ...other, id: PROJECT.id, folderName: "renamed" }, other], activeProjectId: PROJECT.id });
      await fs.outputJson(path.join(dir, "theme.json"), { name: "other's" });
    });
    assert.equal(await fs.pathExists(renamedDir), false);
    assert.equal(await fs.pathExists(path.join(dir, "theme.json")), true);
  });

  it("answers a second deletion of the same project with a 404", async () => {
    const request = () => call(deleteProject, { params: { id: PROJECT.id } });
    const [first, second] = await Promise.all([request(), request()]);
    assert.deepEqual([first._status, second._status], [200, 404], JSON.stringify(second._json));
    assert.equal(second._json.message, "This project is already being deleted.");
    assert.equal(await fs.pathExists(dir), false);
  });
});

describe("the content-write section", () => {
  it("takes saves again after a deletion that failed", async () => {
    const failing = withProjectDeletion(PROJECT.id, async () => {
      await assert.rejects(withContentWriteLock(PROJECT.id, async () => "ran"), { code: "PROJECT_NOT_FOUND" });
      throw new Error("disk trouble");
    });
    await assert.rejects(failing, /disk trouble/);
    assert.equal(await withContentWriteLock(PROJECT.id, async () => "ran"), "ran");
  });

  it("still runs for a key this process never deleted, which an embedding app may use for its own work", async () => {
    assert.equal(await withContentWriteLock("not-a-project-here", async () => "ran"), "ran");
  });

  it("runs again for a project that is back under the same id", async () => {
    await deleteProjectById(PROJECT.id);
    await assert.rejects(withContentWriteLock(PROJECT.id, async () => "ran"), { code: "PROJECT_NOT_FOUND" });
    await projectRepo.writeProjectsData({ projects: [{ ...PROJECT, created: new Date().toISOString() }], activeProjectId: PROJECT.id });
    assert.equal(await withContentWriteLock(PROJECT.id, async () => "ran"), "ran");
  });
});
