import { categories } from "./types.js";
import type { Report } from "./types.js";

function printable(path: string): string {
  return path.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, c =>
    `\\u{${c.codePointAt(0)!.toString(16)}}`);
}

export function textReport(report: Report, details = false): string {
  const lines = [
    "Patrol Officer Cassius",
    `Total: ${report.total}/100 - ${report.verdict}`,
    ...categories.map(c => `- ${c}: ${report.scores[c]}/10`),
    `What it does: ${report.what}`,
    `Cassius says: ${report.says}`
  ];

  if (details) {
    lines.push("", "Details:");
    lines.push(`- Text files inspected: ${report.files}`);
    lines.push(`- Bytes considered: ${report.bytes}`);
    lines.push(`- AI review: ${report.ai}`);
    if (report.aiProvider) lines.push(`- AI provider: ${report.aiProvider}`);
    if (report.aiModel) lines.push(`- AI model: ${report.aiModel}`);
    if (report.aiUsage) {
      lines.push(`- AI usage: ${report.aiUsage.inputTokens} input tokens, ${report.aiUsage.outputTokens} output tokens`);
    }
    if (report.commit) lines.push(`- Commit: ${report.commit}`);
    if (report.archiveSha256) lines.push(`- Archive SHA-256: ${report.archiveSha256}`);
    for (const note of report.notes) lines.push(`- ${note}`);
    for (const f of report.findings) {
      lines.push(`- ${printable(f.file)}:${f.line} [${f.id}] ${f.message}`);
    }
    if (!report.findings.length) lines.push("- No deterministic findings.");
  }

  return lines.join("\n");
}
