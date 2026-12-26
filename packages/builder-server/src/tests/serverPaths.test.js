/**
 * withoutServerPaths: what an error message keeps of the paths it quotes once
 * it is shown to a site's owner.
 *
 * Run with: node --test packages/builder-server/src/tests/serverPaths.test.js
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { withoutServerPaths } from "@widgetizer/render-engine";

describe("withoutServerPaths", () => {
  it("makes a path inside a given folder relative to it, spaces and all", () => {
    const projectDir = "/Users/me/Library/Application Support/Widgetizer/data/projects/site";
    const buildDir = "/Users/me/Library/Application Support/Widgetizer/data/publish/site-v1.partial";
    const message = `EACCES: permission denied, copyfile '${projectDir}/assets/css/base.css' -> '${buildDir}/assets/css/base.css'`;
    assert.equal(
      withoutServerPaths(message, [projectDir, buildDir]),
      "EACCES: permission denied, copyfile 'assets/css/base.css' -> 'assets/css/base.css'",
    );
  });

  it("leaves a given folder named on its own with its name only", () => {
    const snippets = "/Users/a b/App/packages/core/src/snippets";
    assert.equal(
      withoutServerPaths(`Failed to lookup "nothere" in "snippets,${snippets}", line:244`, [snippets]),
      'Failed to lookup "nothere" in "snippets,snippets", line:244',
    );
  });

  it("knows a folder by its resolved path as well", () => {
    // On macOS the temp folder is a link: /var/folders/… is /private/var/folders/….
    const tmp = os.tmpdir();
    const message = `open ${path.join(fs.realpathSync(tmp), "wz-site-icons-abc", "favicon-32.png")}`;
    assert.equal(withoutServerPaths(message, [tmp]), `open ${path.join("wz-site-icons-abc", "favicon-32.png")}`);
  });

  it("keeps only the last part of any other absolute path", () => {
    assert.equal(withoutServerPaths("open '/srv/data/x/y.json'"), "open 'y.json'");
    assert.equal(withoutServerPaths("open /private/var/folders/x/y.json"), "open y.json");
    assert.equal(withoutServerPaths("open 'C:\\Users\\Alice Smith\\AppData\\bad.liquid'"), "open 'bad.liquid'");
    assert.equal(withoutServerPaths("at \\\\nas\\share\\bad.liquid failed"), "at bad.liquid failed");
    assert.equal(withoutServerPaths("file:/opt/app/menu.liquid, line 3"), "menu.liquid, line 3");
    assert.equal(withoutServerPaths("at file:///srv/cache/bad.liquid"), "at bad.liquid");
  });

  it("leaves site addresses and plain text alone", () => {
    const message = 'a link to "/blog/post/" and "/media/press/", 3 / 4, see https://example.com/a/b and /about.html';
    assert.equal(withoutServerPaths(message), message);
  });

  it("answers text for any message", () => {
    assert.equal(withoutServerPaths(undefined), "");
    assert.equal(withoutServerPaths("ENOSPC: no space left on device, write"), "ENOSPC: no space left on device, write");
  });
});
