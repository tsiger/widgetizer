#!/usr/bin/env node
// stdout carries MCP messages only; anything for humans goes to stderr.
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { RELAY_VERSION } from "@widgetizer/assistant/protocol";
import { createRelay, resolveDataRoot } from "../src/index.js";

let bridge;
const stdio = serveStdio(async () => {
  // A discovery probe can fall back to initialize on the same pipe.
  await bridge?.close();
  const relay = await createRelay({ dataRoot: resolveDataRoot(), version: RELAY_VERSION });
  bridge = relay.bridge;
  return relay.server;
});

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  await stdio.close();
  await bridge?.close();
  process.exit(0);
}

process.stdin.on("end", shutdown);
process.stdin.on("close", shutdown);
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
