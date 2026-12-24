/**
 * An export reads its images, menus and theme settings once and every page uses
 * them. These run whole exports: a page must come out the same whether it was
 * the first to need that data or found it already there.
 *
 * Run with: node --test packages/builder-server/src/tests/exportSharedRenderData.test.js
 */

import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs-extra";
import path from "node:path";

import { createExportHarness } from "./helpers/exportHarness.js";

const PROJECT_ID = "shared-render-data-uuid";
const PROJECT_FOLDER = "shared-render-data-project";

const { getProjectDir, getProjectPagesDir, runExport, latestExportDir, resetExports, seedProjectScaffold, cleanup } =
  await createExportHarness({
    rootPrefix: "widgetizer-shared-render-data",
    projectId: PROJECT_ID,
    projectFolder: PROJECT_FOLDER,
    siteUrl: "https://example.com",
    projectName: "Shared Render Data",
    siteTitle: "Shared Render Data",
    theme: "__shared_render_data_theme__",
  });
const { writeMediaFile } = await import("../controllers/mediaController.js");
const { getDb } = await import("../db/index.js");

const projectDir = getProjectDir(PROJECT_FOLDER);
const write = (rel, content) =>
  fs.outputFile(path.join(projectDir, rel), typeof content === "string" ? content : JSON.stringify(content));
const writePage = (slug, extra = {}) =>
  fs.outputFile(
    path.join(getProjectPagesDir(PROJECT_FOLDER), `${slug}.json`),
    JSON.stringify({ id: slug, uuid: `p-${slug}`, slug, name: slug, seo: {}, widgets: {}, widgetsOrder: [], ...extra }),
  );

async function exportedPages(names) {
  const res = await runExport();
  assert.equal(res._status, 200, JSON.stringify(res._json));
  const dir = latestExportDir();
  return { dir, pages: await Promise.all(names.map((name) => fs.readFile(path.join(dir, `${name}.html`), "utf8"))) };
}

before(seedProjectScaffold);
beforeEach(resetExports);
after(cleanup);

describe("a layout that lists items with their own menu, in a theme with a site-wide menu", () => {
  it("shows the items' menus on every page, even one with no widgets, header or footer", async () => {
    await write("theme.json", {
      settings: { global: { nav: [{ type: "menu", id: "main", label: "Main", value: "main" }] } },
    });
    await write("menus/main.json", {
      id: "main",
      uuid: "menu-main",
      name: "Main",
      items: [{ label: "Home", link: "index.html", items: [] }],
    });
    await write("collection-types/news/schema.json", {
      type: "news",
      schemaVersion: 1,
      displayName: "News",
      displayNamePlural: "News",
      slugPrefix: "news",
      hasItemPages: false,
      settings: [
        { type: "text", id: "title", label: "Title", usedAsTitle: true },
        { type: "menu", id: "related", label: "Related" },
      ],
    });
    await write("collections/news/first.json", {
      id: "first",
      uuid: "item-first",
      slug: "first",
      schemaVersion: 1,
      settings: { title: "First", related: "main" },
    });
    await write(
      "layout.liquid",
      `<!DOCTYPE html><html><head><title>x</title></head><body>
{% assign news = 'news' | collection %}{% for item in news %}<p>{{ item.settings.title }}: {% for link in item.settings.related.items %}[{{ link.label }}]{% endfor %}</p>{% endfor %}
{{ main_content | raw }}</body></html>`,
    );
    await writePage("index");
    await writePage("about");
    await writePage("contact");

    const { pages } = await exportedPages(["index", "about", "contact"]);
    for (const html of pages) assert.match(html, /First: \[Home\]/);
  });
});

describe("an export whose first read of the image list fails", () => {
  it("holds every image its pages name", async () => {
    for (const name of ["hero.jpg", "hero-large.jpg"]) await write(`uploads/images/${name}`, name);
    await writeMediaFile(PROJECT_ID, {
      files: [
        {
          id: "img-hero",
          filename: "hero.jpg",
          path: "/uploads/images/hero.jpg",
          type: "image/jpeg",
          width: 3000,
          height: 1500,
          usedIn: ["page:index"],
          sizes: { large: { path: "/uploads/images/hero-large.jpg", width: 1920, height: 960 } },
        },
      ],
    });
    await write("widgets/raw-image/schema.json", {
      type: "raw-image",
      displayName: "Raw image",
      settings: [{ type: "image", id: "src", label: "Image" }],
    });
    await write("widgets/raw-image/widget.liquid", `<img src="{{ widget.settings.src }}" alt="">`);
    await writePage("index", {
      widgets: { w1: { type: "raw-image", settings: { src: "/uploads/images/hero.jpg" } } },
      widgetsOrder: ["w1"],
    });

    // The database answers again after one failure, as it would after a brief lock.
    const db = getDb();
    const realPrepare = db.prepare.bind(db);
    let failures = 0;
    db.prepare = (sql) => {
      if (failures === 0 && /FROM media_files WHERE project_id = \? ORDER BY/.test(sql)) {
        failures += 1;
        throw new Error("database is locked");
      }
      return realPrepare(sql);
    };
    let result;
    try {
      result = await exportedPages(["index"]);
    } finally {
      delete db.prepare;
    }

    assert.equal(failures, 1, "one read failed");
    const named = [...new Set(result.pages[0].match(/assets\/images\/[\w.-]+/g))];
    assert.ok(named.length > 0, result.pages[0]);
    for (const file of named) assert.ok(await fs.pathExists(path.join(result.dir, file)), `${file} is in the export`);
  });
});
