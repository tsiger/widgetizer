import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { clientLabel, connectionDetails, quotePosix, quotePowerShell } from "../connect.js";
import { RELAY_VERSION, isOlderVersion } from "../protocol.js";

describe("connection details", () => {
  it("builds a Codex command PowerShell reads back exactly", () => {
    const launch = {
      command: "C:\\Users\\O'Brien\\AppData\\Local\\Programs\\Widgetizer\\resources\\relay\\node.exe",
      args: ["C:\\Users\\O'Brien\\…\\relay\\widgetizer-mcp.mjs", "--data-root", "C:\\Users\\O'Brien\\AppData\\Roaming\\Widgetizer\\data"],
    };
    const details = connectionDetails(launch, { platform: "win32" });
    expect(details.codexCommand).toBe(
      "codex mcp add widgetizer '--' " +
        "'C:\\Users\\O''Brien\\AppData\\Local\\Programs\\Widgetizer\\resources\\relay\\node.exe' " +
        "'C:\\Users\\O''Brien\\…\\relay\\widgetizer-mcp.mjs' '--data-root' " +
        "'C:\\Users\\O''Brien\\AppData\\Roaming\\Widgetizer\\data'",
    );
    expect(details.command).toBe(launch.command);
    expect(details.args).toEqual(launch.args);
  });

  it("quotes for a POSIX shell only where needed", () => {
    expect(quotePosix("/Applications/Widgetizer.app/Contents/Resources/relay/node")).toBe(
      "/Applications/Widgetizer.app/Contents/Resources/relay/node",
    );
    expect(quotePosix("/Users/me/Library/Application Support/Widgetizer/data")).toBe("'/Users/me/Library/Application Support/Widgetizer/data'");
    expect(quotePosix("it's")).toBe("'it'\\''s'");
    expect(quotePowerShell("$HOME `x`")).toBe("'$HOME `x`'");
  });

  it("writes JSON that parses back to the same values", () => {
    const launch = { command: "C:/relay/node.exe", args: ['C:/a "b"/x.mjs', "--data-root", "C:/data"] };
    expect(JSON.parse(connectionDetails(launch, { platform: "win32" }).json)).toEqual({ mcpServers: { widgetizer: launch } });
  });

  it("keeps the double dash on macOS unquoted, where shells pass it through", () => {
    const details = connectionDetails({ command: "/r/node", args: ["/r/x.mjs"] }, { platform: "darwin" });
    expect(details.codexCommand).toBe("codex mcp add widgetizer -- /r/node /r/x.mjs");
    expect(details.shell).toBe("posix");
  });

  it("offers nothing when there is no relay to launch", () => {
    expect(connectionDetails(null)).toBeNull();
  });

  it("names known clients and leaves others as reported", () => {
    expect(clientLabel("claude-ai")).toBe("Claude desktop app");
    expect(clientLabel("codex-mcp-client")).toBe("Codex");
    expect(clientLabel("Some Assistant")).toBe("Some Assistant");
    expect(clientLabel("unknown")).toBeNull();
    expect(clientLabel("")).toBeNull();
  });
});

describe("relay versions", () => {
  it("compares dotted releases", () => {
    expect(isOlderVersion("0.1.0", "0.2.0")).toBe(true);
    expect(isOlderVersion("0.10.0", "0.9.0")).toBe(false);
    expect(isOlderVersion("1.0", "1.0.0")).toBe(false);
    expect(isOlderVersion("0.2.0", "0.2.0")).toBe(false);
    expect(isOlderVersion("", "0.2.0")).toBe(true);
    expect(isOlderVersion("weird", "0.2.0")).toBe(true);
  });

  it("matches the relay package's version", () => {
    const pkg = JSON.parse(readFileSync(new URL("../../../mcp/package.json", import.meta.url), "utf8"));
    expect(pkg.version).toBe(RELAY_VERSION);
  });
});
