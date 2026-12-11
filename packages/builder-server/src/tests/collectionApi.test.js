/**
 * collectionController (API) test suite.
 *
 * Drives the collection REST handlers through mock req/res over a REAL
 * LocalStorageAdapter + bootstrapped SQLite project (mirrors pages.test.js), so
 * it verifies the controller→service→media-usage→link-cleanup wiring, the HTTP
 * status mapping (200/201/207/400/404/409/422), and the limits-adapter DoS cap.
 *
 * Run with: node --test packages/builder-server/src/tests/collectionApi.test.js
 */

import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs-extra";
import path from "node:path";
import os from "node:os";

const TEST_ROOT = path.join(os.tmpdir(), `widgetizer-collection-api-test-${Date.now()}`);
const TEST_DATA_DIR = path.join(TEST_ROOT, "data");

process.env.DATA_ROOT = TEST_DATA_DIR;
process.env.THEMES_ROOT = path.join(TEST_ROOT, "themes");
process.env.NODE_ENV = "test";

const { getProjectPagesDir } = await import("../config.js");
const collectionController = await import("../controllers/collectionController.js");
const projectRepo = await import("../db/repositories/projectRepository.js");
const { closeDb } = await import("../db/index.js");
const { LocalStorageAdapter } = await import("@widgetizer/adapters-local");

const PROJECT_ID = "collection-api-project-uuid";
const PROJECT_FOLDER = "collection-api-project";

const storage = new LocalStorageAdapter({ dataRoot: TEST_DATA_DIR });
const scope = { actor: { id: "default", kind: "local" }, projectId: PROJECT_ID, folderName: PROJECT_FOLDER };
const projectBase = path.join(TEST_DATA_DIR, "projects", PROJECT_FOLDER);

let activeProject;
// Mutable per-test item cap; default unbounded (OSS behaviour).
let itemLimit = Infinity;
const limits = { getLimit: async () => itemLimit };

const NEWS_SCHEMA = {
  type: "news",
  schemaVersion: 1,
  hasItemPages: true,
  slugPrefix: "news",
  defaultSort: "manual",
  settings: [
    { id: "title", type: "text", usedAsTitle: true, required: true },
    { id: "body", type: "richtext" },
  ],
};

function mockReq({ params = {}, body = {}, query = {} } = {}) {
  return {
    params,
    body,
    query,
    activeProject,
    scope,
    adapters: { storage, limits },
  };
}

function mockRes() {
  const res = {
    _status: 200,
    _json: null,
    headersSent: false,
    set() {
      return res;
    },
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

async function call(fn, opts) {
  const res = mockRes();
  await fn(mockReq(opts), res);
  return res;
}

before(async () => {
  activeProject = {
    id: PROJECT_ID,
    folderName: PROJECT_FOLDER,
    name: "Collection API Project",
    theme: "__test_theme__",
    themeVersion: "1.0.0",
    created: new Date().toISOString(),
    updated: new Date().toISOString(),
  };
  await projectRepo.writeProjectsData({ projects: [activeProject], activeProjectId: activeProject.id });
  // Page dir + global so the fs-based cleanup walkers have a project to scan.
  const pagesDir = getProjectPagesDir(PROJECT_FOLDER);
  await fs.ensureDir(path.join(pagesDir, "global"));
});

after(async () => {
  closeDb();
  await fs.remove(TEST_ROOT);
});

beforeEach(async () => {
  itemLimit = Infinity;
  await fs.remove(path.join(projectBase, "collections"));
  await fs.remove(path.join(projectBase, "collection-types"));
  await storage.write(scope, "collection-types/news/schema.json", JSON.stringify(NEWS_SCHEMA, null, 2));
});

async function createNews(body) {
  return call(collectionController.createItem, { params: { collectionType: "news" }, body });
}

describe("schemas", () => {
  it("lists schemas and fetches one", async () => {
    const list = await call(collectionController.getCollectionSchemas);
    assert.equal(list._status, 200);
    assert.deepEqual(list._json.map((s) => s.type), ["news"]);

    const one = await call(collectionController.getCollectionSchema, { params: { collectionType: "news" } });
    assert.equal(one._status, 200);
    assert.equal(one._json.type, "news");
  });

  it("404s an unknown schema", async () => {
    const res = await call(collectionController.getCollectionSchema, { params: { collectionType: "ghost" } });
    assert.equal(res._status, 404);
  });
});

describe("item create/read", () => {
  it("creates an item (201) and reads it back (200)", async () => {
    const created = await createNews({ settings: { title: "Hello" } });
    assert.equal(created._status, 201);
    assert.equal(created._json.slug, "hello");

    const got = await call(collectionController.getItem, { params: { collectionType: "news", itemSlug: "hello" } });
    assert.equal(got._status, 200);
    assert.equal(got._json.title, "Hello");

    const all = await call(collectionController.getAllItems, { params: { collectionType: "news" } });
    assert.equal(all._status, 200);
    assert.equal(all._json.length, 1);
  });

  it("400s a required-field violation", async () => {
    const res = await createNews({ settings: { body: "<p>no title</p>" } });
    assert.equal(res._status, 400);
    assert.ok(res._json.validationErrors.length > 0);
  });

  it("409s a duplicate slug", async () => {
    await createNews({ settings: { title: "Dup" } });
    const res = await createNews({ slug: "dup", settings: { title: "Dup" } });
    assert.equal(res._status, 409);
    assert.equal(res._json.conflictingSlug, "dup");
  });

  it("422s when the limits-adapter item cap is reached", async () => {
    await createNews({ settings: { title: "One" } });
    itemLimit = 1; // hosted-style finite cap
    const res = await createNews({ settings: { title: "Two" } });
    assert.equal(res._status, 422);
  });

  it("404s a missing item", async () => {
    const res = await call(collectionController.getItem, { params: { collectionType: "news", itemSlug: "nope" } });
    assert.equal(res._status, 404);
  });
});

describe("item mutations", () => {
  it("updates an item (200)", async () => {
    await createNews({ settings: { title: "Edit Me" } });
    const res = await call(collectionController.updateItem, {
      params: { collectionType: "news", itemSlug: "edit-me" },
      body: { settings: { title: "Edited" } },
    });
    assert.equal(res._status, 200);
    assert.equal(res._json.title, "Edited");
  });

  it("404s updating a missing item", async () => {
    const res = await call(collectionController.updateItem, {
      params: { collectionType: "news", itemSlug: "ghost" },
      body: { settings: { title: "x" } },
    });
    assert.equal(res._status, 404);
  });

  // The cap applied to New item and to Create version but not to Duplicate, so
  // whoever pressed the third button had no limit at all.
  it("refuses a duplicate at the item cap, creating nothing", async () => {
    await createNews({ settings: { title: "Only" } });
    const before = (await storage.list(scope, "collections/news")).filter((n) => n.endsWith(".json")).length;
    itemLimit = 1;

    const res = await call(collectionController.duplicateItem, {
      params: { collectionType: "news", itemSlug: "only" },
    });

    assert.equal(res._status, 422);
    assert.equal(res._json.error, "This collection has reached its item limit (1).", "the same words as New item");
    const after = (await storage.list(scope, "collections/news")).filter((n) => n.endsWith(".json")).length;
    assert.equal(after, before, "a refused duplicate writes nothing");
  });

  it("allows a duplicate below the item cap", async () => {
    await createNews({ settings: { title: "Only" } });
    itemLimit = 2;

    const res = await call(collectionController.duplicateItem, {
      params: { collectionType: "news", itemSlug: "only" },
    });

    assert.equal(res._status, 201, JSON.stringify(res._json));
    assert.equal(res._json.slug, "only-copy");
  });

  it("numbers the copies of an item and of its copy, like pages and menus", async () => {
    await createNews({ settings: { title: "Src" } });
    const duplicate = (itemSlug) => call(collectionController.duplicateItem, { params: { collectionType: "news", itemSlug } });

    const first = await duplicate("src");
    assert.equal(first._json.settings.title, "Src (Copy)");
    const ofCopy = await duplicate(first._json.slug);
    assert.equal(ofCopy._status, 201, JSON.stringify(ofCopy._json));
    assert.equal(ofCopy._json.settings.title, "Src (Copy 2)");
    const again = await duplicate("src");
    assert.equal(again._json.settings.title, "Src (Copy 3)");
  });

  it("builds a copy's address from its new title, as pages do", async () => {
    // The original's own address is not its title's, so each copy's can only come from the title.
    await createNews({ slug: "summer", settings: { title: "Big Sale" } });
    const duplicate = async (itemSlug) =>
      (await call(collectionController.duplicateItem, { params: { collectionType: "news", itemSlug } }))._json;

    const first = await duplicate("summer");
    assert.deepEqual([first.title, first.slug], ["Big Sale (Copy)", "big-sale-copy"]);
    const ofCopy = await duplicate(first.slug);
    assert.deepEqual([ofCopy.title, ofCopy.slug], ["Big Sale (Copy 2)", "big-sale-copy-2"]);
    const again = await duplicate("summer");
    assert.deepEqual([again.title, again.slug], ["Big Sale (Copy 3)", "big-sale-copy-3"]);

    // Each is saved under the address it was given.
    for (const copy of [first, ofCopy, again]) {
      const read = await call(collectionController.getItem, {
        params: { collectionType: "news", itemSlug: copy.slug },
      });
      assert.equal(read._json.uuid, copy.uuid);
    }
  });

  it("leaves an item that already has the copy's address alone", async () => {
    await createNews({ settings: { title: "Src" } });
    const taken = await createNews({ slug: "src-copy", settings: { title: "Something else" } });

    const dup = await call(collectionController.duplicateItem, {
      params: { collectionType: "news", itemSlug: "src" },
    });
    assert.equal(dup._json.settings.title, "Src (Copy)");
    assert.equal(dup._json.slug, "src-copy-1");
    const read = await call(collectionController.getItem, {
      params: { collectionType: "news", itemSlug: "src-copy" },
    });
    assert.equal(read._json.uuid, taken._json.uuid);
    assert.equal(read._json.title, "Something else");
  });

  it("builds the address from the original's when the title is in letters an address can't have", async () => {
    await createNews({ slug: "intro", settings: { title: "日本語" } });

    const first = await call(collectionController.duplicateItem, {
      params: { collectionType: "news", itemSlug: "intro" },
    });
    assert.deepEqual([first._json.title, first._json.slug], ["日本語 (Copy)", "intro-copy"]);
    const ofCopy = await call(collectionController.duplicateItem, {
      params: { collectionType: "news", itemSlug: "intro-copy" },
    });
    assert.deepEqual([ofCopy._json.title, ofCopy._json.slug], ["日本語 (Copy 2)", "intro-copy-copy"]);
  });

  it("numbers a copy against the titles of its own collection only", async () => {
    await storage.write(
      scope,
      "collection-types/services/schema.json",
      JSON.stringify({ ...NEWS_SCHEMA, type: "services", slugPrefix: "services" }, null, 2),
    );
    await createNews({ settings: { title: "Src" } });
    for (const title of ["Src (Copy)", "Src (Copy 2)"]) {
      const other = await call(collectionController.createItem, {
        params: { collectionType: "services" },
        body: { settings: { title } },
      });
      assert.equal(other._status, 201, JSON.stringify(other._json));
    }

    const dup = await call(collectionController.duplicateItem, {
      params: { collectionType: "news", itemSlug: "src" },
    });
    assert.equal(dup._status, 201, JSON.stringify(dup._json));
    assert.equal(dup._json.settings.title, "Src (Copy)");
  });

  it("duplicates beside an item whose file can't be read, and still numbers the copy", async () => {
    await createNews({ settings: { title: "Src" } });
    await createNews({ settings: { title: "Src (Copy)" } });
    await storage.write(scope, "collections/news/broken.json", "{ not json");

    const dup = await call(collectionController.duplicateItem, {
      params: { collectionType: "news", itemSlug: "src" },
    });
    assert.equal(dup._status, 201, JSON.stringify(dup._json));
    assert.equal(dup._json.settings.title, "Src (Copy 2)");
  });

  it("duplicates (201), reorders, deletes (200), then 404s re-delete", async () => {
    await createNews({ settings: { title: "Src" } });
    const dup = await call(collectionController.duplicateItem, {
      params: { collectionType: "news", itemSlug: "src" },
    });
    assert.equal(dup._status, 201);
    assert.equal(dup._json.slug, "src-copy");
    // Same suffix as a duplicated page, menu or project.
    assert.equal(dup._json.settings.title, "Src (Copy)");

    const reorder = await call(collectionController.reorderItems, {
      params: { collectionType: "news" },
      body: { order: ["src-copy", "src"] },
    });
    assert.equal(reorder._status, 200);

    const del = await call(collectionController.deleteItem, {
      params: { collectionType: "news", itemSlug: "src" },
    });
    assert.equal(del._status, 200);

    const reDel = await call(collectionController.deleteItem, {
      params: { collectionType: "news", itemSlug: "src" },
    });
    assert.equal(reDel._status, 404);
  });

  it("bulk-deletes with 207 partial (deleted + notFound)", async () => {
    await createNews({ settings: { title: "A" } });
    const res = await call(collectionController.bulkDeleteItems, {
      params: { collectionType: "news" },
      body: { itemSlugs: ["a", "missing"] },
    });
    assert.equal(res._status, 207);
    assert.deepEqual(res._json.deleted, ["a"]);
    assert.deepEqual(res._json.notFound, ["missing"]);
  });

  // Best-effort reference-cleanup: a storage error during cleanup (e.g. a
  // non-ENOENT `list` failure) must not turn an already-committed delete into
  // a 500 — the item is gone either way, so the response must still say so.
  function makeThrowingListStorage() {
    // Delegates everything to the real adapter except `list`, which throws —
    // aliased so the `local/require-scope-arg` lint rule (which pattern-matches
    // the literal `storage` identifier) doesn't misread this pass-through
    // wrapper as an unscoped adapter call.
    const realAdapter = storage;
    return {
      read: (...args) => realAdapter.read(...args),
      write: (...args) => realAdapter.write(...args),
      delete: (...args) => realAdapter.delete(...args),
      exists: (...args) => realAdapter.exists(...args),
      stat: (...args) => realAdapter.stat(...args),
      getProjectBase: (...args) => realAdapter.getProjectBase(...args),
      list: async () => {
        throw Object.assign(new Error("EIO: storage listing failed"), { code: "EIO" });
      },
    };
  }

  it("deleteItem still returns success when reference cleanup throws a non-ENOENT error", async () => {
    await createNews({ settings: { title: "Cleanup Boom" } });
    const res = mockRes();
    await collectionController.deleteItem(
      {
        params: { collectionType: "news", itemSlug: "cleanup-boom" },
        body: {},
        query: {},
        activeProject,
        scope,
        adapters: { storage: makeThrowingListStorage(), limits },
      },
      res,
    );
    // The item IS deleted, so this stays a success — but the sweep could not list
    // the collections it needed to clean, and saying nothing made an unreadable
    // folder look identical to a project with nothing to clean.
    assert.equal(res._status, 200);
    assert.equal(res._json.success, true);
    assert.equal(res._json.slug, "cleanup-boom");
    assert.equal(res._json.warnings[0].code, "REFERENCE_CLEANUP_INCOMPLETE");
  });

  it("bulkDeleteItems still reports deletions when reference cleanup throws a non-ENOENT error", async () => {
    await createNews({ settings: { title: "Bulk Cleanup Boom" } });
    const res = mockRes();
    await collectionController.bulkDeleteItems(
      {
        params: { collectionType: "news" },
        body: { itemSlugs: ["bulk-cleanup-boom"] },
        query: {},
        activeProject,
        scope,
        adapters: { storage: makeThrowingListStorage(), limits },
      },
      res,
    );
    assert.equal(res._status, 200);
    assert.deepEqual(res._json.deleted, ["bulk-cleanup-boom"]);
    assert.equal(res._json.warnings[0].code, "REFERENCE_CLEANUP_INCOMPLETE");
  });
});

describe("items in another language (API)", () => {
  before(() => {
    activeProject.defaultLanguage = "en";
    activeProject.languages = ["el"];
    // Persisted too, not just on the in-memory request object: the language check
    // at each write re-reads the project row, which is what a real removal updates.
    projectRepo.updateProject(activeProject.id, { defaultLanguage: "en", languages: ["el"] });
  });

  after(() => {
    delete activeProject.defaultLanguage;
    delete activeProject.languages;
    projectRepo.updateProject(activeProject.id, { defaultLanguage: "en", languages: [] });
  });

  // Items count physically across every language, the way New item counts them.
  it("counts another language's items against the cap when duplicating", async () => {
    await createNews({ settings: { title: "Only" } });
    const version = await call(collectionController.createItemLanguageVersion, {
      params: { collectionType: "news", itemSlug: "only" },
      body: { targetLanguage: "el" },
    });
    assert.equal(version._status, 201, JSON.stringify(version._json));
    itemLimit = 2; // one English item plus its Greek version

    const res = await call(collectionController.duplicateItem, {
      params: { collectionType: "news", itemSlug: "only" },
    });

    assert.equal(res._status, 422, JSON.stringify(res._json));
  });

  it("creates, lists and reads Greek items in their folder", async () => {
    const en = await createNews({ slug: "story", settings: { title: "Story" } });
    const el = await createNews({ slug: "story", settings: { title: "Istoria" }, language: "el" });
    assert.equal(el._status, 201, JSON.stringify(el._json));
    assert.equal(el._json.language, "el");
    assert.equal(el._json.translationGroupId, el._json.uuid);
    assert.notEqual(el._json.uuid, en._json.uuid);
    assert.equal(await fs.pathExists(path.join(projectBase, "collections", "news", "el", "story.json")), true);

    const list = await call(collectionController.getAllItems, {
      params: { collectionType: "news" },
      query: { language: "el" },
    });
    assert.deepEqual(list._json.map((i) => [i.slug, i.title, i.language]), [["story", "Istoria", "el"]]);

    const read = await call(collectionController.getItem, {
      params: { collectionType: "news", itemSlug: "story" },
      query: { language: "el" },
    });
    assert.equal(read._json.uuid, el._json.uuid);
  });

  it("numbers a copy against the titles of its own language only", async () => {
    await createNews({ slug: "story", settings: { title: "Story" } });
    await createNews({ slug: "story-copy", settings: { title: "Story (Copy)" } });
    await createNews({ slug: "story", settings: { title: "Story" }, language: "el" });

    const el = await call(collectionController.duplicateItem, {
      params: { collectionType: "news", itemSlug: "story" },
      query: { language: "el" },
    });
    assert.equal(el._status, 201, JSON.stringify(el._json));
    assert.equal(el._json.settings.title, "Story (Copy)");

    const en = await call(collectionController.duplicateItem, { params: { collectionType: "news", itemSlug: "story" } });
    assert.equal(en._json.settings.title, "Story (Copy 2)");
  });

  it("refuses a language the project has not enabled", async () => {
    const res = await createNews({ settings: { title: "Bonjour" }, language: "fr" });
    assert.equal(res._status, 400);
    // Named in English for the sentence, not by its bare code.
    assert.equal(res._json.message, "French is not enabled for this project.");
  });

  it("quotes a malformed language as given, since it has no name", async () => {
    const res = await createNews({ settings: { title: "Bonjour" }, language: "not-a-language" });
    assert.equal(res._status, 400);
    assert.equal(res._json.message, 'Language "not-a-language" is not enabled for this project.');
  });

  it("counts the item cap across every language of the collection", async () => {
    itemLimit = 1;
    const en = await createNews({ slug: "only", settings: { title: "Only" } });
    assert.equal(en._status, 201);
    const el = await createNews({ slug: "mono", settings: { title: "Mono" }, language: "el" });
    assert.equal(el._status, 422, "the Greek item is the second item of the collection, not the first of a folder");
  });
});
