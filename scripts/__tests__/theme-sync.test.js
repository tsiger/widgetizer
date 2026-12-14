import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "fs-extra";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

let root, app, source, runtime, project;
const run = (...args) =>
  execFileSync(process.execPath, ["scripts/theme-sync.js", ...args], { cwd: app, timeout: 5000, stdio: "pipe" });
const read = (dir, file) => fs.readFileSync(path.join(dir, file), "utf8");

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "theme-sync-"));
  app = path.join(root, "app");
  source = path.join(root, "my-theme");
  runtime = path.join(app, "data/themes/my-theme");
  project = path.join(app, "data/projects/demo");
  fs.copySync("scripts/theme-sync.js", path.join(app, "scripts/theme-sync.js"));
  fs.outputJsonSync(path.join(app, "package.json"), { type: "module" });
  fs.symlinkSync(path.resolve("node_modules"), path.join(app, "node_modules"), "junction");
  fs.outputJsonSync(path.join(source, "theme.json"), {});
  fs.outputFileSync(path.join(source, "assets/base.css"), "new");
  fs.outputFileSync(path.join(project, "theme.json"), "custom");
});

afterEach(() => fs.removeSync(root));

it("retains the default Arch runtime sync", () => {
  fs.copySync(source, path.join(app, "themes/arch"));
  run();
  expect(read(app, "data/themes/arch/assets/base.css")).toBe("new");
});

it("supports a separate checkout and explicit theme id while protecting authored content", () => {
  const files = ["menus/nav.json", "pages/index.json", "collections/posts/post.json", "uploads/images/photo.jpg"];
  for (const file of files) {
    fs.outputFileSync(path.join(source, file), "starter");
    fs.outputFileSync(path.join(project, file), "mine");
  }
  run("--source", source, "--theme", "other", "--project", "demo", "--once");
  expect(read(app, "data/themes/other/menus/nav.json")).toBe("starter");
  expect(read(project, "assets/base.css")).toBe("new");
  for (const file of files) expect(read(project, file)).toBe("mine");
});

it("syncs only design files to both destinations once", () => {
  fs.outputFileSync(path.join(source, "assets/.DS_Store"), "ignore");
  run("--source", "../my-theme", "--project", "demo", "--design-only", "--once");
  for (const dir of [runtime, project]) {
    expect(read(dir, "assets/base.css")).toBe("new");
    expect(fs.existsSync(path.join(dir, "assets/.DS_Store"))).toBe(false);
  }
  expect(read(project, "theme.json")).toBe("custom");
  expect(fs.existsSync(path.join(runtime, "theme.json"))).toBe(false);
});

it("rejects missing sources, nested destinations and invalid names before copying", () => {
  expect(() => run("--source", "missing")).toThrow(/theme.json/);
  expect(() => run("--source", source, "--project", "../demo")).toThrow(/single folder/);
  expect(() => run("--source", project, "--project", "demo")).toThrow(/overlap/);
  expect(fs.existsSync(runtime)).toBe(false);
});

it("watches the external checkout with the same design exclusions", async () => {
  const child = spawn(
    process.execPath,
    ["scripts/theme-sync.js", "--source", source, "--project", "demo", "--design-only"],
    { cwd: app },
  );
  let log = "";
  child.stdout.on("data", (chunk) => (log += chunk));
  try {
    await expect.poll(() => log, { timeout: 3000 }).toContain("Watching");
    fs.writeFileSync(path.join(source, "theme.json"), '{"name":"changed"}');
    fs.writeFileSync(path.join(source, "assets/base.css"), "changed");
    await expect
      .poll(() => [read(project, "assets/base.css"), read(runtime, "assets/base.css")], { timeout: 3000 })
      .toEqual(["changed", "changed"]);
    expect(read(project, "theme.json")).toBe("custom");
  } finally {
    if (child.exitCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
  }
}, 8000);
