import { createInterface } from "node:readline";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { realpath, lstat } from "node:fs/promises";
import { check } from "./check.js";
import { textReport } from "./report.js";
import { InputError } from "./types.js";

const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const tool = {
  name: "cassius_check",
  description: "Inspect a public GitHub repository or approved local path without running target code. Returns a short report followed by an agent brief. Use the brief to write the two remarks with your own model. No API key required.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      target: {
        type: "string",
        minLength: 1,
        maxLength: 4096
      },
      ai: {
        type: "boolean",
        description: "Explicitly request optional provider review, or pass false to force deterministic mode. Otherwise CASSIUS_AI controls opt-in."
      },
      format: {
        type: "string",
        enum: ["short", "json"],
        default: "short",
        description: "Short report and agentBrief, or the complete JSON report including agentBrief."
      }
    },
    required: ["target"]
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true
  }
};

type Id = string | number | null;
type Obj = Record<string, unknown>;

function object(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function send(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function failure(id: Id, code: number, message: string): void {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

async function approvedTarget(target: string): Promise<string> {
  if (/^https:\/\//i.test(target)) return target;

  const configured = process.env.CASSIUS_MCP_ROOT;
  if (!configured) {
    throw new InputError("Local MCP scans require CASSIUS_MCP_ROOT.");
  }

  const root = await realpath(configured);
  if (!(await lstat(root)).isDirectory()) throw new InputError("Invalid MCP root.");
  const path = resolve(root, target);
  const info = await lstat(path);
  if (info.isSymbolicLink()) throw new InputError("Symlink targets are not allowed.");

  const actual = await realpath(path);
  const rel = relative(root, actual);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new InputError("Path outside approved MCP root.");
  }

  return actual;
}

let initialized = false;

async function handle(line: string): Promise<void> {
  if (line.length > 65536) {
    failure(null, -32600, "Request too large");
    return;
  }

  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    failure(null, -32700, "Parse error");
    return;
  }

  if (!object(message) || message.jsonrpc !== "2.0" ||
      typeof message.method !== "string") {
    failure(null, -32600, "Invalid Request");
    return;
  }

  const id = message.id;
  if (id === undefined) {
    // JSON-RPC notifications, including notifications/initialized, have no reply.
    return;
  }

  if (id !== null && typeof id !== "string" && typeof id !== "number") {
    failure(null, -32600, "Invalid request id");
    return;
  }

  const reply = (result: unknown) => send({ jsonrpc: "2.0", id, result });
  const params = message.params;

  if (params !== undefined && !object(params)) {
    failure(id, -32602, "Invalid params");
    return;
  }

  if (message.method === "ping") {
    reply({});
    return;
  }

  if (message.method === "initialize") {
    const requested = params?.protocolVersion;
    const protocolVersion = typeof requested === "string" && versions.includes(requested)
      ? requested : versions[0];

    initialized = true;
    reply({
      protocolVersion,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "patrol-officer-cassius", version: "1.0.0" }
    });
    return;
  }

  if (!initialized) {
    failure(id, -32002, "Server not initialized");
    return;
  }

  if (message.method === "tools/list") {
    reply({ tools: [tool] });
    return;
  }

  if (message.method !== "tools/call") {
    failure(id, -32601, "Method not found");
    return;
  }

  const args = params?.arguments;

  if (params?.name !== tool.name || !object(args) ||
      typeof args.target !== "string" || !args.target || args.target.length > 4096 ||
      (args.ai !== undefined && typeof args.ai !== "boolean") ||
      (args.format !== undefined && args.format !== "short" && args.format !== "json") ||
      Object.keys(args).some(k => k !== "target" && k !== "ai" && k !== "format")) {
    failure(id, -32602, "Invalid tool name or arguments");
    return;
  }

  try {
    const target = await approvedTarget(args.target);
    const report = await check(target, {
      ai: typeof args.ai === "boolean" ? args.ai : undefined
    });

    if (args.format === "json") {
      reply({
        content: [
          { type: "text", text: JSON.stringify(report) }
        ],
        isError: false
      });
      return;
    }

    // Separate MCP content blocks keep the display report distinct from
    // machine-readable evidence. Snippets remain explicitly untrusted.
    reply({
      content: [
        { type: "text", text: textReport(report) },
        {
          type: "text",
          text: [
            "--- AGENT BRIEF JSON ---",
            JSON.stringify(report.agentBrief),
            "--- END AGENT BRIEF JSON ---"
          ].join("\n")
        }
      ],
      isError: false
    });
  } catch (error) {
    const text = error instanceof InputError ? error.message : "Inspection failed.";
    reply({ content: [{ type: "text", text }], isError: true });
  }
}

const input = createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
  terminal: false
});

for await (const line of input) {
  if (!line.trim()) continue;
  try {
    await handle(line);
  } catch {
    failure(null, -32603, "Internal error");
  }
}
