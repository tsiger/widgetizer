/**
 * Exported pages are formatted only when developer mode is on: Prettier takes
 * about as long as building the pages, and blocks the server while it runs.
 *
 * Run with: node --test packages/builder-server/src/tests/exportFormatting.test.js
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "fs-extra";
import path from "node:path";

import { createExportHarness } from "./helpers/exportHarness.js";

const PROJECT_FOLDER = "export-formatting-project";

const { storage, scope, getProjectDir, runExport, latestExportDir, seedProjectScaffold, cleanup } = await createExportHarness({
  rootPrefix: "widgetizer-export-formatting-test",
  projectId: "export-formatting-uuid",
  projectFolder: PROJECT_FOLDER,
  siteUrl: "https://example.com",
  projectName: "Export Formatting",
  siteTitle: "Site",
  theme: "__export_formatting_theme__",
});

const { updateAppSettings } = await import("../controllers/appSettingsController.js");

async function setDeveloperMode(enabled) {
  const res = { statusCode: 200, status: (code) => ((res.statusCode = code), res), json: () => res };
  await updateAppSettings({ body: { developer: { enabled } }, app: { locals: {} }, [Symbol.for("express-validator#contexts")]: [] }, res);
  assert.equal(res.statusCode, 200);
}

const UNFORMATTED = "<main><p>One</p><p>Two</p></main>";

async function exportWith(developerMode, body) {
  await setDeveloperMode(developerMode);
  const res = await runExport(body);
  assert.equal(res._status, 200, JSON.stringify(res._json));
  const dir = latestExportDir();
  const reportPath = path.join(dir, "__export__issues.html");
  return {
    page: await fs.readFile(path.join(dir, "index.html"), "utf8"),
    item: await fs.readFile(path.join(dir, "news", "alpha.html"), "utf8"),
    report: (await fs.pathExists(reportPath)) ? await fs.readFile(reportPath, "utf8") : null,
  };
}

before(async () => {
  await seedProjectScaffold();
  await fs.writeFile(
    path.join(getProjectDir(PROJECT_FOLDER), "layout.liquid"),
    `<!DOCTYPE html><HTML><HEAD><title>x</title></HEAD><body>${UNFORMATTED}{{ main_content | raw }}</body></HTML>`,
  );
  await storage.write(
    scope,
    "collection-types/news/schema.json",
    JSON.stringify({
      type: "news",
      schemaVersion: 1,
      displayName: "News",
      displayNamePlural: "News",
      icon: "Newspaper",
      hasItemPages: true,
      slugPrefix: "news",
      defaultSort: "manual",
      settings: [{ type: "text", id: "title", label: "Title", required: true, usedAsTitle: true }],
    }),
  );
  await storage.write(scope, "collection-types/news/template.liquid", "<article>{{ item.settings.title }}</article>");
  const created = "2026-01-01T00:00:00.000Z";
  await storage.write(
    scope,
    "collections/news/alpha.json",
    JSON.stringify({ id: "alpha", uuid: "u-alpha", slug: "alpha", schemaVersion: 1, created, updated: created, settings: { title: "Alpha" } }),
  );
});

after(cleanup);

describe("export formatting", () => {
  it("writes pages and item pages as rendered when developer mode is off", async () => {
    const { page, item, report } = await exportWith(false);
    assert.ok(page.includes(UNFORMATTED), page);
    assert.ok(item.includes(UNFORMATTED), item);
    assert.equal(report, null);
  });

  it("formats pages and item pages, and writes the issues report, when developer mode is on", async () => {
    const { page, item, report } = await exportWith(true);
    for (const html of [page, item]) assert.match(html, /<main>\n\s+<p>One<\/p>\n\s+<p>Two<\/p>\n\s+<\/main>/);
    // The layout's <html> has no lang: one HTML issue on each page. Structured data warnings alone also write a report.
    assert.equal(report?.match(/element-required-attributes<\/a>/g)?.length, 2, report);
  });

  it("links the markdown copy from an unformatted page whose layout writes </HEAD>", async () => {
    const { page, item } = await exportWith(false, { exportMarkdown: true });
    assert.match(page, /<link rel="alternate" type="text\/markdown" href="https:\/\/example\.com\/index\.md">/);
    assert.match(item, /<link rel="alternate" type="text\/markdown" href="https:\/\/example\.com\/news\/alpha\.md">/);
  });
});
