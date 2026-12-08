import fs from "node:fs";

// The desktop app's log file. Each line is written by the time write() returns,
// so nothing is lost when the app quits, including what the updater logs while
// it installs an update during the quit. When the file can't be opened or
// written (a full disk, a folder the app may no longer write to), file logging
// stops and the console says so once.
export function openLogFile(filePath, { reportError = console.error } = {}) {
  let fd = null;
  const stop = (err) => {
    const openFd = fd;
    fd = null;
    if (openFd !== null) {
      try {
        fs.closeSync(openFd);
      } catch {
        // Logging stops either way.
      }
    }
    reportError(`Logging to ${filePath} stopped: ${err.message}`);
  };

  try {
    fd = fs.openSync(filePath, "a");
  } catch (err) {
    stop(err);
  }

  return {
    write(text) {
      if (fd === null) return;
      try {
        fs.appendFileSync(fd, text);
      } catch (err) {
        stop(err);
      }
    },
  };
}
