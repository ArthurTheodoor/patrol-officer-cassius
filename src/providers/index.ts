import { providers } from "../types.js";
import type { AiUsage, Provider } from "../types.js";

export interface ProviderConfig {
  provider: Provider;
  model: string;
  key: string;
  endpoint: string;
}

export interface ProviderInput {
  system: string;
  evidence: string;
}

export interface ProviderResult {
  value: unknown;
  usage?: AiUsage;
}

const defaults: Record<Provider, string> = {
  openai: "gpt-6.3-astra",
  anthropic: "claude-sonnet-4-5",
  xai: "grok-4",
  gemini: "gemini-2.5-flash",
  "openai-compatible": ""
};

const keyNames: Record<Provider, string> = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  xai: "XAI_API_KEY",
  gemini: "GEMINI_API_KEY",
  "openai-compatible": "OPENAI_API_KEY"
};

const schema = {
  type: "object",
  additionalProperties: false,
  properties: {
    what: { type: "string", maxLength: 160 },
    says: { type: "string", maxLength: 160 },
    risk: {
      type: "string",
      enum: ["unchanged", "caution", "dangerous"]
    }
  },
  required: ["what", "says", "risk"]
} as const;

const geminiSchema = {
  type: "OBJECT",
  properties: {
    what: { type: "STRING", description: "At most 160 printable ASCII characters." },
    says: { type: "STRING", description: "At most 160 printable ASCII characters." },
    risk: {
      type: "STRING",
      enum: ["unchanged", "caution", "dangerous"]
    }
  },
  required: ["what", "says", "risk"]
} as const;

const maxResponseBytes = 256 * 1024;

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validBase(raw: string): string | undefined {
  if (!raw || raw.length > 2048 ||
      /[\s\\?#\x00-\x1f\x7f]/.test(raw) ||
      !/^https?:\/\//i.test(raw)) {
    return;
  }

  try {
    const url = new URL(raw);
    if (url.username || url.password || !url.hostname) return;
    if (url.protocol !== "https:" && url.protocol !== "http:") return;

    if (url.protocol === "http:") {
      // Require an explicit literal loopback host, not an alternate numeric
      // representation that URL normalization might turn into loopback.
      if (!/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/|$)/i.test(raw)) return;
      if (url.hostname !== "localhost" && url.hostname !== "127.0.0.1") return;
    }

    const path = url.pathname.replace(/\/+$/, "");
    if (/%(?:2f|5c|00|0d|0a)/i.test(path)) return;
    return `${url.origin}${path}`;
  } catch {
    return;
  }
}

// This function is deliberately called only after explicit AI opt-in.
// It never reads keys for providers other than the selected provider.
export function providerConfig(
  env: NodeJS.ProcessEnv = process.env
): ProviderConfig | undefined {
  const requested = (env.CASSIUS_PROVIDER ?? "openai").trim().toLowerCase();
  if (!providers.includes(requested as Provider)) return;
  const provider = requested as Provider;
  const model = (env.CASSIUS_MODEL || defaults[provider]).trim();

  // Model names are configuration, never arbitrary URLs or request paths.
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/.test(model)) return;
  if (model.includes("..") || model.includes("//")) return;
  if (provider === "gemini" && !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(model)) return;

  let endpoint: string;
  const customBase = env.CASSIUS_BASE_URL;

  if (provider === "anthropic") {
    if (customBase !== undefined) return;
    endpoint = "https://api.anthropic.com/v1/messages";
  } else if (provider === "gemini") {
    if (customBase !== undefined) return;
    endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  } else {
    const defaultBase = provider === "openai"
      ? "https://api.openai.com/v1"
      : provider === "xai"
        ? "https://api.x.ai/v1"
        : "";

    const base = validBase(customBase ?? defaultBase);
    if (!base) return;
    endpoint = `${base}/chat/completions`;
  }

  const key = (env.CASSIUS_API_KEY || env[keyNames[provider]] || "").trim();
  if (!key || key.length > 4096 || /[^\x21-\x7e]/.test(key)) return;

  // Reject accidental key placement in displayed configuration or the URL.
  if (model.includes(key) || endpoint.includes(key)) return;

  return { provider, model, key, endpoint };
}

function usage(input: unknown, output: unknown): AiUsage | undefined {
  if (typeof input !== "number" || typeof output !== "number" ||
      !Number.isSafeInteger(input) || !Number.isSafeInteger(output) ||
      input < 0 || output < 0) {
    return;
  }
  return { inputTokens: input, outputTokens: output };
}

function parsedText(value: unknown): unknown {
  if (typeof value !== "string" || !value || value.length > 4096) return;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return;
  }
}

function chatResult(body: Record<string, unknown>): ProviderResult | undefined {
  if (!Array.isArray(body.choices) || body.choices.length !== 1) return;
  const choice: unknown = body.choices[0];
  if (!object(choice) || !object(choice.message)) return;
  if (choice.finish_reason !== undefined && choice.finish_reason !== "stop") return;
  if (choice.message.refusal || choice.message.tool_calls) return;
  const value = parsedText(choice.message.content);
  if (!object(value)) return;
  const counts = object(body.usage)
    ? usage(body.usage.prompt_tokens, body.usage.completion_tokens)
    : undefined;
  return { value, ...(counts ? { usage: counts } : {}) };
}

function anthropicResult(body: Record<string, unknown>): ProviderResult | undefined {
  if (!Array.isArray(body.content) || body.stop_reason !== "tool_use") return;
  const calls = body.content.filter((part: unknown) =>
    object(part) && part.type === "tool_use"
  );
  if (calls.length !== 1) return;
  const call: unknown = calls[0];
  if (!object(call) || call.name !== "cassius_review" || !object(call.input)) return;
  const counts = object(body.usage)
    ? usage(body.usage.input_tokens, body.usage.output_tokens)
    : undefined;
  return { value: call.input, ...(counts ? { usage: counts } : {}) };
}

function geminiResult(body: Record<string, unknown>): ProviderResult | undefined {
  if (!Array.isArray(body.candidates) || body.candidates.length !== 1) return;
  const candidate: unknown = body.candidates[0];
  if (!object(candidate) || candidate.finishReason !== "STOP" ||
      !object(candidate.content) || !Array.isArray(candidate.content.parts)) {
    return;
  }
  const parts = candidate.content.parts;
  if (parts.length !== 1 || !object(parts[0])) return;
  const value = parsedText(parts[0].text);
  if (!object(value)) return;

  const metadata = body.usageMetadata;
  let counts: AiUsage | undefined;
  if (object(metadata)) {
    const output = metadata.candidatesTokenCount;
    const thoughts = metadata.thoughtsTokenCount;
    if (typeof output === "number" &&
        (thoughts === undefined ||
          (typeof thoughts === "number" && Number.isSafeInteger(thoughts) && thoughts >= 0))) {
      counts = usage(metadata.promptTokenCount, output + (thoughts ?? 0));
    }
  }
  return { value, ...(counts ? { usage: counts } : {}) };
}

async function readResponse(response: Response): Promise<Record<string, unknown> | undefined> {
  if (!response.body) return;
  if (Number(response.headers.get("content-length")) > maxResponseBytes) {
    await response.body.cancel();
    return;
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxResponseBytes) {
        await reader.cancel();
        return;
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  const parsed: unknown = JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
  return object(parsed) ? parsed : undefined;
}

function headersFor(config: ProviderConfig): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json"
  };
  if (config.provider === "anthropic") {
    headers["x-api-key"] = config.key;
    headers["anthropic-version"] = "2023-06-01";
  } else if (config.provider === "gemini") {
    headers["x-goog-api-key"] = config.key;
  } else {
    headers.Authorization = `Bearer ${config.key}`;
  }
  return headers;
}

function requestBody(
  config: ProviderConfig,
  input: ProviderInput,
  jsonObject = false
): Record<string, unknown> {
  if (config.provider === "anthropic") {
    return {
      model: config.model,
      max_tokens: 512,
      system: input.system,
      messages: [{ role: "user", content: input.evidence }],
      tools: [{
        name: "cassius_review",
        description: "Return the two security remarks and risk assessment as structured data.",
        input_schema: schema
      }],
      tool_choice: {
        type: "tool",
        name: "cassius_review",
        disable_parallel_tool_use: true
      }
    };
  }

  if (config.provider === "gemini") {
    return {
      systemInstruction: { parts: [{ text: input.system }] },
      contents: [{
        role: "user",
        parts: [{ text: input.evidence }]
      }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: geminiSchema,
        maxOutputTokens: 2048
      }
    };
  }

  const system = jsonObject
    ? `${input.system} Return only a JSON object matching this schema: ${JSON.stringify(schema)}`
    : input.system;

  return {
    model: config.model,
    messages: [
      { role: "system", content: system },
      { role: "user", content: input.evidence }
    ],
    ...(config.provider === "openai" ? { store: false } : {}),
    response_format: jsonObject
      ? { type: "json_object" }
      : {
          type: "json_schema",
          json_schema: {
            name: "cassius_review",
            strict: true,
            schema
          }
        }
  };
}

// Only the explicitly configured endpoint receives authentication headers.
// No redirects, alternate providers or alternate hosts are attempted.
// A compatible JSON-mode retry shares the original 20-second time budget.
export async function requestProvider(
  config: ProviderConfig,
  input: ProviderInput
): Promise<ProviderResult | undefined> {
  try {
    const signal = AbortSignal.timeout(20000);
    const send = (jsonObject: boolean) => fetch(config.endpoint, {
      method: "POST",
      redirect: "error",
      signal,
      headers: headersFor(config),
      body: JSON.stringify(requestBody(config, input, jsonObject))
    });

    let response = await send(false);

    if (response.redirected ||
        (response.url && response.url !== config.endpoint) ||
        (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel();
      return;
    }

    if (config.provider === "openai-compatible" &&
        (response.status === 400 || response.status === 422)) {
      await response.body?.cancel();
      response = await send(true);
    }

    if (!response.ok || response.redirected ||
        (response.url && response.url !== config.endpoint)) {
      await response.body?.cancel();
      return;
    }

    const body = await readResponse(response);
    if (!body) return;

    if (config.provider === "anthropic") return anthropicResult(body);
    if (config.provider === "gemini") return geminiResult(body);
    return chatResult(body);
  } catch {
    // Provider errors may contain authentication headers or entire requests.
    // Never include the original error in reports, thrown errors or logs.
    return;
  }
}
