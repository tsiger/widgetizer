// Shared by the app and the relay. Must stay dependency-free: the relay bundles it.

export const BRIDGE_PROTOCOL = Object.freeze({ min: 1, max: 1 });

// The relay this Widgetizer ships. A connected relay reporting an older version was
// installed from an earlier Widgetizer (the Claude extension doesn't update itself),
// so the Connect screen offers to update it. Keep in step with packages/mcp/package.json.
export const RELAY_VERSION = "0.1.0";

export const CONNECTION_FILE_FORMAT = 1;
export const CONNECTION_DIR = "assistant";
export const CONNECTION_FILE = "connection.json";

export const BRIDGE_BASE = "/api/assistant/bridge";
export const EDITOR_CREDENTIAL_HEADER = "x-widgetizer-editor";

export const HEARTBEAT_SECONDS = 15;
export const MISSED_HEARTBEATS = 3;

export const ERROR_CODES = Object.freeze({
  DISABLED: "ASSISTANT_DISABLED",
  TOKEN_INVALID: "ASSISTANT_TOKEN_INVALID",
  SESSION_EXPIRED: "ASSISTANT_SESSION_EXPIRED",
  PROTOCOL: "ASSISTANT_PROTOCOL",
  UNKNOWN_TOOL: "ASSISTANT_UNKNOWN_TOOL",
  INVALID_ARGUMENTS: "ASSISTANT_INVALID_ARGUMENTS",
  TOOL_FAILED: "ASSISTANT_TOOL_FAILED",
});

/**
 * Highest bridge version both sides support, or null when the ranges don't overlap.
 * @param {{ min: number, max: number }} a
 * @param {{ min: number, max: number }} b
 * @returns {number|null}
 */
export function selectBridgeVersion(a, b) {
  const max = Math.min(a.max, b.max);
  return max >= Math.max(a.min, b.min) ? max : null;
}

/**
 * True when `version` is an older dotted release than `current`. Anything that
 * doesn't parse (a missing or odd version) counts as older.
 * @param {string} version
 * @param {string} current
 */
export function isOlderVersion(version, current) {
  const parse = (value) => (/^\d+(\.\d+)*$/.test(String(value ?? "")) ? String(value).split(".").map(Number) : null);
  const a = parse(version);
  const b = parse(current);
  if (!b) return false;
  if (!a) return true;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff < 0;
  }
  return false;
}
