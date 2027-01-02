import fs from "node:fs";
import path from "node:path";
import { themeTextProblems } from "@widgetizer/core/themeText";

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null; // missing or unreadable: not this check's to report
  }
}

function listNames(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/**
 * Every name and label that isn't text in one folder laid out like a theme: the
 * theme itself, or one of its `updates/<version>/` folders, which hold only the
 * files they change. One file is read at each step, so a server can stop
 * between them to answer other requests.
 * @param {string} dir
 * @returns {Generator<{ file: string, field: string, message: string }[]>} each
 *   file's problems; `file` is relative to `dir`
 */
export function* themeTextProblemsByFile(dir) {
  const schemas = (folder) => listNames(path.join(dir, folder)).map((name) => `${folder}/${name}/schema.json`);
  const files = [
    ["theme", "theme.json"],
    ...[...schemas("widgets"), ...schemas("widgets/global")].map((file) => ["widget", file]),
    ...schemas("collection-types").map((file) => ["collection", file]),
    ["presets", "presets/presets.json"],
  ];
  for (const [kind, file] of files) {
    yield themeTextProblems(kind, readJson(path.join(dir, file))).map((problem) => ({ file, ...problem }));
  }
}

/** All of them at once, for `validate:theme`. */
export function findThemeTextProblems(dir) {
  return [...themeTextProblemsByFile(dir)].flat();
}
