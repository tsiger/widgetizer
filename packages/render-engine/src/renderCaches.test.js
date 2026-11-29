// In production a project's engine keeps the snippets it parsed and a publish
// reuses the icons it read. forgetProjectRenderCaches drops both, and an icon
// read that was already running when it was called must not cache what it read.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { renderPageLayout, forgetProjectRenderCaches } from "./renderEngine.js";

let root;
let projectDir;
let previousEnv;

const deps = () => ({
  projectId: path.basename(root),
  projectDir,
  coreWidgetsDir: path.join(root, "core-widgets"),
  coreSnippetsDir: path.join(root, "core-snippets"),
  getProjectData: () => null,
  getMediaFiles: async () => ({ files: [] }),
  listPages: async () => [],
  sanitizeWidgetData: () => {},
  preprocessThemeSettings: (raw) => raw,
  buildRuntimeSiteIcons: () => ({}),
});
const publish = () => renderPageLayout(deps(), { mainContent: "" }, { slug: "index" }, {}, "publish", {});
const writeVersion = (version) => {
  writeFileSync(path.join(projectDir, "snippets", "note.liquid"), `note ${version}`);
  writeFileSync(path.join(projectDir, "assets", "icons.json"), JSON.stringify({ icons: { star: `star ${version}` } }));
};

beforeEach(() => {
  previousEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  root = mkdtempSync(path.join(tmpdir(), "wz-render-caches-"));
  projectDir = path.join(root, "project");
  for (const dir of ["project/snippets", "project/assets", "core-widgets", "core-snippets"]) {
    mkdirSync(path.join(root, dir), { recursive: true });
  }
  writeFileSync(path.join(projectDir, "layout.liquid"), "{% render 'note' %}|{{ icons.star | raw }}");
  writeVersion("v1");
});

afterEach(() => {
  vi.restoreAllMocks();
  if (previousEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = previousEnv;
  rmSync(root, { recursive: true, force: true });
});

describe("forgetProjectRenderCaches", () => {
  it("keeps the parsed snippets and icons until called, then reads the files again", async () => {
    expect(await publish()).toBe("note v1|star v1");
    writeVersion("v2");
    expect(await publish()).toBe("note v1|star v1");
    forgetProjectRenderCaches(projectDir);
    expect(await publish()).toBe("note v2|star v2");
  });

  it("does not let an icon read running when it is called cache the old icons", async () => {
    const iconsPath = path.join(projectDir, "assets", "icons.json");
    const realReadFile = fs.readFile.bind(fs);
    let release;
    const held = new Promise((resolve) => (release = resolve));
    let readOld;
    const oldRead = new Promise((resolve) => (readOld = resolve));
    let holdNext = true;
    vi.spyOn(fs, "readFile").mockImplementation(async (file, ...rest) => {
      if (file === iconsPath && holdNext) {
        holdNext = false;
        const content = await realReadFile(file, ...rest);
        readOld();
        await held;
        return content;
      }
      return realReadFile(file, ...rest);
    });

    const early = publish(); // reads the v1 icons, then waits
    await oldRead;
    writeVersion("v2");
    forgetProjectRenderCaches(projectDir);
    expect(await publish()).toBe("note v2|star v2");
    release();
    expect(await early).toMatch(/\|star v1$/);
    expect(await publish()).toBe("note v2|star v2");
  });
});
