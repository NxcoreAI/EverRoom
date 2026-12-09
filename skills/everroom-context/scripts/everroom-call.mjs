#!/usr/bin/env node
/**
 * 零依赖 EverRoom MCP JSON-RPC 客户端脚本（Node.js >= 20）。
 * 用法：
 *   EVERROOM_TOKEN=evr_xxx node everroom-call.mjs tools
 *   EVERROOM_TOKEN=evr_xxx node everroom-call.mjs call everroom_get_profile '{}'
 *   EVERROOM_TOKEN=evr_xxx node everroom-call.mjs resources
 *   EVERROOM_TOKEN=evr_xxx node everroom-call.mjs read everroom://diary/2026-12-07
 */

const url = process.env.EVERROOM_URL || "http://127.0.0.1:8790/v1/mcp/agents";
const token = process.env.EVERROOM_TOKEN || "";

if (!token) {
  console.error("Error: EVERROOM_TOKEN environment variable is required.");
  console.error("Example: EVERROOM_TOKEN=evr_... EVERROOM_URL=" + url + " node everroom-call.mjs tools");
  process.exit(2);
}

const [, , cmd, arg1, arg2] = process.argv;

function buildRequest() {
  if (cmd === "tools") {
    return { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
  }
  if (cmd === "resources") {
    return { jsonrpc: "2.0", id: 1, method: "resources/list", params: {} };
  }
  if (cmd === "read") {
    if (!arg1) {
      console.error("Usage: everroom-call.mjs read <uri>");
      process.exit(2);
    }
    return { jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: arg1 } };
  }
  if (cmd === "call") {
    if (!arg1) {
      console.error("Usage: everroom-call.mjs call <toolName> [jsonArgs]");
      process.exit(2);
    }
    let parsedArgs = {};
    if (arg2) {
      try {
        parsedArgs = JSON.parse(arg2);
      } catch (err) {
        console.error("Invalid JSON args:", err instanceof Error ? err.message : String(err));
        process.exit(2);
      }
    }
    return {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: arg1, arguments: parsedArgs },
    };
  }
  console.error("Unknown command. Use: tools | call <toolName> [jsonArgs] | resources | read <uri>");
  process.exit(2);
}

const body = buildRequest();
const response = await fetch(url, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
  },
  body: JSON.stringify(body),
});

const raw = await response.text();
if (!response.ok) {
  console.error(`HTTP ${response.status}: ${raw}`);
  process.exit(1);
}

let payload;
try {
  payload = JSON.parse(raw);
} catch {
  console.log(raw);
  process.exit(0);
}

const message = Array.isArray(payload) ? payload[0] : payload;
if (message && message.error) {
  console.error(JSON.stringify(message.error, null, 2));
  process.exit(1);
}
const result = message && typeof message === "object" && "result" in message ? message.result : message;
if (result && typeof result === "object" && "structuredContent" in result && result.structuredContent !== undefined) {
  console.log(JSON.stringify(result.structuredContent, null, 2));
  if (result.isError) process.exit(1);
} else {
  console.log(JSON.stringify(result, null, 2));
}
