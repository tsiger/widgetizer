import fs from "node:fs";

// The desktop app's log file. A failed open or write (a full disk, a folder the
// app may no longer write to) arrives later as the stream's "error" event, not
// as a throw. Without a listener it becomes an uncaught exception and shows the
// app's error dialog; here file logging stops instead, and the console says so
// once.
export function openLogFile(filePath, { reportError = console.error } = {}) {
  let stream = fs.createWriteStream(filePath, { flags: "a" });
  stream.on("error", (err) => {
    if (!stream) return;
    stream = null;
    reportError(`Logging to ${filePath} stopped: ${err.message}`);
  });

  return {
    write(text) {
      stream?.write(text);
    },
    close() {
      const open = stream;
      stream = null;
      open?.end();
    },
  };
}
