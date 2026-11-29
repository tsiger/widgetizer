// What the Connect screen shows: how an assistant launches the relay on this computer.
// No secret goes in here; the relay reads the token from the connection file.

export const SERVER_NAME = "widgetizer";

/** One argument for PowerShell, the default Windows terminal: single quotes expand nothing. */
export function quotePowerShell(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/** One argument for a POSIX shell (macOS Terminal, Linux). */
export function quotePosix(value) {
  const text = String(value);
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(text) ? text : `'${text.replace(/'/g, "'\\''")}'`;
}

/**
 * @param {{ command: string, args: string[] } | null} launch - absolute relay command, or null when this build has none
 * @param {{ platform?: string }} [options]
 */
export function connectionDetails(launch, { platform = process.platform } = {}) {
  if (!launch) return null;
  const { command, args } = launch;
  const windows = platform === "win32";
  // PowerShell takes a bare `--` as its own end-of-parameters marker and drops it
  // before an npm-installed codex.ps1 sees it, so on Windows it is quoted too.
  const quote = windows ? quotePowerShell : quotePosix;
  return {
    name: SERVER_NAME,
    command,
    args: [...args],
    shell: windows ? "powershell" : "posix",
    codexCommand: ["codex", "mcp", "add", SERVER_NAME, ...["--", command, ...args].map(quote)].join(" "),
    json: JSON.stringify({ mcpServers: { [SERVER_NAME]: { command, args } } }, null, 2),
  };
}

const KNOWN_CLIENTS = [
  [/^claude-ai$/i, "Claude desktop app"],
  [/claude-code/i, "Claude Code"],
  [/codex/i, "Codex"],
  [/cursor/i, "Cursor"],
];

/** A friendly name for the MCP client a relay reported, for the "Connected" line. */
export function clientLabel(name) {
  const text = String(name ?? "").trim();
  if (!text || text === "unknown") return null;
  return KNOWN_CLIENTS.find(([pattern]) => pattern.test(text))?.[1] ?? text;
}
