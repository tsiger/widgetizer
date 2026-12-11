import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openLogFile } from "./logFile.js";

let dir;
let openSync;
let closeSync;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "widgetizer-log-"));
  openSync = vi.spyOn(fs, "openSync");
  closeSync = vi.spyOn(fs, "closeSync");
});

afterEach(() => {
  // The app keeps a working log file open until it exits; Windows can't be
  // relied on to remove a folder with an open file in it.
  const opened = openSync.mock.results.filter(({ type }) => type === "return").map(({ value }) => value);
  const closed = closeSync.mock.calls.map(([fd]) => fd);
  vi.restoreAllMocks();
  for (const fd of opened) if (!closed.includes(fd)) fs.closeSync(fd);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("openLogFile", () => {
  it("appends each line to the file straight away", () => {
    const file = path.join(dir, "widgetizer.log");
    openLogFile(file).write("earlier run\n");
    const log = openLogFile(file);

    log.write("one\n");
    expect(fs.readFileSync(file, "utf8")).toBe("earlier run\none\n");
    log.write("two\n");
    expect(fs.readFileSync(file, "utf8")).toBe("earlier run\none\ntwo\n");
  });

  it("logs nothing, and reports it once, when the file can't be opened", () => {
    const folder = path.join(dir, "missing-folder");
    const file = path.join(folder, "widgetizer.log");
    const reportError = vi.fn();

    const log = openLogFile(file, { reportError });
    fs.mkdirSync(folder);
    log.write("one\n");
    log.write("two\n");

    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError.mock.calls[0][0]).toMatch(/Logging to .* stopped: ENOENT/);
    expect(fs.existsSync(file)).toBe(false);
  });

  it("stops, closes the file and reports it once when a write fails (a full disk)", () => {
    const file = path.join(dir, "widgetizer.log");
    const reportError = vi.fn();
    const log = openLogFile(file, { reportError });
    log.write("one\n");

    const fullDisk = vi.spyOn(fs, "appendFileSync").mockImplementation(() => {
      throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    });
    log.write("two\n");
    fullDisk.mockRestore();
    log.write("three\n");

    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError.mock.calls[0][0]).toContain("ENOSPC");
    expect(closeSync).toHaveBeenCalledExactlyOnceWith(openSync.mock.results[0].value);
    expect(fs.readFileSync(file, "utf8")).toBe("one\n");
  });
});
