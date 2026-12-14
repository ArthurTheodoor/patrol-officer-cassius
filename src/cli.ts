#!/usr/bin/env node
import { check } from "./check.js";
import { textReport } from "./report.js";
import { InputError } from "./types.js";

const usage = "Usage: cassius check <github-url|path> [--details] [--json] [--ai|--no-ai]";

const help = [
  usage,
  "",
  "Static inspection only. Target code is never executed or installed.",
  "",
  "--details  Show findings, coverage, provider and available token usage.",
  "--json     Return the full report and agentBrief for an existing agent.",
  "--ai       Request optional AI review using your own provider account.",
  "--no-ai    Disable AI review, including CASSIUS_AI=1.",
  "--         Treat remaining arguments as literal paths.",
  "",
  "AI review is off by default. CASSIUS_AI=1 explicitly enables it.",
  "Local inspection needs no API key or network connection."
].join("\n");

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args[0] === "--help" || args[0] === "-h") {
    console.log(help);
    return 0;
  }

  if (args.shift() !== "check") throw new InputError(usage);
  let target: string | undefined;
  let details = false;
  let json = false;
  let enableAi = false;
  let disableAi = false;
  let positional = false;

  for (const arg of args) {
    if (!positional && arg === "--") positional = true;
    else if (!positional && arg === "--details") details = true;
    else if (!positional && arg === "--json") json = true;
    else if (!positional && arg === "--ai") enableAi = true;
    else if (!positional && arg === "--no-ai") disableAi = true;
    else if (!positional && arg.startsWith("-")) throw new InputError(usage);
    else if (target !== undefined) throw new InputError(usage);
    else target = arg;
  }

  if (!target) throw new InputError(usage);

  // Off always wins, including when both flags are supplied.
  const ai = disableAi ? false : enableAi ? true : undefined;
  const report = await check(target, { ai });

  console.log(json ? JSON.stringify(report, null, 2) : textReport(report, details));
  return { SAFE: 0, CAUTION: 1, DANGEROUS: 2 }[report.verdict];
}

try {
  process.exitCode = await main();
} catch (error) {
  const message = error instanceof InputError ? error.message : "Inspection failed.";
  if (process.argv.slice(2).includes("--json")) {
    console.error(JSON.stringify({ error: message }));
  } else {
    console.error(`Cassius: ${message}`);
  }
  process.exitCode = 3;
}
