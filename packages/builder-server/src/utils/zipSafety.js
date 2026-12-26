import fs from "fs-extra";
import path from "node:path";
import zlib from "node:zlib";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isWithinDirectory } from "./pathSecurity.js";

/**
 * How many times its own size a ZIP may unpack to. Real project backups and
 * themes are mostly already-compressed images and fonts and unpack to little
 * more than their size; a page-text-only project is around 10–20 times. A ZIP
 * bomb is a small file that unpacks to thousands or millions of times its size,
 * which is the one thing this guards against: filling the user's disk.
 */
export const MAX_COMPRESSION_RATIO = 100;

/**
 * The most a single metadata file (a backup manifest, a theme.json) may hold
 * when it is read into memory to decide whether to unpack anything at all.
 * Real ones are a few kilobytes.
 */
const MAX_METADATA_BYTES = 16 * 1024 * 1024;

/**
 * What a ZIP's list of files may hold. adm-zip makes an entry for every folder
 * on every path, so a small ZIP with very deep paths, or with thousands of
 * files in folders of their own, would fill the server's memory just by being
 * opened. A theme is up to 7 folders deep with about 850 folders and paths of
 * about 100 bytes.
 */
const MAX_ENTRIES = 50_000;
/**
 * A project backup has room for 33,000 images of five files each, about as many
 * as the app can list. The other reason is adm-zip: it gives every entry its own
 * copy of all its functions, about 9 KB before any content is read, so opening
 * a ZIP with this many files takes 1.5 GB. A library that shares them would
 * leave room for more.
 */
const MAX_BACKUP_ENTRIES = 165_000;
const MAX_FOLDERS = 20_000;
const MAX_FOLDER_DEPTH = 20;
// The longest path macOS allows. Windows and Linux allow longer ones.
const MAX_NAME_BYTES = 1_024;

const MB = 1024 * 1024;
/**
 * The most one unpacked JSON file may hold, not counting its indentation: the
 * app reads it into memory whole. A page save is at most 10 MB.
 */
export const MAX_JSON_BYTES = 16 * MB;
/** The image list describes the whole library, about 1.5 KB for each image. */
const MAX_MEDIA_LIST_BYTES = 64 * MB;
/** The most either may hold with its indentation. */
const MAX_INDENTED_BYTES = 128 * MB;

/**
 * How large this file may be, by its path inside the ZIP, or Infinity.
 *
 * It is the disk that decides which file a name opens: some disks read `ſ` as
 * `s` or skip invisible characters, and Windows drops an ending like `::$DATA`.
 * So the file's name is reduced to plain letters first, and `.json` anywhere in
 * it counts.
 */
function fileLimit(relativePath, projectBackup) {
  if (projectBackup) {
    if (relativePath === "uploads/media.json") return MAX_MEDIA_LIST_BYTES;
    // The user's own files, which are only copied.
    if (/^uploads\/(images|files|audios|videos)\//.test(relativePath)) return Infinity;
  }
  const name = relativePath
    .slice(relativePath.lastIndexOf("/") + 1)
    .replace(/[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}]/gu, "")
    .normalize("NFKC")
    .toUpperCase()
    .toLowerCase();
  return name.includes(".json") ? MAX_JSON_BYTES : Infinity;
}

/**
 * Checks one file's bytes as they are unpacked against its limit; returns the
 * refusal once they pass it. Indentation is what follows a line break, which
 * JSON text never holds unescaped. It isn't counted because it can make a page
 * several times larger than what was saved, and costs little to read.
 */
function sizeCheck(name, limit) {
  if (limit === Infinity) return undefined;
  let total = 0;
  let content = 0;
  let indenting = false;
  const refusal = (bytes) =>
    new UnsafeZipError(`${name} in this ZIP file is larger than ${bytes / MB} MB, the most this app reads from a file like it.`);
  return (chunk) => {
    for (let i = 0; i < chunk.length; i += 1) {
      const byte = chunk[i];
      if (byte === 0x0a) indenting = true;
      else if (!indenting || byte !== 0x20) {
        indenting = false;
        content += 1;
      }
    }
    total += chunk.length;
    if (content > limit) return refusal(limit);
    return total > MAX_INDENTED_BYTES ? refusal(MAX_INDENTED_BYTES) : undefined;
  };
}

/** A ZIP refused before or while unpacking. `statusCode` is for the HTTP reply. */
export class UnsafeZipError extends Error {
  constructor(message) {
    super(message);
    this.name = "UnsafeZipError";
    this.statusCode = 400;
  }
}

const ZIP_BOMB_MESSAGE = `This ZIP file unpacks to more than ${MAX_COMPRESSION_RATIO} times its own size, which is how a malicious ZIP file (a "ZIP bomb") fills a disk. Nothing was unpacked from it.`;
const damaged = (entryName) => new UnsafeZipError(`This ZIP file is damaged and could not be read (${entryName}).`);

/** A ZIP that holds two entries under one name. */
export class DuplicateZipEntryError extends UnsafeZipError {
  constructor() {
    super(
      "This ZIP file holds more than one file under the same name, so there is no way to tell which one to use. Nothing was unpacked from it.",
    );
  }
}

/**
 * Reads entry names for adm-zip, refusing the ZIP at the first name past a
 * limit. adm-zip reads every name before it makes the entries for their
 * folders, so the refusal comes before that work, and from adm-zip's own
 * reading of the list rather than a second one that could differ.
 */
function limitedNameDecoder() {
  const folders = new Set();
  return {
    efs: true,
    encode: (text) => Buffer.from(text, "utf8"),
    decode(bytes) {
      if (bytes.length > MAX_NAME_BYTES) {
        throw new UnsafeZipError("This ZIP file contains a path longer than 1,024 bytes. Nothing was unpacked from it.");
      }
      const name = bytes.toString("utf8");
      // `\` counts too, as it does when unpacking.
      const path = name.split("\\").join("/");
      if (path.split("/").length - 1 > MAX_FOLDER_DEPTH) {
        throw new UnsafeZipError("This ZIP file contains a path more than 20 folders deep. Nothing was unpacked from it.");
      }
      // Upwards from the file, stopping at the first folder already counted: its parents are too.
      for (let end = path.lastIndexOf("/"); end > 0; end = path.lastIndexOf("/", end - 1)) {
        const folder = path.slice(0, end);
        if (folders.has(folder)) break;
        folders.add(folder);
      }
      if (folders.size > MAX_FOLDERS) {
        throw new UnsafeZipError("This ZIP file contains more than 20,000 folders. Nothing was unpacked from it.");
      }
      return name;
    },
  };
}

/**
 * Open a ZIP for reading. A file that is not a readable ZIP, or whose list of
 * files is past the limits above, is refused rather than failing as a server
 * error.
 * @param {string} zipPath
 * @param {{ projectBackup?: boolean }} [options]
 */
export async function openZip(zipPath, { projectBackup = false } = {}) {
  const AdmZip = (await import("adm-zip")).default;
  try {
    const decoder = limitedNameDecoder();
    const zip = new AdmZip(zipPath, { decoder });
    const maxEntries = projectBackup ? MAX_BACKUP_ENTRIES : MAX_ENTRIES;
    if (zip.getEntryCount() > maxEntries) {
      throw new UnsafeZipError(
        `This ZIP file contains more than ${maxEntries.toLocaleString("en")} files and folders. Nothing was unpacked from it.`,
      );
    }
    // adm-zip reads the entry list lazily; read it here so a bad one is refused here.
    zip.getEntries();
    // adm-zip reads comments with the same decoder, and the limits are for paths.
    decoder.decode = (bytes) => bytes.toString("utf8");
    return zip;
  } catch (error) {
    if (error instanceof UnsafeZipError) throw error;
    // adm-zip refuses repeated entry names itself and says so only in its message.
    // The name it quotes can't be trusted: adm-zip 0.6.1 keeps the first name it
    // ever reported and repeats it for every later archive in the process.
    if (/Duplicate entry name/.test(error?.message ?? "")) throw new DuplicateZipEntryError();
    throw new UnsafeZipError("This file is not a readable ZIP file.");
  }
}

let lastZip = Promise.resolve();

/**
 * Wraps a request handler that opens a ZIP, so that one ZIP is worked on at a
 * time across all of them. An open ZIP and its list of entries stay in memory
 * until its request ends, and several large ones together could use it up.
 */
export function oneZipAtATime(handler) {
  return (req, res) => {
    const done = lastZip.then(() => handler(req, res));
    lastZip = done.catch(() => {});
    return done;
  };
}

/** The byte budget for a ZIP of `zipSizeBytes`: everything unpacked from it, together. */
export function unpackBudget(zipSizeBytes) {
  return Math.max(1, zipSizeBytes) * MAX_COMPRESSION_RATIO;
}

/**
 * Stream one entry's unpacked bytes into the sink `openSink()` returns,
 * stopping as soon as they pass `maxBytes`. The sizes a ZIP records about itself
 * can be false, so the limit applies to the bytes actually produced; the
 * recorded length and CRC are then checked, as adm-zip's own reader did, so a
 * damaged entry is refused.
 *
 * The sink is opened only once every check that can refuse the entry up front
 * has passed, right before `pipeline` takes charge of it: a file write stream
 * opened and then abandoned by an early refusal would keep its descriptor open.
 * @param {(chunk: Buffer) => Error | undefined} [checkChunk] - may refuse the
 *   entry on its own terms as the bytes arrive
 * @returns {Promise<number>} bytes produced
 */
async function streamEntry(entry, maxBytes, openSink, { onTooLarge = () => new UnsafeZipError(ZIP_BOMB_MESSAGE), checkChunk } = {}) {
  const { header } = entry;
  if (header.encrypted || header.flags & 1) {
    throw new UnsafeZipError(`This ZIP file contains an encrypted entry (${entry.entryName}), which cannot be read.`);
  }
  if (header.method !== 0 && header.method !== 8) {
    throw new UnsafeZipError(`This ZIP file uses a compression method this app cannot read (${entry.entryName}).`);
  }
  let compressed;
  try {
    compressed = entry.getCompressedData();
  } catch {
    throw damaged(entry.entryName);
  }
  // An empty file some writers store as "deflated" with no bytes at all, which
  // the inflater would otherwise read as a cut-off stream.
  if (compressed.length === 0 && Number(header.size) === 0) {
    await pipeline(Readable.from([]), openSink());
    return 0;
  }

  let produced = 0;
  let crc = 0;
  const counter = new Transform({
    transform(chunk, _encoding, callback) {
      produced += chunk.length;
      if (produced > maxBytes) return callback(onTooLarge());
      const refusal = checkChunk?.(chunk);
      if (refusal) return callback(refusal);
      crc = zlib.crc32(chunk, crc);
      callback(null, chunk);
    },
  });
  const stages = [Readable.from([compressed]), ...(header.method === 8 ? [zlib.createInflateRaw()] : []), counter, openSink()];
  try {
    await pipeline(...stages);
  } catch (error) {
    if (error instanceof UnsafeZipError || error.code === "ENAMETOOLONG") throw error;
    throw damaged(entry.entryName);
  }
  if (produced !== Number(header.size) || (typeof header.crc === "number" && crc >>> 0 !== header.crc >>> 0)) {
    throw damaged(entry.entryName);
  }
  return produced;
}

/**
 * Read one metadata entry (a manifest, a theme.json) into memory, within the
 * ZIP's budget and at most a size no real metadata file comes near.
 *
 * @param {object} entry - adm-zip entry
 * @param {number} zipSizeBytes - size of the ZIP file on disk
 * @returns {Promise<Buffer>}
 */
export async function readZipEntry(entry, zipSizeBytes) {
  const chunks = [];
  const collect = new Transform({
    transform(chunk, _encoding, callback) {
      chunks.push(chunk);
      callback();
    },
  });
  const limit = Math.min(unpackBudget(zipSizeBytes), MAX_METADATA_BYTES);
  const tooLarge = () =>
    limit === MAX_METADATA_BYTES
      ? new UnsafeZipError(`${entry.entryName} in this ZIP file is too large to be what it claims.`)
      : new UnsafeZipError(ZIP_BOMB_MESSAGE);
  await streamEntry(entry, limit, () => collect, { onTooLarge: tooLarge });
  return Buffer.concat(chunks);
}

/** The disk has its own limits: a name of 255 characters on most, and a longest path that includes the app's own folder. */
export function refuseLongName(error) {
  if (error.code !== "ENAMETOOLONG") throw error;
  throw new UnsafeZipError("This ZIP file contains a name or path too long for this computer. Shorten it and make the ZIP file again.");
}

/**
 * Where an entry lands under `root`, and its path relative to it with `/`
 * separators. An entry name has to be the plain path itself: a `.` or `..`
 * segment or an empty one (`a//b`, a leading `/`) would let one name stand for
 * another — slip past a check made on the name, or overwrite a file another
 * entry already wrote. `\` counts as a folder separator, as it did for adm-zip.
 */
function entryTarget(root, entryName) {
  // Some older Windows tools write `\` between folders; adm-zip read those as
  // folders too, so they are read the same way here.
  const segments = entryName.split("\\").join("/").split("/");
  if (segments.at(-1) === "") segments.pop(); // a directory entry's trailing slash
  if (!segments.length || segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new UnsafeZipError(`This ZIP file contains an unsafe path: ${entryName}`);
  }
  const target = path.resolve(root, ...segments);
  if (!isWithinDirectory(target, root)) {
    throw new UnsafeZipError(`This ZIP file contains an unsafe path: ${entryName}`);
  }
  return { target, relative: path.relative(root, target).split(path.sep).join("/") };
}

/**
 * Unpack an adm-zip archive into `destDir`, entry by entry, refusing it once
 * the bytes it unpacks to pass {@link MAX_COMPRESSION_RATIO} times the ZIP's own
 * size, or one JSON file is too large to read (see `fileLimit`). Every entry must
 * land inside `destDir` under its own plain name, and no two entries may write
 * the same file. Symlink entries are written as plain
 * files, as adm-zip itself does.
 *
 * A refusal throws {@link UnsafeZipError}; files already written stay in
 * `destDir` for the caller's cleanup, which already removes it on failure.
 *
 * @param {object} zip - adm-zip instance
 * @param {number} zipSizeBytes - size of the ZIP file on disk
 * @param {string} destDir
 * @param {{ skip?: (relativePath: string) => boolean, projectBackup?: boolean }} [options]
 *   `skip`: entries to leave out, by their path inside the ZIP. `projectBackup`:
 *   the ZIP is a project's, so its `uploads/` holds the user's own files
 */
export async function extractZipSafely(zip, zipSizeBytes, destDir, { skip, projectBackup = false } = {}) {
  const budget = unpackBudget(zipSizeBytes);
  let entries;
  try {
    entries = zip.getEntries();
  } catch {
    throw new UnsafeZipError("This file is not a readable ZIP file.");
  }

  // A first look at what the ZIP claims, so an honest bomb is refused before
  // a byte is written. A false claim is caught below, on the real bytes.
  const claimed = entries.reduce((sum, entry) => sum + (Number(entry.header.size) || 0), 0);
  if (claimed > budget) throw new UnsafeZipError(ZIP_BOMB_MESSAGE);

  const root = path.resolve(destDir);
  await fs.ensureDir(root);
  const written = new Set();
  let total = 0;

  for (const entry of entries) {
    const { target, relative } = entryTarget(root, entry.entryName);
    if (skip?.(relative)) continue;
    if (entry.isDirectory) {
      await fs.ensureDir(target).catch(refuseLongName);
      continue;
    }
    // Case-insensitively, as the user's disk may be.
    const key = target.toLowerCase();
    if (written.has(key)) throw new UnsafeZipError(`This ZIP file contains the same file twice: ${entry.entryName}`);
    written.add(key);

    await fs.ensureDir(path.dirname(target)).catch(refuseLongName);
    total += await streamEntry(entry, budget - total, () => fs.createWriteStream(target), {
      checkChunk: sizeCheck(relative, fileLimit(relative, projectBackup)),
    }).catch(refuseLongName);
  }
}
