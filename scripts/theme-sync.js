import chokidar from "chokidar";
import { copyFile, rm, mkdir } from "node:fs/promises";
import { parseArgs } from "node:util";
import { cpSync, existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function stamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// Starter menus lack the UUIDs referenced by project widgets. Other authored
// content must also survive when a separate checkout contains extra folders.
const PROJECT_EXCLUDES = new Set([
  "templates",
  "presets",
  "updates",
  "latest",
  "preset-media",
  "menus",
  "pages",
  "collections",
  "uploads",
]);
const DESIGN_FILES = new Set(["layout.liquid", "assets", "widgets", "snippets", "locales", "collection-types"]);
const IGNORED = new Set([".git", ".DS_Store", "node_modules"]);

const { values: args } = parseArgs({
  options: {
    theme: { type: "string" },
    project: { type: "string" },
    source: { type: "string" },
    once: { type: "boolean" },
    "design-only": { type: "boolean" },
  },
});

function fail(message) {
  console.error(`[${stamp()}] [sync] ${message}`);
  process.exit(1);
}

const themeId = args.theme ?? (args.source ? path.basename(path.resolve(args.source)) : "arch");
const project = args.project;
for (const name of [themeId, project]) {
  if (name !== undefined && (!name.trim() || name === "." || name === ".." || /[/\\:]/.test(name))) {
    fail("Theme and project must be single folder names. Use --source for a path.");
  }
}

const srcDir = args.source === undefined ? path.join(ROOT, "themes", themeId) : path.resolve(args.source);
const themeDest = path.join(ROOT, "data", "themes", themeId);
const projectDest = project ? path.join(ROOT, "data", "projects", project) : null;

if (args.source?.trim() === "" || !existsSync(path.join(srcDir, "theme.json"))) {
  fail(`Expected a theme folder containing theme.json at ${srcDir}`);
}

if (projectDest && !existsSync(projectDest)) {
  console.error(
    `[${stamp()}] [sync] Project folder not found: data/projects/${project}`,
    `\n[${stamp()}] [sync] Create the project first, or omit --project to sync only the runtime theme copy.`,
  );
  process.exit(1);
}

// Resolve existing ancestors too, since the runtime theme may not exist yet.
function canonical(dir) {
  if (existsSync(dir)) return realpathSync(dir);
  return path.join(canonical(path.dirname(dir)), path.basename(dir));
}

function contains(parent, child) {
  const rel = path.relative(parent, child);
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

const source = canonical(srcDir);
for (const dest of [themeDest, projectDest].filter(Boolean)) {
  const target = canonical(dest);
  if (contains(source, target) || contains(target, source)) fail(`Source and destination overlap: ${dest}`);
}

function ignored(filePath) {
  const rel = path.relative(srcDir, filePath);
  if (!rel) return false;
  const parts = rel.split(path.sep);
  return parts.some((part) => IGNORED.has(part)) || (args["design-only"] && !DESIGN_FILES.has(parts[0]));
}

function isExcludedForProject(relPath) {
  const topDir = relPath.split(path.sep)[0];
  return PROJECT_EXCLUDES.has(topDir);
}

async function syncFile(relPath) {
  const src = path.join(srcDir, relPath);

  const targets = [path.join(themeDest, relPath)];
  if (projectDest && !isExcludedForProject(relPath)) {
    targets.push(path.join(projectDest, relPath));
  }

  for (const dest of targets) {
    await mkdir(path.dirname(dest), { recursive: true });
    await copyFile(src, dest);
  }
}

async function removeFile(relPath) {
  const targets = [path.join(themeDest, relPath)];
  if (projectDest && !isExcludedForProject(relPath)) {
    targets.push(path.join(projectDest, relPath));
  }

  for (const dest of targets) {
    try {
      await rm(dest, { force: true });
    } catch {
      // already gone
    }
  }
}

async function removeDir(relPath) {
  const targets = [path.join(themeDest, relPath)];
  if (projectDest && !isExcludedForProject(relPath)) {
    targets.push(path.join(projectDest, relPath));
  }

  for (const dest of targets) {
    try {
      await rm(dest, { recursive: true, force: true });
    } catch {
      // already gone
    }
  }
}

function initialSync() {
  console.log(`[${stamp()}] [sync] Copy: ${srcDir} → data/themes/${themeId}`);
  // preset-media/ is skipped to match production seeding (ensureThemesDirectory):
  // project creation resolves it from the seed (themes/) directly.
  cpSync(srcDir, themeDest, {
    recursive: true,
    filter: (src) => {
      if (ignored(src)) return false;
      const rel = path.relative(srcDir, src);
      return !rel || rel.split(path.sep)[0] !== "preset-media";
    },
  });

  if (!projectDest) return;

  console.log(`[${stamp()}] [sync] Copy: ${srcDir} → data/projects/${project} (filtered)`);
  cpSync(srcDir, projectDest, {
    recursive: true,
    filter: (src) => {
      if (ignored(src)) return false;
      const rel = path.relative(srcDir, src);
      if (!rel) return true; // root
      return !isExcludedForProject(rel);
    },
  });
}

function startWatcher() {
  const watcher = chokidar.watch(srcDir, {
    ignored,
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 100, pollInterval: 50 },
  });

  watcher
    .on("add", (filePath) => {
      const rel = path.relative(srcDir, filePath);
      console.log(`[${stamp()}] [sync] + ${rel}`);
      syncFile(rel);
    })
    .on("change", (filePath) => {
      const rel = path.relative(srcDir, filePath);
      console.log(`[${stamp()}] [sync] ~ ${rel}`);
      syncFile(rel);
    })
    .on("unlink", (filePath) => {
      const rel = path.relative(srcDir, filePath);
      console.log(`[${stamp()}] [sync] - ${rel}`);
      removeFile(rel);
    })
    .on("addDir", (dirPath) => {
      const rel = path.relative(srcDir, dirPath);
      if (!rel) return;
      console.log(`[${stamp()}] [sync] +dir ${rel}`);
      const targets = [path.join(themeDest, rel)];
      if (projectDest && !isExcludedForProject(rel)) targets.push(path.join(projectDest, rel));
      targets.forEach((d) => mkdir(d, { recursive: true }));
    })
    .on("unlinkDir", (dirPath) => {
      const rel = path.relative(srcDir, dirPath);
      if (!rel) return;
      console.log(`[${stamp()}] [sync] -dir ${rel}`);
      removeDir(rel);
    })
    .on("error", (err) => console.error(`[${stamp()}] [sync] Watcher error:`, err))
    .on("ready", () => {
      console.log(`[${stamp()}] [sync] Watching ${srcDir} for changes…`);
      console.log(`[${stamp()}] [sync] Destinations:`);
      console.log(`[${stamp()}] [sync]   data/themes/${themeId}`);
      console.log(`[${stamp()}] [sync]   data/projects/${project}`);
      console.log(`[${stamp()}] [sync] Press Ctrl+C to stop.`);
    });
}

initialSync();

if (projectDest && !args.once) {
  startWatcher();
} else {
  console.log(`[${stamp()}] [sync] Done (no watcher).`);
}
