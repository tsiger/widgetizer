/**
 * Arch's newest update folder must ship the base theme's current files.
 *
 * A theme change lands in two places: the base theme (new projects) and the
 * newest `updates/<version>/` folder (existing projects applying the update).
 * Forgetting the second copy leaves existing projects on stale files with no
 * other test noticing, so every file in the newest update is compared byte for
 * byte with its base counterpart.
 *
 * Run with: node --test packages/builder-server/src/tests/themeUpdateCopies.test.js
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "fs-extra";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const THEME_DIR = path.join(REPO_ROOT, "themes", "arch");

function compareVersions(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let index = 0; index < Math.max(pa.length, pb.length); index++) {
    const diff = (pa[index] || 0) - (pb[index] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

async function filesUnder(dir) {
  const files = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await filesUnder(full)));
    else files.push(full);
  }
  return files;
}

describe("Arch newest theme update", () => {
  it("ships every file identical to the base theme", async () => {
    const versions = (await fs.readdir(path.join(THEME_DIR, "updates"), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && /^\d+(\.\d+)*$/.test(entry.name))
      .map((entry) => entry.name)
      .sort(compareVersions);
    const newest = versions.at(-1);
    assert.ok(newest, "Arch should have at least one update folder");

    const updateDir = path.join(THEME_DIR, "updates", newest);
    const mismatched = [];
    for (const file of await filesUnder(updateDir)) {
      const relative = path.relative(updateDir, file);
      const base = path.join(THEME_DIR, relative);
      if (!(await fs.pathExists(base))) continue;
      const [updateBytes, baseBytes] = await Promise.all([fs.readFile(file), fs.readFile(base)]);
      if (!updateBytes.equals(baseBytes)) mismatched.push(relative.split(path.sep).join("/"));
    }

    assert.deepEqual(mismatched, [], `updates/${newest} differs from the base theme in: ${mismatched.join(", ")}`);
  });

  // An installed Arch is never replaced by an app upgrade, so a picture that is
  // only in the base never reaches the people who already have it.
  it("ships every screenshot in an update too", async () => {
    const updatesDir = path.join(THEME_DIR, "updates");
    const versions = await fs.readdir(updatesDir);
    const presets = await fs.readdir(path.join(THEME_DIR, "presets"), { withFileTypes: true });
    const folders = ["", ...presets.filter((entry) => entry.isDirectory()).map((entry) => `presets/${entry.name}`)];
    const missing = [];
    for (const folder of folders) {
      const file = path.join(folder, "screenshot.webp");
      if (!(await fs.pathExists(path.join(THEME_DIR, file)))) continue;
      const shipped = await Promise.all(versions.map((version) => fs.pathExists(path.join(updatesDir, version, file))));
      if (!shipped.includes(true)) missing.push(file);
    }
    assert.deepEqual(missing, [], `in the base theme but in no updates/ folder: ${missing.join(", ")}`);
  });

  // The assistant reads a site's own copy of these guides, which only updates reach;
  // where several updates ship one, the newest wins and must be the current text.
  it("ships every insights.md as it is now in an update too", async () => {
    const updatesDir = path.join(THEME_DIR, "updates");
    const versions = (await fs.readdir(updatesDir)).sort(compareVersions).reverse();
    const guides = (await filesUnder(THEME_DIR))
      .map((file) => path.relative(THEME_DIR, file))
      .filter((file) => path.basename(file) === "insights.md" && !["updates", "latest"].includes(file.split(path.sep)[0]));
    const stale = [];
    for (const file of guides) {
      const copies = versions.map((version) => path.join(updatesDir, version, file));
      const shipped = copies.find((copy) => fs.existsSync(copy));
      if (!shipped || !(await fs.readFile(shipped)).equals(await fs.readFile(path.join(THEME_DIR, file)))) stale.push(file);
    }
    assert.deepEqual(stale, [], `missing from updates/, or shipped there with older text: ${stale.join(", ")}`);
  });
});
