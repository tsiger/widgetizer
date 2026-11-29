// In production a project's engine keeps the snippets it parsed and a publish
// reuses the icons it read. forgetProjectRenderCaches drops both, and an icon
// read that was already running when it was called must not cache what it read.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { renderPageLayout, forgetProjectRenderCaches } from "./renderEngine.js";

let root;
let projectDir;
let previousEnv;

const deps = (projectId = path.basename(root), dir = projectDir) => ({
  projectId,
  projectDir: dir,
  coreWidgetsDir: path.join(root, "core-widgets"),
  coreSnippetsDir: path.join(root, "core-snippets"),
  getProjectData: () => null,
  getMediaFiles: async () => ({ files: [] }),
  listPages: async () => [],
  sanitizeWidgetData: () => {},
  preprocessThemeSettings: (raw) => raw,
  buildRuntimeSiteIcons: () => ({}),
});
const publish = (projectId, dir) => renderPageLayout(deps(projectId, dir), { mainContent: "" }, { slug: "index" }, {}, "publish", {});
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

describe("the engine for a project folder", () => {
  it("is not reused for another project given the same folder", async () => {
    expect(await publish("project-a")).toBe("note v1|star v1");
    writeVersion("v2"); // project B's theme files, in A's former folder
    expect(await publish("project-b")).toBe("note v2|star v2");
  });
});

describe("a project's cached icons", () => {
  it("are not used for a render from another folder (a late render in the folder it was renamed from)", async () => {
    const movedDir = path.join(root, "moved");
    mkdirSync(path.join(movedDir, "snippets"), { recursive: true });
    mkdirSync(path.join(movedDir, "assets"));
    writeFileSync(path.join(movedDir, "layout.liquid"), "{{ icons.star | raw }}");
    writeFileSync(path.join(movedDir, "assets", "icons.json"), JSON.stringify({ icons: { star: "star moved" } }));
    rmSync(path.join(projectDir, "assets", "icons.json")); // the old folder, half removed
    expect(await publish("project-a")).toBe("note v1|"); // caches an empty set under A
    expect(await publish("project-a", movedDir)).toBe("star moved");
  });

  it("are not replaced by an empty set when a read fails after another render loaded them", async () => {
    const iconsPath = path.join(projectDir, "assets", "icons.json");
    const realReadFile = fs.readFile.bind(fs);
    let failRead;
    const failing = new Promise((_, reject) => (failRead = () => reject(new Error("EBUSY"))));
    let started;
    const readStarted = new Promise((resolve) => (started = resolve));
    let holdNext = true;
    vi.spyOn(fs, "readFile").mockImplementation(async (file, ...rest) => {
      if (file === iconsPath && holdNext) {
        holdNext = false;
        started();
        return failing;
      }
      return realReadFile(file, ...rest);
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const early = publish(); // its icon read will fail
    await readStarted;
    expect(await publish()).toBe("note v1|star v1");
    failRead();
    expect(await early).toBe("note v1|star v1");
    expect(await publish()).toBe("note v1|star v1");
  });

  for (const [label, error] of [
    ["the check for the file fails", Object.assign(new Error("EIO"), { code: "EIO" })],
    ["the file was not there when this render looked", Object.assign(new Error("ENOENT"), { code: "ENOENT" })],
  ]) {
    it(`are not replaced by an empty set when ${label} after another render loaded them`, async () => {
      const iconsPath = path.join(projectDir, "assets", "icons.json");
      let failStat;
      const failing = new Promise((_, reject) => (failStat = () => reject(error)));
      let started;
      const statStarted = new Promise((resolve) => (started = resolve));
      let holdNext = true;
      // Whichever look at the file comes first is held, then fails.
      for (const method of ["access", "stat"]) {
        const real = fs[method].bind(fs);
        vi.spyOn(fs, method).mockImplementation(async (file, ...rest) => {
          if (file === iconsPath && holdNext) {
            holdNext = false;
            started();
            return failing;
          }
          return real(file, ...rest);
        });
      }
      vi.spyOn(console, "warn").mockImplementation(() => {});

      const early = publish();
      await statStarted;
      expect(await publish()).toBe("note v1|star v1");
      failStat();
      expect(await early).toBe("note v1|star v1");
      expect(await publish()).toBe("note v1|star v1");
    });
  }

  it("are dropped in preview once the file is gone", async () => {
    const preview = () => renderPageLayout(deps(), { mainContent: "" }, { slug: "index" }, {}, "preview", {});
    expect(await preview()).toBe("note v1|star v1");
    rmSync(path.join(projectDir, "assets", "icons.json"));
    expect(await preview()).toMatch(/\|$/);
  });

  it("are dropped in preview once the file is replaced by a link out of the project", async () => {
    const preview = () => renderPageLayout(deps(), { mainContent: "" }, { slug: "index" }, {}, "preview", {});
    expect(await preview()).toBe("note v1|star v1");
    const outside = path.join(root, "outside-icons.json");
    writeFileSync(outside, JSON.stringify({ icons: { star: "star outside" } }));
    const iconsPath = path.join(projectDir, "assets", "icons.json");
    rmSync(iconsPath);
    symlinkSync(outside, iconsPath);
    expect(await preview()).toBe("note v1|");
  });
});
