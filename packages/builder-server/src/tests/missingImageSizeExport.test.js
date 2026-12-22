/**
 * A widget that asks for an image size the picture has no copy of (turned off
 * when it was uploaded, or added to the theme later) names a file the export
 * holds: the `large` copy, or the original when there is no `large` one.
 *
 * Run with: node --test packages/builder-server/src/tests/missingImageSizeExport.test.js
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "fs-extra";
import path from "node:path";

import { createExportHarness } from "./helpers/exportHarness.js";

const PROJECT_ID = "missing-size-uuid";
const PROJECT_FOLDER = "missing-size-project";

const { getProjectDir, getProjectPagesDir, runExport, latestExportDir, seedProjectScaffold, cleanup } =
  await createExportHarness({
    rootPrefix: "widgetizer-missing-size",
    projectId: PROJECT_ID,
    projectFolder: PROJECT_FOLDER,
    siteUrl: "https://example.com",
    projectName: "Missing Size",
    siteTitle: "Missing Size",
    theme: "__missing_size_theme__",
  });
const { writeMediaFile } = await import("../controllers/mediaController.js");

let dir;
let html;

before(async () => {
  await seedProjectScaffold();
  const projectDir = getProjectDir(PROJECT_FOLDER);

  const images = path.join(projectDir, "uploads", "images");
  for (const name of ["hero.jpg", "hero-medium.jpg", "hero-large.jpg", "mid.jpg", "mid-medium.jpg"]) {
    await fs.outputFile(path.join(images, name), name);
  }
  const record = (name, width, sizes) => ({
    id: `img-${name}`,
    filename: `${name}.jpg`,
    path: `/uploads/images/${name}.jpg`,
    type: "image/jpeg",
    width,
    height: width / 2,
    usedIn: ["page:index"],
    sizes: Object.fromEntries(
      Object.entries(sizes).map(([size, w]) => [
        size,
        { path: `/uploads/images/${name}-${size}.jpg`, width: w, height: w / 2 },
      ]),
    ),
  });
  await writeMediaFile(PROJECT_ID, {
    files: [record("hero", 3000, { medium: 1024, large: 1920 }), record("mid", 1500, { medium: 1024 })],
  });

  const widgetDir = path.join(projectDir, "widgets", "logos");
  await fs.outputFile(
    path.join(widgetDir, "schema.json"),
    JSON.stringify({
      type: "logos",
      displayName: "Logos",
      settings: ["wide", "narrow"].map((id) => ({ type: "image", id, label: id })),
    }),
  );
  await fs.outputFile(
    path.join(widgetDir, "widget.liquid"),
    `{% image src: widget.settings.wide, size: 'small', class: 'wide' %}
{% image src: widget.settings.narrow, size: 'small', class: 'narrow' %}
<div style="background-image: url('{% image src: widget.settings.wide, size: 'small', output: 'url' %}')"></div>`,
  );
  await fs.outputFile(
    path.join(getProjectPagesDir(PROJECT_FOLDER), "index.json"),
    JSON.stringify({
      id: "index",
      uuid: "p-index",
      slug: "index",
      name: "Home",
      seo: { title: "Home" },
      widgets: {
        w1: { type: "logos", settings: { wide: "/uploads/images/hero.jpg", narrow: "/uploads/images/mid.jpg" } },
      },
      widgetsOrder: ["w1"],
    }),
  );

  const res = await runExport();
  assert.equal(res._status, 200, JSON.stringify(res._json));
  dir = latestExportDir();
  html = await fs.readFile(path.join(dir, "index.html"), "utf8");
});

after(async () => {
  await cleanup();
});

describe("a widget asking for a size the picture doesn't have", () => {
  it("gets the large copy, as an image and as an address", () => {
    assert.match(html, /<img[^>]*src="assets\/images\/hero-large\.jpg"/);
    assert.match(html, /url\((&quot;|&#39;|')assets\/images\/hero-large\.jpg/);
  });

  it("gets the original of a picture with no large copy", () => {
    assert.match(html, /<img[^>]*src="assets\/images\/mid\.jpg"/);
  });

  it("only ever names files the export holds", async () => {
    const named = [...new Set(html.match(/assets\/images\/[\w.-]+/g))];
    assert.ok(named.length >= 2, html);
    for (const file of named) assert.ok(await fs.pathExists(path.join(dir, file)), `${file} is in the export`);
  });
});
