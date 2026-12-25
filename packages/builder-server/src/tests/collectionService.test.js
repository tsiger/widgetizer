/**
 * collectionService test suite (scope-first rewrite).
 *
 * Exercises the rewritten collectionService against a REAL LocalStorageAdapter
 * over an isolated tmp data root + scope — the same adapter + scope pattern the
 * controllers use in production (mirrors pages.test.js). This verifies the
 * fs→storage-adapter migration end to end: schema discovery, item CRUD, slug
 * rename/conflict, ordering, duplicate/bulk-delete, archived-field discard, the
 * pure normalize/build/SEO helpers, the render-time gate, AND tenant isolation
 * (SLUG_RE guards + adapter confinement reject traversal before any path use).
 *
 * Run with: node --test packages/builder-server/src/tests/collectionService.test.js
 */

import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs-extra";
import path from "node:path";
import os from "node:os";

const TEST_ROOT = path.join(os.tmpdir(), `widgetizer-collections-test-${Date.now()}`);
const TEST_DATA_DIR = path.join(TEST_ROOT, "data");

process.env.DATA_ROOT = TEST_DATA_DIR;
process.env.THEMES_ROOT = path.join(TEST_ROOT, "themes");
process.env.NODE_ENV = "test";

const { LocalStorageAdapter } = await import("@widgetizer/adapters-local");
const svc = await import("../services/collectionService.js");

const PROJECT_ID = "collections-test-project-uuid";
const PROJECT_FOLDER = "collections-test-project";

const storage = new LocalStorageAdapter({ dataRoot: TEST_DATA_DIR });
const scope = {
  actor: { id: "default", kind: "local" },
  projectId: PROJECT_ID,
  folderName: PROJECT_FOLDER,
};
const projectBase = path.join(TEST_DATA_DIR, "projects", PROJECT_FOLDER);

// A realistic collection type: title (required), richtext body, a usedAsDate
// field, an image, and a link — covers required validation, date sorting, and
// the render-time link gate.
const NEWS_SCHEMA = {
  type: "news",
  schemaVersion: 1,
  hasItemPages: true,
  slugPrefix: "news",
  defaultSort: "manual",
  settings: [
    { id: "title", type: "text", usedAsTitle: true, required: true },
    { id: "body", type: "richtext" },
    { id: "published", type: "date", usedAsDate: true },
    { id: "hero", type: "image" },
    { id: "cta", type: "link" },
  ],
};

async function seedSchema(folder, schema) {
  await storage.write(scope, `collection-types/${folder}/schema.json`, JSON.stringify(schema, null, 2));
}

/** Wipe collection-types/ and collections/ between tests for isolation. */
async function resetCollections() {
  await fs.remove(path.join(projectBase, "collection-types"));
  await fs.remove(path.join(projectBase, "collections"));
}

before(async () => {
  await fs.ensureDir(projectBase);
});

after(async () => {
  await fs.remove(TEST_ROOT);
});

beforeEach(async () => {
  await resetCollections();
  await seedSchema("news", NEWS_SCHEMA);
});

/** Build + write a news item, returning the persisted record. */
async function createItem(input) {
  const schema = await svc.getCollectionSchema(storage, scope, "news");
  const { item, previousSlug } = svc.buildCollectionItemData(schema, input, null);
  await svc.writeCollectionItem(storage, scope, "news", item, previousSlug);
  return item;
}

// ---------------------------------------------------------------------------
// Pure schema validation
// ---------------------------------------------------------------------------

describe("validateCollectionSchema (pure)", () => {
  it("accepts a well-formed schema and normalizes defaults", () => {
    const { valid, normalized } = svc.validateCollectionSchema(NEWS_SCHEMA, "news");
    assert.equal(valid, true);
    assert.equal(normalized.slugPrefix, "news");
    assert.equal(normalized.defaultSort, "manual");
  });

  it("still loads a schema whose names or labels aren't text, under its type", () => {
    const both = { en: "News", el: "Νέα" };
    const settings = [{ ...NEWS_SCHEMA.settings[0], label: both }, ...NEWS_SCHEMA.settings.slice(1)];
    const { valid, normalized } = svc.validateCollectionSchema(
      { ...NEWS_SCHEMA, displayName: both, displayNamePlural: both, settings },
      "news",
    );
    assert.equal(valid, true);
    assert.equal(normalized.displayName, "news");
    assert.equal(normalized.displayNamePlural, undefined);
    assert.deepEqual(normalized.settings, NEWS_SCHEMA.settings);
  });

  it("names a collection that has only a plural by its plural", () => {
    const { normalized } = svc.validateCollectionSchema({ ...NEWS_SCHEMA, displayNamePlural: "Stories" }, "news");
    assert.equal(normalized.displayName, "Stories");
    assert.equal(normalized.displayNamePlural, "Stories");
  });

  it("rejects a type that does not match its folder name", () => {
    const { valid, errors } = svc.validateCollectionSchema(NEWS_SCHEMA, "events");
    assert.equal(valid, false);
    assert.ok(errors.some((e) => e.includes("must match its folder name")));
  });

  it("requires exactly one usedAsTitle on a text setting", () => {
    const bad = { ...NEWS_SCHEMA, settings: [{ id: "x", type: "richtext", usedAsTitle: true }] };
    const { valid, errors } = svc.validateCollectionSchema(bad, "news");
    assert.equal(valid, false);
    assert.ok(errors.some((e) => e.includes("usedAsTitle")));
  });

  it("allows at most one usedAsImage, on an image setting", () => {
    const withImage = (settings) => ({ ...NEWS_SCHEMA, settings: [{ id: "title", type: "text", usedAsTitle: true }, ...settings] });
    assert.equal(svc.validateCollectionSchema(withImage([{ id: "hero", type: "image", usedAsImage: true }]), "news").valid, true);
    for (const settings of [
      [{ id: "body", type: "richtext", usedAsImage: true }],
      [{ id: "a", type: "image", usedAsImage: true }, { id: "b", type: "image", usedAsImage: true }],
    ]) {
      const { valid, errors } = svc.validateCollectionSchema(withImage(settings), "news");
      assert.equal(valid, false);
      assert.ok(errors.some((e) => e.includes("usedAsImage")));
    }
  });

  it("rejects v1-disallowed setting keys (repeater/blocks/multiple)", () => {
    const bad = {
      ...NEWS_SCHEMA,
      settings: [{ id: "title", type: "text", usedAsTitle: true }, { id: "r", type: "text", repeater: true }],
    };
    const { valid, errors } = svc.validateCollectionSchema(bad, "news");
    assert.equal(valid, false);
    assert.ok(errors.some((e) => e.includes("repeater")));
  });

  it("rejects a reserved slugPrefix when hasItemPages", () => {
    const { valid, errors } = svc.validateCollectionSchema({ ...NEWS_SCHEMA, slugPrefix: "assets" }, "news");
    assert.equal(valid, false);
    assert.ok(errors.some((e) => e.includes("reserved")));
  });

  it("still accepts page as a slugPrefix, which existing collections may use", () => {
    assert.equal(svc.validateCollectionSchema({ ...NEWS_SCHEMA, slugPrefix: "page" }, "news").valid, true);
  });

  it("accepts a structuredData block and keeps it on the normalized schema", () => {
    const block = { type: "BlogPosting", headline: "title", datePublished: "published", image: "hero", articleBody: "body" };
    const { valid, errors, normalized } = svc.validateCollectionSchema({ ...NEWS_SCHEMA, structuredData: block }, "news");
    assert.deepEqual(errors, []);
    assert.equal(valid, true);
    assert.deepEqual(normalized.structuredData, block);
  });

  it("refuses a structuredData block that maps a missing field or an unsupported type", () => {
    const missing = svc.validateCollectionSchema(
      { ...NEWS_SCHEMA, structuredData: { type: "BlogPosting", headline: "title", image: "cover" } },
      "news",
    );
    assert.equal(missing.valid, false);
    assert.ok(missing.errors.some((e) => e.includes('"cover", which is not a setting')), missing.errors.join("\n"));

    const unsupported = svc.validateCollectionSchema({ ...NEWS_SCHEMA, structuredData: { type: "Recipe" } }, "news");
    assert.equal(unsupported.valid, false);
    assert.ok(unsupported.errors.some((e) => e.includes("must be one of: BlogPosting")));
  });

  it("refuses a non-string structuredData type without throwing", () => {
    for (const type of [["BlogPosting"], { toString: null }]) {
      const { valid, errors } = svc.validateCollectionSchema(
        { ...NEWS_SCHEMA, structuredData: { type, headline: "title" } },
        "news",
      );
      assert.equal(valid, false);
      assert.ok(errors.some((e) => e.includes("must be one of: BlogPosting")), errors.join("\n"));
    }
  });

  it("accepts the News schema Arch ships, and its 0.9.10 update copy matches it", async () => {
    const repoRoot = new URL("../../../../", import.meta.url);
    const base = await fs.readJson(new URL("themes/arch/collection-types/news/schema.json", repoRoot));
    const update = await fs.readJson(new URL("themes/arch/updates/0.9.10/collection-types/news/schema.json", repoRoot));
    const { valid, errors } = svc.validateCollectionSchema(base, "news");
    assert.deepEqual(errors, []);
    assert.equal(valid, true);
    assert.equal(base.structuredData.type, "BlogPosting");
    assert.deepEqual(update, base);
  });
});

// ---------------------------------------------------------------------------
// Schema discovery over storage
// ---------------------------------------------------------------------------

describe("listCollectionSchemas / getCollectionSchema", () => {
  it("discovers a seeded collection type via the storage adapter", async () => {
    const schemas = await svc.listCollectionSchemas(storage, scope);
    assert.equal(schemas.length, 1);
    assert.equal(schemas[0].type, "news");
  });

  it("skips an invalid schema instead of throwing", async () => {
    await seedSchema("broken", { type: "broken", settings: "not-an-array" });
    const schemas = await svc.listCollectionSchemas(storage, scope);
    assert.deepEqual(
      schemas.map((s) => s.type),
      ["news"],
    );
  });

  it("skips collections sharing a slugPrefix (no deterministic winner)", async () => {
    await seedSchema("press", { ...NEWS_SCHEMA, type: "press", slugPrefix: "news" });
    const schemas = await svc.listCollectionSchemas(storage, scope);
    assert.equal(schemas.length, 0);
  });

  it("returns null for an unknown collection type", async () => {
    assert.equal(await svc.getCollectionSchema(storage, scope, "nope"), null);
  });
});

// ---------------------------------------------------------------------------
// Item create / read / list
// ---------------------------------------------------------------------------

describe("listing order when sort keys tie", () => {
  it("orders exact ties by uuid, whatever order storage lists the files in", async () => {
    const created = "2026-03-01T00:00:00.000Z";
    const tied = [
      ["tie-zeta", "u-tie-1"],
      ["tie-alpha", "u-tie-3"],
      ["tie-mid", "u-tie-2"],
    ];
    for (const [slug, uuid] of tied) {
      await storage.write(
        scope,
        `collections/news/${slug}.json`,
        JSON.stringify({ id: slug, uuid, slug, schemaVersion: 1, created, updated: created, settings: { title: "Same" } }),
      );
    }
    for (const sort of ["created_desc", "created_asc", "title_asc", "title_desc", "manual"]) {
      const items = (await svc.listCollectionItems(storage, scope, "news", { sort })).filter((item) =>
        item.slug.startsWith("tie-"),
      );
      assert.deepEqual(
        items.map((item) => item.uuid),
        ["u-tie-1", "u-tie-2", "u-tie-3"],
        sort,
      );
    }
    for (const [slug] of tied) await storage.delete(scope, `collections/news/${slug}.json`);
  });
});

describe("create + read items", () => {
  it("creates an item, derives the slug from the title, and reads it back", async () => {
    const item = await createItem({ settings: { title: "Hello World", body: "<p>hi</p>" } });
    assert.equal(item.slug, "hello-world");
    assert.ok(item.uuid);

    const read = await svc.readCollectionItem(storage, scope, "news", "hello-world");
    assert.equal(read.title, "Hello World");
    assert.equal(read.invalid, false);
    // hasItemPages → page-shaped seo present
    assert.equal(read.seo.og_type, "article");
  });

  it("rejects an item missing a required field", async () => {
    const schema = await svc.getCollectionSchema(storage, scope, "news");
    assert.throws(
      () => svc.buildCollectionItemData(schema, { settings: { body: "<p>no title</p>" } }, null),
      (e) => e.code === "VALIDATION",
    );
  });

  it("409s (SlugConflict) creating onto an existing slug", async () => {
    await createItem({ settings: { title: "Dup" } });
    const schema = await svc.getCollectionSchema(storage, scope, "news");
    const { item } = svc.buildCollectionItemData(schema, { slug: "dup", settings: { title: "Dup" } }, null);
    await assert.rejects(
      () => svc.writeCollectionItem(storage, scope, "news", item, null),
      (e) => e.code === "SLUG_CONFLICT",
    );
  });

  it("accepts a video field and keeps its upload path through save and reload", async () => {
    const schema = {
      ...NEWS_SCHEMA,
      settings: [...NEWS_SCHEMA.settings, { id: "clip", type: "video", required: true }],
    };
    assert.equal(svc.validateCollectionSchema(schema, "news").valid, true);
    await seedSchema("news", schema);

    const item = await createItem({ settings: { title: "Launch", clip: "/uploads/files/launch.mp4" } });
    const raw = await svc.readRawCollectionItem(storage, scope, "news", item.slug);
    assert.equal(raw.settings.clip, "/uploads/files/launch.mp4");
    assert.equal((await svc.readCollectionItem(storage, scope, "news", item.slug)).invalid, false);

    const saved = await svc.getCollectionSchema(storage, scope, "news");
    for (const clip of ["", "/uploads/files/brochure.pdf", "https://cdn.example/launch.mp4"]) {
      assert.throws(
        () => svc.buildCollectionItemData(saved, { settings: { title: "No clip", clip } }, null),
        (e) => e.code === "VALIDATION" && e.validationErrors.some((v) => v.fieldId === "clip"),
        JSON.stringify(clip),
      );
    }
  });

  it("returns null reading a missing item", async () => {
    assert.equal(await svc.readCollectionItem(storage, scope, "news", "ghost"), null);
  });

  // CollectionValidationError's message is the fixed "Collection item validation failed";
  // the per-field detail lives on `err.validationErrors` — assert on that, never on the message.
  const reserved = (err) => {
    assert.equal(err.name, "CollectionValidationError");
    assert.deepEqual(err.validationErrors, [{ fieldId: "slug", reason: "reserved slug" }]);
    return true;
  };

  it("refuses index and page as item slugs on create", async () => {
    await assert.rejects(() => createItem({ slug: "index", settings: { title: "Idx" } }), reserved);
    // A title that slugifies to the reserved name is refused the same way.
    await assert.rejects(() => createItem({ settings: { title: "Index" } }), reserved);
    await assert.rejects(() => createItem({ slug: "page", settings: { title: "P" } }), reserved);
    await assert.rejects(() => createItem({ settings: { title: "Page" } }), reserved);
    // "home" is only special for pages (the site root); as an item slug it is ordinary.
    const home = await createItem({ slug: "home", settings: { title: "H" } });
    assert.equal(home.slug, "home");
  });

  it("refuses renaming an item onto a reserved slug, but still saves an existing reserved-slug item in place", async () => {
    await createItem({ slug: "a", settings: { title: "A" } });
    const a = await svc.readRawCollectionItem(storage, scope, "news", "a");
    assert.throws(() => svc.buildCollectionItemData(NEWS_SCHEMA, { slug: "index", settings: { title: "A" } }, a), reserved);
    // A pre-existing item named "index" (written before the rule): an in-place update keeps working.
    const legacy = { ...a, slug: "index" };
    const out = svc.buildCollectionItemData(NEWS_SCHEMA, { slug: "index", settings: { title: "A2" } }, legacy);
    assert.equal(out.item.slug, "index");
    // Renaming that legacy item away from "index" is allowed (the rule only guards the destination slug).
    const renamed = svc.buildCollectionItemData(NEWS_SCHEMA, { slug: "home", settings: { title: "A2" } }, legacy);
    assert.equal(renamed.item.slug, "home");
  });
});

// ---------------------------------------------------------------------------
// Ordering, rename, duplicate, delete
// ---------------------------------------------------------------------------

describe("ordering + mutations", () => {
  it("applies manual _order.json then created-desc for the remainder", async () => {
    await createItem({ settings: { title: "First" } });
    await createItem({ settings: { title: "Second" } });
    await createItem({ settings: { title: "Third" } });
    await svc.reorderCollectionItems(storage, scope, "news", ["third", "first"]);

    const items = await svc.listCollectionItems(storage, scope, "news", { sort: "manual" });
    assert.deepEqual(items.slice(0, 2).map((i) => i.slug), ["third", "first"]);
    // "second" (unlisted) trails the manual entries
    assert.ok(items.map((i) => i.slug).includes("second"));
  });

  it("sorts by usedAsDate descending, undated last", async () => {
    await createItem({ settings: { title: "Old", published: "2020-01-01" } });
    await createItem({ settings: { title: "New", published: "2026-01-01" } });
    await createItem({ settings: { title: "Undated" } });
    const items = await svc.listCollectionItems(storage, scope, "news", { sort: "date_desc" });
    assert.deepEqual(items.map((i) => i.slug), ["new", "old", "undated"]);
  });

  it("renames an item (same uuid), removing the old file and remapping order", async () => {
    const created = await createItem({ settings: { title: "Rename Me" } });
    await svc.reorderCollectionItems(storage, scope, "news", ["rename-me"]);

    const schema = await svc.getCollectionSchema(storage, scope, "news");
    const existing = await svc.readRawCollectionItem(storage, scope, "news", "rename-me");
    const { item, previousSlug } = svc.buildCollectionItemData(
      schema,
      { slug: "renamed", settings: { title: "Rename Me" } },
      existing,
    );
    assert.equal(previousSlug, "rename-me");
    await svc.writeCollectionItem(storage, scope, "news", item, previousSlug);

    assert.equal(item.uuid, created.uuid); // uuid preserved across rename
    assert.equal(await svc.readCollectionItem(storage, scope, "news", "rename-me"), null);
    assert.ok(await svc.readCollectionItem(storage, scope, "news", "renamed"));

    const items = await svc.listCollectionItems(storage, scope, "news", { sort: "manual" });
    assert.equal(items[0].slug, "renamed"); // order entry remapped
  });

  it("duplicates an item with a fresh uuid, copy-suffixed slug, inserted after source", async () => {
    await createItem({ settings: { title: "Source" } });
    const dupe = await svc.duplicateCollectionItem(storage, scope, "news", "source");
    assert.equal(dupe.slug, "source-copy");
    assert.notEqual(dupe.uuid, (await svc.readCollectionItem(storage, scope, "news", "source")).uuid);
  });

  it("deletes an item and prunes it from order", async () => {
    await createItem({ settings: { title: "Doomed" } });
    await svc.reorderCollectionItems(storage, scope, "news", ["doomed"]);
    const res = await svc.deleteCollectionItem(storage, scope, "news", "doomed");
    assert.equal(res.deleted, true);
    assert.equal(await svc.readCollectionItem(storage, scope, "news", "doomed"), null);
    // order pruned (stale slug whose file is gone)
    const orderBuf = await storage.read(scope, "collections/news/_order.json");
    assert.deepEqual(JSON.parse(orderBuf.toString()).order, []);
  });

  it("bulk-deletes with partial reporting (deleted / notFound / invalid slug)", async () => {
    await createItem({ settings: { title: "A" } });
    await createItem({ settings: { title: "B" } });
    const res = await svc.bulkDeleteCollectionItems(storage, scope, "news", ["a", "missing", "../evil"]);
    assert.deepEqual(res.deleted, ["a"]);
    assert.deepEqual(res.notFound, ["missing"]);
    assert.equal(res.errors.length, 1);
    assert.equal(res.errors[0].slug, "../evil");
  });

  it("discards archived (out-of-schema) settings while preserving uuid/created", async () => {
    const created = await createItem({ settings: { title: "Keep" } });
    // Inject an orphan field directly on disk, then discard it.
    const raw = await svc.readRawCollectionItem(storage, scope, "news", "keep");
    raw.settings.legacyField = "orphan";
    await storage.write(scope, "collections/news/keep.json", JSON.stringify(raw, null, 2));

    const result = await svc.discardArchivedCollectionItem(storage, scope, "news", "keep");
    assert.equal(Object.keys(result._archived).length, 0);
    assert.equal(result.uuid, created.uuid);
    const after = await svc.readRawCollectionItem(storage, scope, "news", "keep");
    assert.equal("legacyField" in after.settings, false);
  });
});

// ---------------------------------------------------------------------------
// Normalize / archived / render-time helpers (pure)
// ---------------------------------------------------------------------------

describe("normalize + render helpers (pure)", () => {
  it("normalizeCollectionItem separates unknown fields into _archived", () => {
    const normalized = svc.normalizeCollectionItem(
      { slug: "x", uuid: "u", settings: { title: "T", ghost: "boo" } },
      NEWS_SCHEMA,
    );
    assert.equal(normalized._archived.ghost, "boo");
    assert.equal("ghost" in normalized.settings, false);
    assert.equal(normalized.title, "T");
  });

  it("prepareCollectionItemForRender resolves a dead page link to empty", async () => {
    const item = { slug: "p", settings: { title: "T", cta: { href: "old.html", pageUuid: "missing" } } };
    const out = await svc.prepareCollectionItemForRender(item, NEWS_SCHEMA, new Map(), "");
    assert.equal(out.settings.cta.href, ""); // deleted page → cleared
  });

  it("prepareCollectionItemForRender depth-prefixes a resolved page link", async () => {
    const pages = new Map([["pg", { slug: "about" }]]);
    const item = { slug: "p", settings: { title: "T", cta: { href: "", pageUuid: "pg" } } };
    const out = await svc.prepareCollectionItemForRender(item, NEWS_SCHEMA, pages, "../");
    assert.equal(out.settings.cta.href, "../about.html");
  });

  it("prepareCollectionItemForRender emits extensionless page and item links when menuDeps.cleanUrls is on", async () => {
    const pages = new Map([["p1", { slug: "about" }], ["ph", { slug: "index" }]]);
    const itemsByUuid = new Map([["i1", { slugPrefix: "news", slug: "beta" }]]);
    const item = {
      id: "a",
      slug: "a",
      settings: {
        title: "A",
        cta: { pageUuid: "p1", href: "x.html", text: "A", target: "_self" },
        home: { pageUuid: "ph", href: "index.html", text: "H", target: "_self" },
        other: { collectionItemUuid: "i1", href: "y.html", text: "B", target: "_self" },
        typed: { href: "contact.html", text: "T", target: "_self" },
      },
    };
    const schema = {
      ...NEWS_SCHEMA,
      settings: [...NEWS_SCHEMA.settings, { type: "link", id: "home" }, { type: "link", id: "other" }, { type: "link", id: "typed" }],
    };
    const out = await svc.prepareCollectionItemForRender(item, schema, pages, "../", {
      menuMaps: null,
      collectionItemsByUuid: itemsByUuid,
      cleanUrls: true,
    });
    assert.equal(out.settings.cta.href, "../about");
    assert.equal(out.settings.home.href, "../");
    assert.equal(out.settings.other.href, "../news/beta");
    assert.equal(out.settings.typed.href, "../contact.html");
  });

  it("prepareCollectionItemForRender keeps .html when menuDeps.cleanUrls is absent", async () => {
    const pages = new Map([["p1", { slug: "about" }]]);
    const item = { id: "a", slug: "a", settings: { title: "A", cta: { pageUuid: "p1", href: "x.html", text: "A", target: "_self" } } };
    const out = await svc.prepareCollectionItemForRender(item, NEWS_SCHEMA, pages, "", {
      menuMaps: null,
      collectionItemsByUuid: new Map(),
    });
    assert.equal(out.settings.cta.href, "about.html");
  });

  it("buildCollectionItemPageData yields a page-shaped object with nested slug", () => {
    const page = svc.buildCollectionItemPageData(
      NEWS_SCHEMA,
      { slug: "hello", uuid: "u", settings: { title: "Hello" }, seo: {} },
      "https://example.com",
    );
    assert.equal(page.slug, "news/hello");
    assert.equal(page.name, "Hello");
    assert.equal(page.seo.canonical_url, "https://example.com/news/hello.html");
  });

  it("buildCollectionItemPageData drops the canonical .html extension with cleanUrls", () => {
    const page = svc.buildCollectionItemPageData(
      NEWS_SCHEMA,
      { slug: "hello", uuid: "u", settings: { title: "Hello" }, seo: {} },
      "https://example.com",
      true,
    );
    assert.equal(page.seo.canonical_url, "https://example.com/news/hello");
  });

  // The item canonical shares the Site URL base helper with page canonicals, the
  // sitemap and robots, so a subfolder Site URL survives here too — in either
  // trailing-slash form.
  const item = { slug: "hello", uuid: "u", settings: { title: "Hello" }, seo: {} };

  it("buildCollectionItemPageData keeps a subfolder Site URL", () => {
    for (const siteUrl of ["https://example.com/repo", "https://example.com/repo/"]) {
      assert.equal(
        svc.buildCollectionItemPageData(NEWS_SCHEMA, item, siteUrl).seo.canonical_url,
        "https://example.com/repo/news/hello.html",
      );
      assert.equal(
        svc.buildCollectionItemPageData(NEWS_SCHEMA, item, siteUrl, true).seo.canonical_url,
        "https://example.com/repo/news/hello",
      );
    }
  });

  it("buildCollectionItemPageData omits the canonical when the Site URL is unusable", () => {
    for (const siteUrl of ["", "not-a-url", "https://example.com/?utm=x", "https://example.com/#top"]) {
      assert.equal(svc.buildCollectionItemPageData(NEWS_SCHEMA, item, siteUrl).seo.canonical_url, "");
    }
  });

  const IMAGE_SCHEMA = {
    ...NEWS_SCHEMA,
    settings: NEWS_SCHEMA.settings.map((s) => (s.id === "hero" ? { ...s, usedAsImage: true } : s)),
  };
  const withHero = { ...item, settings: { title: "Hello", hero: "/uploads/images/hero.jpg" } };

  it("buildCollectionItemPageData falls back to the usedAsImage field for og_image", () => {
    const page = svc.buildCollectionItemPageData(IMAGE_SCHEMA, withHero, "https://example.com");
    assert.equal(page.seo.og_image, "/uploads/images/hero.jpg");
  });

  it("buildCollectionItemPageData keeps the item's own og_image over the usedAsImage field", () => {
    const page = svc.buildCollectionItemPageData(
      IMAGE_SCHEMA,
      { ...withHero, seo: { og_image: "/uploads/images/social.jpg" } },
      "https://example.com",
    );
    assert.equal(page.seo.og_image, "/uploads/images/social.jpg");
  });

  it("buildCollectionItemPageData leaves og_image empty without a usedAsImage field", () => {
    assert.equal(svc.buildCollectionItemPageData(NEWS_SCHEMA, withHero, "https://example.com").seo.og_image, "");
    assert.equal(svc.buildCollectionItemPageData(IMAGE_SCHEMA, item, "https://example.com").seo.og_image, "");
  });

  it("buildCollectionItemPageData lets an explicit item canonical win", () => {
    const page = svc.buildCollectionItemPageData(
      NEWS_SCHEMA,
      { ...item, seo: { canonical_url: "https://other.example.net/custom" } },
      "https://example.com/repo/",
    );
    assert.equal(page.seo.canonical_url, "https://other.example.net/custom");
  });
});

// ---------------------------------------------------------------------------
// Tenant isolation / path traversal
// ---------------------------------------------------------------------------

describe("tenant isolation (SLUG_RE guards + adapter confinement)", () => {
  it("rejects a traversal collectionType on reads (returns empty, no escape)", async () => {
    assert.equal(await svc.getCollectionSchema(storage, scope, "../../etc"), null);
    assert.deepEqual(await svc.listCollectionItems(storage, scope, "../../etc", {}), []);
    assert.equal(await svc.readCollectionItem(storage, scope, "../../etc", "passwd"), null);
    assert.equal(await svc.loadCollectionTemplate(storage, scope, "..%2f.."), null);
  });

  it("rejects a traversal itemSlug on reads", async () => {
    assert.equal(await svc.readRawCollectionItem(storage, scope, "news", "../../../etc/passwd"), null);
    assert.equal(await svc.readCollectionItem(storage, scope, "news", "../../secret"), null);
  });

  it("throws on a write with a traversal slug, writing nothing outside the project", async () => {
    await assert.rejects(
      () => svc.writeCollectionItem(storage, scope, "news", { slug: "../../escape", uuid: "u", settings: {} }, null),
      (e) => e.code === "VALIDATION",
    );
    // Nothing leaked above the project base.
    assert.equal(await fs.pathExists(path.join(TEST_DATA_DIR, "projects", "escape.json")), false);
  });

  it("throws on a write with a traversal collectionType", async () => {
    await assert.rejects(
      () => svc.writeCollectionItem(storage, scope, "../../evil", { slug: "x", uuid: "u", settings: {} }, null),
      (e) => e.code === "VALIDATION",
    );
  });
});

describe("items in another language", () => {
  const EL = { language: "el", defaultLanguage: "en" };
  const elDir = path.join(projectBase, "collections", "news", "el");

  async function createIn(lang, input) {
    const schema = await svc.getCollectionSchema(storage, scope, "news");
    const { item, previousSlug } = svc.buildCollectionItemData(schema, input, null);
    await svc.writeCollectionItem(storage, scope, "news", item, previousSlug, lang);
    return item;
  }

  it("nests the language under the type, with its own order file, and the same slug per language", async () => {
    const en = await createIn(undefined, { slug: "story", settings: { title: "Story" } });
    const el = await createIn(EL, { slug: "story", settings: { title: "Istoria" } });
    assert.notEqual(en.uuid, el.uuid);
    assert.equal(await fs.pathExists(path.join(elDir, "story.json")), true);
    assert.equal("language" in (await fs.readJson(path.join(elDir, "story.json"))), false);

    await svc.reorderCollectionItems(storage, scope, "news", ["story"], EL);
    assert.deepEqual((await fs.readJson(path.join(elDir, "_order.json"))).order, ["story"]);
    assert.equal(await fs.pathExists(path.join(projectBase, "collections", "news", "_order.json")), false);
  });

  it("lists and reads per language, stamping the resolved language and translation group", async () => {
    await createIn(undefined, { slug: "a", settings: { title: "A" } });
    const el = await createIn(EL, { slug: "b", settings: { title: "B" } });

    const root = await svc.listCollectionItems(storage, scope, "news");
    assert.deepEqual(root.map((i) => [i.slug, i.language]), [["a", "en"]]);
    const greek = await svc.listCollectionItems(storage, scope, "news", {}, EL);
    assert.deepEqual(greek.map((i) => [i.slug, i.language]), [["b", "el"]]);
    assert.equal(greek[0].translationGroupId, el.uuid);

    assert.equal(await svc.readCollectionItem(storage, scope, "news", "b"), null);
    const read = await svc.readCollectionItem(storage, scope, "news", "b", EL);
    assert.equal(read.language, "el");
    assert.equal((await svc.readRawCollectionItem(storage, scope, "news", "b", EL)).uuid, el.uuid);
  });

  it("renames, duplicates and deletes inside the language folder", async () => {
    const el = await createIn(EL, { slug: "b", settings: { title: "B" } });
    const schema = await svc.getCollectionSchema(storage, scope, "news");
    const raw = await svc.readRawCollectionItem(storage, scope, "news", "b", EL);
    const { item, previousSlug } = svc.buildCollectionItemData(schema, { slug: "c", settings: { title: "C" } }, raw);
    await svc.writeCollectionItem(storage, scope, "news", item, previousSlug, EL);
    assert.equal(item.translationGroupId, el.uuid);
    assert.equal(await fs.pathExists(path.join(elDir, "b.json")), false);
    assert.equal(await fs.pathExists(path.join(elDir, "c.json")), true);

    const copy = await svc.duplicateCollectionItem(storage, scope, "news", "c", EL);
    assert.equal(copy.translationGroupId, copy.uuid);
    assert.equal(await fs.pathExists(path.join(elDir, `${copy.slug}.json`)), true);
    assert.deepEqual((await fs.readJson(path.join(elDir, "_order.json"))).order, [copy.slug]);

    const res = await svc.bulkDeleteCollectionItems(storage, scope, "news", ["c", copy.slug], EL);
    assert.deepEqual(res.deleted, ["c", copy.slug]);
    assert.deepEqual((await fs.readJson(path.join(elDir, "_order.json"))).order, []);
  });

  it("reads each language separately through the collection reader", async () => {
    await createIn(undefined, { slug: "a", settings: { title: "A" } });
    await createIn(EL, { slug: "b", settings: { title: "B" } });
    const reader = svc.createCollectionReader({ storage, scope, snapshot: new Map() });
    assert.deepEqual((await reader.sorted("news")).map((i) => i.slug), ["a"]);
    assert.deepEqual((await reader.sorted("news", {}, EL)).map((i) => i.slug), ["b"]);
  });
});
