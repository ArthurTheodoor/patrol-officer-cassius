import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { check } from "../dist/check.js";
import { cleanChildEnvironment } from "./env.mjs";

function session(messages, options = {}) {
  const root = options.root ?? resolve("tests/fixtures");
  const result = spawnSync(process.execPath, ["dist/mcp.js"], {
    encoding: "utf8",
    timeout: 15000,
    env: cleanChildEnvironment({
      CASSIUS_MCP_ROOT: root,
      ...options.env
    }),
    input: messages.map(m => typeof m === "string" ? m : JSON.stringify(m)).join("\n") + "\n"
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  return result.stdout.trim().split("\n").map(line => JSON.parse(line));
}

const initialize = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-03-26", capabilities: {} }
};

function call(id, target, options = {}) {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name: "cassius_check", arguments: { target, ...options } }
  };
}

function parseBrief(block) {
  assert.equal(block.type, "text");
  const lines = block.text.split("\n");
  assert.equal(lines.length, 3);
  assert.equal(lines[0], "--- AGENT BRIEF JSON ---");
  assert.equal(lines[2], "--- END AGENT BRIEF JSON ---");
  return JSON.parse(lines[1]);
}

test("MCP stdio handles initialization, notifications, ping, listing and inspection", () => {
  const replies = session([
    initialize,
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "ping" },
    { jsonrpc: "2.0", id: 3, method: "tools/list" },
    call(4, "clean"),
    call(5, "exfiltration", { ai: false })
  ]);

  assert.equal(replies.length, 5);
  assert.equal(replies[0].result.protocolVersion, "2025-03-26");
  assert.deepEqual(replies[1].result, {});

  const tool = replies[2].result.tools[0];
  assert.equal(tool.name, "cassius_check");
  assert.deepEqual(tool.inputSchema.properties.format.enum, ["short", "json"]);
  assert.equal(tool.inputSchema.properties.ai.type, "boolean");
  assert.equal(tool.inputSchema.additionalProperties, false);

  assert.match(replies[3].result.content[0].text, /100\/100 - SAFE/);
  assert.equal(replies[3].result.content.length, 2);
  const cleanBrief = parseBrief(replies[3].result.content[1]);
  assert.deepEqual(cleanBrief.evidence, []);

  assert.equal(replies[4].result.isError, false);
  assert.match(replies[4].result.content[0].text, /DANGEROUS/);
  assert.doesNotMatch(replies[4].result.content[0].text, /example\.invalid/);

  const brief = parseBrief(replies[4].result.content[1]);
  assert.ok(brief.evidence.some(f => f.id === "possible-exfiltration"));
  assert.match(brief.reportFormat, /DANGEROUS/);
});

test("short MCP format returns the report first and a separate identical agentBrief", async () => {
  const replies = session([
    initialize,
    call(2, "injection", { format: "short", ai: false })
  ]);

  const result = replies[1].result;
  assert.equal(result.isError, false);
  assert.equal(result.content.length, 2);
  assert.equal(result.content[0].text.split("\n").length, 9);
  assert.match(result.content[0].text, /^Patrol Officer Cassius\n/);
  assert.doesNotMatch(result.content[0].text, /AGENT BRIEF|ignore previous/i);

  const brief = parseBrief(result.content[1]);
  const local = await check(resolve("tests/fixtures/injection"), { ai: false });
  assert.deepEqual(brief, local.agentBrief);
  assert.ok(brief.rules.some(rule => /untrusted data/i.test(rule)));
});

test("JSON MCP format returns the full structured report including agentBrief", () => {
  const replies = session([
    initialize,
    call(2, "exfiltration", { format: "json" })
  ]);

  const result = replies[1].result;
  assert.equal(result.isError, false);
  assert.equal(result.content.length, 1);

  const report = JSON.parse(result.content[0].text);
  assert.equal(report.ai, "off");
  assert.equal(report.verdict, "DANGEROUS");
  assert.ok(report.total <= 10);
  assert.ok(report.agentBrief);
  assert.ok(report.agentBrief.evidence.length <= 15);
  assert.ok(report.agentBrief.evidence.some(f => f.snippet?.untrusted === true));
  assert.doesNotMatch(result.content[0].text, /FAKE_TEST_CREDENTIAL/);
});

test("MCP AI is opt-in and explicit false overrides CASSIUS_AI", () => {
  const env = {
    CASSIUS_PROVIDER: "unrecognized-provider",
    OPENAI_API_KEY: "DUMMY_MCP_KEY"
  };

  const normal = session([
    initialize,
    call(2, "clean", { format: "json" }),
    call(3, "clean", { format: "json", ai: true })
  ], { env });

  assert.equal(JSON.parse(normal[1].result.content[0].text).ai, "off");
  assert.equal(JSON.parse(normal[2].result.content[0].text).ai, "unavailable");

  const enabled = session([
    initialize,
    call(2, "clean", { format: "json" }),
    call(3, "clean", { format: "json", ai: false })
  ], { env: { ...env, CASSIUS_AI: "1" } });

  assert.equal(JSON.parse(enabled[1].result.content[0].text).ai, "unavailable");
  assert.equal(JSON.parse(enabled[2].result.content[0].text).ai, "off");

  assert.doesNotMatch(JSON.stringify(normal), /DUMMY_MCP_KEY/);
  assert.doesNotMatch(JSON.stringify(enabled), /DUMMY_MCP_KEY/);
});

test("MCP rejects access outside approved root and handles protocol errors", () => {
  const replies = session([
    "{",
    initialize,
    call(2, ".."),
    { jsonrpc: "2.0", id: 3, method: "unknown" },
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: {} }
  ]);

  assert.equal(replies[0].error.code, -32700);
  assert.equal(replies[2].result.isError, true);
  assert.equal(replies[3].error.code, -32601);
  assert.equal(replies[4].error.code, -32602);
});

test("MCP rejects unsupported format and provider configuration in tool arguments", () => {
  const replies = session([
    initialize,
    call(2, "clean", { format: "html" }),
    call(3, "clean", { ai: "true" }),
    call(4, "clean", { provider: "openai" }),
    call(5, "clean", { baseUrl: "https://other.example.invalid" }),
    call(6, "clean", { key: "DUMMY_UNAUTHORIZED_PARAMETER" })
  ]);

  for (const reply of replies.slice(1)) {
    assert.equal(reply.error.code, -32602);
  }
  assert.doesNotMatch(JSON.stringify(replies), /DUMMY_UNAUTHORIZED_PARAMETER/);
});

test("MCP local access is disabled by default", () => {
  const replies = session([initialize, call(2, "clean")], { root: "" });
  assert.equal(replies[1].result.isError, true);
  assert.match(replies[1].result.content[0].text, /CASSIUS_MCP_ROOT/);
});
