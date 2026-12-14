import { collect } from "./fetch.js";
import { fallback, review } from "./ai.js";
import { makeAgentBrief } from "./agent.js";
import { snippetsFor } from "./walk.js";
import { score } from "./score.js";
import { limits } from "./types.js";
import type { Report } from "./types.js";

export interface CheckOptions {
  ai?: boolean;
}

export async function check(target: string, options: CheckOptions = {}): Promise<Report> {
  const evidence = await collect(target);

  // Explicit false always wins over CASSIUS_AI=1. In the default path no
  // provider configuration or API key is read.
  const requested = options.ai ?? (process.env.CASSIUS_AI === "1");
  const assessment = requested ? await review(evidence) : undefined;
  const outcome = score(evidence, assessment?.risk);
  const remarks = assessment ?? fallback(evidence, outcome.verdict);
  const ai: Report["ai"] = assessment ? "used" : requested ? "unavailable" : "off";

  if (ai === "unavailable") {
    evidence.notes.push("AI review unavailable; deterministic review used.");
  }
  if (assessment && assessment.risk !== "unchanged") {
    evidence.notes.push(`AI review requested a ${assessment.risk} risk floor.`);
  }

  const prefix = evidence.incomplete ? "Scan incomplete. " : "";
  const says = `${prefix}${remarks.says.slice(0, limits.remark - prefix.length).trimEnd()}`;
  const agentBrief = makeAgentBrief(evidence, outcome, snippetsFor(evidence));

  return {
    ...evidence,
    ...outcome,
    ai,
    ...(assessment ? {
      aiProvider: assessment.provider,
      aiModel: assessment.model
    } : {}),
    ...(assessment?.usage ? { aiUsage: assessment.usage } : {}),
    what: remarks.what,
    says,
    agentBrief
  };
}
