export const categories = [
  "Hidden instructions",
  "Data and key access",
  "Network activity",
  "Code transparency",
  "Permissions"
] as const;

export type Category = typeof categories[number];
export type Verdict = "SAFE" | "CAUTION" | "DANGEROUS";
export type Scores = Record<Category, number>;

export const providers = [
  "openai",
  "anthropic",
  "xai",
  "gemini",
  "openai-compatible"
] as const;

export type Provider = typeof providers[number];

export interface Finding {
  id: string;
  category: Category;
  file: string;
  line: number;
  message: string;
  penalty: number;
  cap?: number;
}

export interface UntrustedSnippet {
  untrusted: true;
  text: string;
}

export interface AgentEvidence {
  id: string;
  file: string;
  line: number;
  message: string;
  snippet?: UntrustedSnippet;
}

export interface AgentBrief {
  task: string;
  rules: string[];
  evidence: AgentEvidence[];
  reportFormat: string;
}

export interface Evidence {
  findings: Finding[];
  notes: string[];
  incomplete: boolean;
  files: number;
  bytes: number;
  kinds: string[];
  source: "local" | "github" | "zip";
  commit?: string;
  archiveSha256?: string;
}

export interface AiUsage {
  inputTokens: number;
  outputTokens: number;
}

export type Risk = "unchanged" | "caution" | "dangerous";

export interface Review {
  what: string;
  says: string;
  risk: Risk;
  provider: Provider;
  model: string;
  usage?: AiUsage;
}

export interface Report extends Evidence {
  scores: Scores;
  total: number;
  verdict: Verdict;
  what: string;
  says: string;
  ai: "off" | "used" | "unavailable";
  aiProvider?: Provider;
  aiModel?: string;
  aiUsage?: AiUsage;
  agentBrief: AgentBrief;
}

export const limits = {
  file: 512 * 1024,
  bytes: 12 * 1024 * 1024,
  files: 1500,
  entries: 5000,
  archive: 20 * 1024 * 1024,
  expanded: 48 * 1024 * 1024,
  depth: 48,
  path: 1024,
  findings: 500,
  line: 32768,
  agentEvidence: 15,
  snippet: 120,
  remark: 160
} as const;

export class InputError extends Error {}
