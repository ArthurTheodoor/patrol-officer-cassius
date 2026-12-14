import { categories } from "./types.js";
import type { Evidence, Review, Scores, Verdict } from "./types.js";

const weights = [25, 25, 20, 15, 15] as const;

export function verdictFor(total: number): Verdict {
  if (total >= 85) return "SAFE";
  if (total >= 60) return "CAUTION";
  return "DANGEROUS";
}

export function score(evidence: Evidence, risk: Review["risk"] = "unchanged") {
  const scores = Object.fromEntries(categories.map(c => [c, 10])) as Scores;
  const applied = new Set<string>();
  let cap = evidence.incomplete ? 84 : 100;

  for (const finding of evidence.findings) {
    if (finding.cap !== undefined) cap = Math.min(cap, finding.cap);
    if (applied.has(finding.id)) continue;
    applied.add(finding.id);
    scores[finding.category] = Math.max(0, scores[finding.category] - finding.penalty);
  }
  if (risk === "caution") cap = Math.min(cap, 84);
  if (risk === "dangerous") cap = Math.min(cap, 59);

  const weighted = categories.reduce((sum, category, i) =>
    sum + scores[category] * weights[i]!, 0);
  const total = Math.min(cap, Math.round(weighted / 10));
  return { scores, total, verdict: verdictFor(total) };
}
