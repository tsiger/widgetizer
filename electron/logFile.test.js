import { describe, it, expect, vi, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openLogFile } from "./logFile.js";

const tempDirs = [];
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "widgetizer-log-"));
  tempDirs.push(dir);
  return dir;
};
const nextTick = () => new Promise((resolve) => setImmediate(resolve));

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("openLogFile", () => {
  it("appends lines to the log file and finishes it on close", async () => {
    const file = path.join(tempDir(), "widgetizer.log");
    fs.writeFileSync(file, "earlier\n");
    const log = openLogFile(file);
    log.write("one\n");
    log.write("two\n");
    log.close();
    log.write("after close\n");
    await vi.waitFor(() => expect(fs.readFileSync(file, "utf8")).toBe("earlier\none\ntwo\n"));
  });

  it("stops file logging, without an uncaught exception, when the file cannot be opened", async () => {
    const reportError = vi.fn();
    const uncaught = vi.fn();
    process.on("uncaughtException", uncaught);
    try {
      const log = openLogFile(path.join(tempDir(), "missing-folder", "widgetizer.log"), { reportError });
      log.write("lost\n");
      await vi.waitFor(() => expect(reportError).toHaveBeenCalledTimes(1));
      log.write("still fine\n");
      log.close();
      await nextTick();
      expect(uncaught).not.toHaveBeenCalled();
      expect(reportError.mock.calls[0][0]).toMatch(/Logging to .* stopped: ENOENT/);
    } finally {
      process.off("uncaughtException", uncaught);
    }
  });

  it("stops writing and reports once when a write fails (a full disk)", () => {
    const stream = Object.assign(new EventEmitter(), { write: vi.fn(), end: vi.fn() });
    vi.spyOn(fs, "createWriteStream").mockReturnValue(stream);
    const reportError = vi.fn();
    const log = openLogFile("widgetizer.log", { reportError });

    log.write("one\n");
    stream.emit("error", Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" }));
    stream.emit("error", new Error("again"));
    log.write("two\n");
    log.close();

    expect(stream.write).toHaveBeenCalledTimes(1);
    expect(stream.end).not.toHaveBeenCalled();
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError.mock.calls[0][0]).toContain("ENOSPC");
  });
});
