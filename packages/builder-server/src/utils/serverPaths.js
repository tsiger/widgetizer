import fs from "node:fs";
import path from "node:path";

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const lastSegment = (filePath) => filePath.split(/[\\/]/).filter(Boolean).pop() || "";

// Where an absolute path the known folders didn't account for starts: a drive
// letter, a network share, or a top-level folder that holds user or system files.
// Narrower than "anything after a slash", which would eat "/blog/post/" in a
// message; a name a site's own folder could have ("media", "run") is left out.
const PATH_START = String.raw`(?:[A-Za-z]:[\\/]|\\\\[^\\/\s'"\x60]+[\\/]|/(?:Users|home|private|var|tmp|opt|Applications|Volumes|Library|System|mnt|srv|root|usr|etc|snap)/)`;
// Quoted, a path may hold spaces ("Application Support"); bare, it ends at one.
const QUOTED_PATH_RE = new RegExp(String.raw`(['"\x60])(${PATH_START}[^'"\x60\n]*)\1`, "g");
const BARE_PATH_RE = new RegExp(String.raw`(^|[\s(,=]|file:(?://)?)(${PATH_START}[^\s'"\x60,)]*)`, "g");

/** A folder as a message may spell it: as given, and with symlinks resolved (/tmp is /private/tmp on macOS). */
function spellings(dir) {
  const resolved = path.resolve(dir);
  try {
    return [resolved, fs.realpathSync(resolved)];
  } catch {
    return [resolved];
  }
}

/**
 * An error message with the server's folders taken out. A path inside one of
 * `dirs` becomes relative to it and a folder named on its own keeps only its
 * name; any other absolute path keeps only its last part. File and render
 * errors quote the paths they failed on, and an export's message is shown to
 * the site's owner.
 * @param {unknown} message
 * @param {Array<string|null|undefined>} [dirs] - The folders the message may name: the
 *   project, the export's output, the app's own files.
 * @returns {string}
 */
export function withoutServerPaths(message, dirs = []) {
  let text = String(message ?? "");
  // Longest first, so a folder inside another is taken out whole.
  const known = [...new Set(dirs.filter(Boolean).flatMap(spellings))].sort((a, b) => b.length - a.length);
  for (const dir of known) {
    text = text.replace(new RegExp(`${escapeRegExp(dir)}(?:[\\\\/]|(?![\\w.-]))`, "g"), (match) =>
      match.length > dir.length ? "" : path.basename(dir),
    );
  }
  return text
    .replace(QUOTED_PATH_RE, (_, quote, filePath) => `${quote}${lastSegment(filePath)}${quote}`)
    .replace(BARE_PATH_RE, (_, lead, filePath) => `${lead.startsWith("file:") ? "" : lead}${lastSegment(filePath)}`);
}
