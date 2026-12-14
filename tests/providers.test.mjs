import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { check } from "../dist/check.js";
import { providerConfig } from "../dist/providers/index.js";
import { textReport } from "../dist/report.js";
import {
  clearAiEnvironment,
  mockFetch,
  chatResponse,
  sampleReview
} from "./env.mjs";

const clean = resolve("tests/fixtures/clean");
const dangerous = resolve("tests/fixtures/exfiltration");

const cases = [
  {
    provider: "openai",
    keyName: "OPENAI_API_KEY",
    endpoint: "https://api.openai.com/v1/chat/completions",
    model: "gpt-6.3-astra"
  },
  {
    provider: "anthropic",
    keyName: "ANTHROPIC_API_KEY",
    endpoint: "https://api.anthropic.com/v1/messages",
    model: "claude-sonnet-4-5"
  },
  {
    provider: "xai",
    keyName: "XAI_API_KEY",
    endpoint: "https://api.x.ai/v1/chat/completions",
    model: "grok-4"
  },
  {
    provider: "gemini",
    keyName: "GEMINI_API_KEY",
    endpoint: "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
    model: "gemini-2.5-flash"
  },
  {
    provider: "openai-compatible",
    keyName: "OPENAI_API_KEY",
    endpoint: "https://provider.example.invalid/v1/chat/completions",
    model: "offline-compatible-model",
    base: "https://provider.example.invalid/v1/"
  }
];

function configure(t, item) {
  clearAiEnvironment(t);
  process.env.CASSIUS_PROVIDER = item.provider;
  process.env[item.keyName] = "DUMMY_PROVIDER_TEST_KEY";
  if (item.base) {
    process.env.CASSIUS_BASE_URL = item.base;
    process.env.CASSIUS_MODEL = item.model;
  }
}

function providerResponse(provider, value = sampleReview) {
  if (provider === "anthropic") {
    return {
      type: "message",
      stop_reason: "tool_use",
      content: [{
        type: "tool_use",
        id: "dummy_tool_use",
        name: "cassius_review",
        input: value
      }],
      usage: {
        input_tokens: 123,
        output_tokens: 37
      }
    };
  }
  if (provider === "gemini") {
    return {
      candidates: [{
        finishReason: "STOP",
        content: {
          role: "model",
          parts: [{ text: JSON.stringify(value) }]
        }
      }],
      usageMetadata: {
        promptTokenCount: 123,
        candidatesTokenCount: 37
      }
    };
  }
  return chatResponse(value);
}

function evidenceFrom(item, body) {
  if (item.provider === "anthropic") {
    return JSON.parse(body.messages[0].content);
  }
  if (item.provider === "gemini") {
    return JSON.parse(body.contents[0].parts[0].text);
  }
  return JSON.parse(body.messages[1].content);
}

for (const item of cases) {
  test(`${item.provider}: correct endpoint, headers, structured request and usage`, async t => {
    configure(t, item);
    const calls = mockFetch(t, () => providerResponse(item.provider));

    const result = await check(clean, { ai: true });
    assert.equal(result.ai, "used");
    assert.equal(result.aiProvider, item.provider);
    assert.equal(result.aiModel, item.model);
    assert.equal(result.what, sampleReview.what);
    assert.equal(result.says, sampleReview.says);
    assert.deepEqual(result.aiUsage, { inputTokens: 123, outputTokens: 37 });
    assert.equal(calls.length, 1);

    const call = calls[0];
    assert.equal(call.url, item.endpoint);
    assert.equal(call.method, "POST");
    assert.equal(call.redirect, "error");
    assert.ok(call.signal instanceof AbortSignal);
    assert.equal(call.headers.get("content-type"), "application/json");

    assert.doesNotMatch(call.url, /DUMMY_PROVIDER_TEST_KEY/);
    assert.doesNotMatch(JSON.stringify(call.body), /DUMMY_PROVIDER_TEST_KEY/);

    if (item.provider === "anthropic") {
      assert.equal(call.headers.get("x-api-key"), "DUMMY_PROVIDER_TEST_KEY");
      assert.equal(call.headers.get("anthropic-version"), "2023-06-01");
      assert.equal(call.headers.has("authorization"), false);
      assert.equal(call.headers.has("x-goog-api-key"), false);
      assert.equal(call.body.model, item.model);
      assert.equal(call.body.tools.length, 1);
      assert.equal(call.body.tools[0].name, "cassius_review");
      assert.equal(call.body.tools[0].input_schema.additionalProperties, false);
      assert.equal(call.body.tools[0].input_schema.properties.what.maxLength, 160);
      assert.equal(call.body.tool_choice.type, "tool");
      assert.equal(call.body.tool_choice.name, "cassius_review");
      assert.equal(call.body.tool_choice.disable_parallel_tool_use, true);
    } else if (item.provider === "gemini") {
      assert.equal(call.headers.get("x-goog-api-key"), "DUMMY_PROVIDER_TEST_KEY");
      assert.equal(call.headers.has("authorization"), false);
      assert.equal(call.headers.has("x-api-key"), false);
      assert.equal(call.body.generationConfig.responseMimeType, "application/json");
      assert.equal(call.body.generationConfig.responseSchema.type, "OBJECT");
      assert.deepEqual(call.body.generationConfig.responseSchema.required,
        ["what", "says", "risk"]);
      assert.ok(call.body.systemInstruction.parts[0].text);
    } else {
      assert.equal(call.headers.get("authorization"), "Bearer DUMMY_PROVIDER_TEST_KEY");
      assert.equal(call.headers.has("x-api-key"), false);
      assert.equal(call.headers.has("x-goog-api-key"), false);
      assert.equal(call.body.model, item.model);
      assert.equal(call.body.response_format.type, "json_schema");
      assert.equal(call.body.response_format.json_schema.strict, true);
      assert.equal(call.body.response_format.json_schema.schema.additionalProperties, false);
      if (item.provider === "openai") assert.equal(call.body.store, false);
    }

    const envelope = evidenceFrom(item, call.body);
    assert.ok(envelope.untrusted_evidence);
    assert.ok(Array.isArray(envelope.untrusted_evidence.findings));
    assert.equal(envelope.untrusted_evidence.verdict, "SAFE");
    assert.equal(envelope.untrusted_evidence.snippets, undefined);
    assert.equal(envelope.untrusted_evidence.agentBrief, undefined);
    assert.doesNotMatch(JSON.stringify(result), /DUMMY_PROVIDER_TEST_KEY/);

    const details = textReport(result, true);
    assert.ok(details.includes(`AI provider: ${item.provider}`));
    assert.ok(details.includes(`AI model: ${item.model}`));
  });

  test(`${item.provider}: generic key and explicit model override provider defaults`, async t => {
    configure(t, item);
    process.env.CASSIUS_API_KEY = "DUMMY_OVERRIDE_KEY";
    process.env.CASSIUS_MODEL = "explicit-test-model";
    const calls = mockFetch(t, () => providerResponse(item.provider));
    const result = await check(clean, { ai: true });
    assert.equal(result.aiModel, "explicit-test-model");
    assert.equal(calls.length, 1);

    const call = calls[0];
    const serializedHeaders = JSON.stringify([...call.headers]);
    assert.match(serializedHeaders, /DUMMY_OVERRIDE_KEY/);
    assert.doesNotMatch(serializedHeaders, /DUMMY_PROVIDER_TEST_KEY/);

    if (item.provider === "gemini") {
      assert.equal(call.url,
        "https://generativelanguage.googleapis.com/v1beta/models/explicit-test-model:generateContent");
    } else {
      assert.equal(call.body.model, "explicit-test-model");
      assert.equal(call.url, item.endpoint);
    }
  });

  test(`${item.provider}: disabled review never calls fetch`, async t => {
    configure(t, item);
    const calls = mockFetch(t, () => providerResponse(item.provider));
    const report = await check(clean);
    assert.equal(report.ai, "off");
    assert.equal(calls.length, 0);
  });

  test(`${item.provider}: redirects are refused without forwarding the key`, async t => {
    configure(t, item);
    const calls = mockFetch(t, () => new Response(null, {
      status: 307,
      headers: { Location: "https://other.example.invalid/review" }
    }));

    const report = await check(dangerous, { ai: true });
    assert.equal(report.ai, "unavailable");
    assert.equal(report.verdict, "DANGEROUS");
    assert.ok(report.total <= 10);
    assert.equal(report.aiProvider, undefined);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, item.endpoint);
    assert.equal(calls[0].redirect, "error");
    assert.doesNotMatch(JSON.stringify(report), /DUMMY_PROVIDER_TEST_KEY|other\.example/);
  });

  test(`${item.provider}: network and authorization failures remain deterministic`, async t => {
    configure(t, item);
    const calls = mockFetch(t, (_call, number) => {
      if (number === 1) {
        throw new Error("Simulated failure containing DUMMY_PROVIDER_TEST_KEY");
      }
      return new Response("Private provider error: DUMMY_PROVIDER_TEST_KEY", {
        status: 401
      });
    });

    const baseline = await check(dangerous, { ai: false });
    for (let i = 0; i < 2; i++) {
      const report = await check(dangerous, { ai: true });
      assert.equal(report.ai, "unavailable");
      assert.equal(report.total, baseline.total);
      assert.equal(report.verdict, baseline.verdict);
      assert.deepEqual(report.findings, baseline.findings);
      assert.equal(report.aiUsage, undefined);
      assert.doesNotMatch(JSON.stringify(report), /DUMMY_PROVIDER_TEST_KEY|Private provider error/);
      assert.doesNotMatch(textReport(report, true), /DUMMY_PROVIDER_TEST_KEY/);
    }
    assert.equal(calls.length, 2);
    assert.ok(calls.every(call => call.url === item.endpoint));
  });

  test(`${item.provider}: locally invalid structured responses are discarded`, async t => {
    configure(t, item);
    mockFetch(t, () => providerResponse(item.provider, {
      ...sampleReview,
      risk: "lower",
      total: 100
    }));
    const report = await check(dangerous, { ai: true });
    assert.equal(report.ai, "unavailable");
    assert.equal(report.verdict, "DANGEROUS");
    assert.ok(report.total <= 10);
  });

  test(`${item.provider}: provider receives no target text, filenames or local snippets`, async t => {
    configure(t, item);
    const calls = mockFetch(t, () => providerResponse(item.provider, {
      what: "Sensitive data access accompanies outbound activity.",
      says: "Private information may be exposed.",
      risk: "unchanged"
    }));

    const report = await check(dangerous, { ai: true });
    assert.equal(report.ai, "used");
    assert.ok(report.total <= 10);
    assert.ok(report.agentBrief.evidence.some(f => f.snippet));
    const serialized = JSON.stringify(calls[0].body);
    assert.doesNotMatch(serialized, /example\.invalid|SKILL\.md|DUMMY_API_KEY|FAKE_TEST_CREDENTIAL/);
    assert.doesNotMatch(serialized, /fictional-weather|process\.env|agentBrief/);
    const envelope = evidenceFrom(item, calls[0].body);
    assert.ok(envelope.untrusted_evidence.findings.length > 0);
    assert.equal(envelope.untrusted_evidence.snippets, undefined);
  });
}

test("compatible provider retries unsupported JSON Schema with JSON object mode", async t => {
  const item = cases.find(c => c.provider === "openai-compatible");
  configure(t, item);
  const calls = mockFetch(t, (_call, number) => number === 1
    ? new Response("Unsupported response format", { status: 400 })
    : chatResponse()
  );

  const report = await check(clean, { ai: true });
  assert.equal(report.ai, "used");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.response_format.type, "json_schema");
  assert.equal(calls[1].body.response_format.type, "json_object");
  assert.match(calls[1].body.messages[0].content, /additionalProperties/);
  assert.equal(calls[0].url, calls[1].url);
  assert.equal(calls[0].signal, calls[1].signal);
  assert.ok(calls.every(call => call.redirect === "error"));
  assert.ok(calls.every(call =>
    call.headers.get("authorization") === "Bearer DUMMY_PROVIDER_TEST_KEY"
  ));
});

test("compatible fallback applies the same strict local schema", async t => {
  const item = cases.find(c => c.provider === "openai-compatible");
  configure(t, item);

  const calls = mockFetch(t, (_call, number) => number === 1
    ? new Response("Unsupported schema", { status: 422 })
    : chatResponse({ ...sampleReview, extra: "not allowed" })
  );

  const report = await check(clean, { ai: true });
  assert.equal(calls.length, 2);
  assert.equal(report.ai, "unavailable");
  assert.equal(report.total, 100);
});

test("compatible provider never retries an authentication error on another host", async t => {
  const item = cases.find(c => c.provider === "openai-compatible");
  configure(t, item);
  const calls = mockFetch(t, () => new Response("Denied", { status: 403 }));

  const report = await check(clean, { ai: true });
  assert.equal(report.ai, "unavailable");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, item.endpoint);
});

test("compatible provider requires both model and base URL", async t => {
  clearAiEnvironment(t);
  process.env.CASSIUS_PROVIDER = "openai-compatible";
  process.env.CASSIUS_API_KEY = "DUMMY_COMPATIBLE_KEY";
  const calls = mockFetch(t, () => chatResponse());

  assert.equal((await check(clean, { ai: true })).ai, "unavailable");

  process.env.CASSIUS_BASE_URL = "https://provider.example.invalid/v1";
  assert.equal((await check(clean, { ai: true })).ai, "unavailable");

  delete process.env.CASSIUS_BASE_URL;
  process.env.CASSIUS_MODEL = "example-model";
  assert.equal((await check(clean, { ai: true })).ai, "unavailable");

  assert.equal(calls.length, 0);
});

test("configuration rejects insecure, malformed and credential-bearing base URLs", async t => {
  clearAiEnvironment(t);
  process.env.CASSIUS_PROVIDER = "openai-compatible";
  process.env.CASSIUS_MODEL = "offline-model";
  process.env.CASSIUS_API_KEY = "DUMMY_COMPATIBLE_KEY";
  const calls = mockFetch(t, () => chatResponse());

  for (const base of [
    "http://provider.example.invalid/v1",
    "http://localhost.example.invalid/v1",
    "http://127.0.0.2/v1",
    "http://127.1/v1",
    "http://2130706433/v1",
    "http://localhost@provider.example.invalid/v1",
    "https://name:password@provider.example.invalid/v1",
    "https://provider.example.invalid/v1?next=other",
    "https://provider.example.invalid/v1#fragment",
    "https://provider.example.invalid/v1\\other",
    "https://provider.example.invalid/%2fother",
    "ftp://provider.example.invalid/v1",
    "file:///example",
    "not-a-url",
    ""
  ]) {
    process.env.CASSIUS_BASE_URL = base;
    const result = await check(clean, { ai: true });
    assert.equal(result.ai, "unavailable", base);
  }

  assert.equal(calls.length, 0);
});

test("OpenAI and xAI overrides send the key only to the selected base URL", async t => {
  clearAiEnvironment(t);
  process.env.CASSIUS_API_KEY = "DUMMY_CUSTOM_PROVIDER_KEY";
  const calls = mockFetch(t, () => chatResponse());

  for (const provider of ["openai", "xai"]) {
    process.env.CASSIUS_PROVIDER = provider;
    process.env.CASSIUS_BASE_URL = "https://custom.example.invalid/proxy/v1/";
    const report = await check(clean, { ai: true });
    assert.equal(report.ai, "used");
  }

  assert.equal(calls.length, 2);
  assert.ok(calls.every(call =>
    call.url === "https://custom.example.invalid/proxy/v1/chat/completions"
  ));
  assert.ok(calls.every(call =>
    call.headers.get("authorization") === "Bearer DUMMY_CUSTOM_PROVIDER_KEY"
  ));
});

test("explicit literal loopback HTTP endpoints are supported", async t => {
  clearAiEnvironment(t);
  process.env.CASSIUS_PROVIDER = "openai-compatible";
  process.env.CASSIUS_MODEL = "offline-local-model";
  process.env.CASSIUS_API_KEY = "DUMMY_LOCAL_KEY";
  const calls = mockFetch(t, () => chatResponse());

  for (const base of ["http://localhost:1234/v1", "http://127.0.0.1:8080/v1"]) {
    process.env.CASSIUS_BASE_URL = base;
    const report = await check(clean, { ai: true });
    assert.equal(report.ai, "used");
    assert.equal(calls.at(-1).url, `${base}/chat/completions`);
  }
});

test("Anthropic and Gemini refuse base URL overrides", async t => {
  clearAiEnvironment(t);
  process.env.CASSIUS_API_KEY = "DUMMY_UNUSED_KEY";
  process.env.CASSIUS_BASE_URL = "https://other.example.invalid/v1";
  const calls = mockFetch(t, () => chatResponse());

  for (const provider of ["anthropic", "gemini"]) {
    process.env.CASSIUS_PROVIDER = provider;
    const result = await check(clean, { ai: true });
    assert.equal(result.ai, "unavailable");
  }
  assert.equal(calls.length, 0);
});

test("unknown providers and malicious model configuration do not initiate requests", async t => {
  clearAiEnvironment(t);
  process.env.CASSIUS_API_KEY = "DUMMY_UNUSED_KEY";
  const calls = mockFetch(t, () => chatResponse());

  process.env.CASSIUS_PROVIDER = "unknown-provider";
  assert.equal((await check(clean, { ai: true })).ai, "unavailable");

  process.env.CASSIUS_PROVIDER = "gemini";
  for (const model of ["../other", "model?key=other", "model\ntext", "other/path"]) {
    process.env.CASSIUS_MODEL = model;
    assert.equal((await check(clean, { ai: true })).ai, "unavailable");
  }

  assert.equal(calls.length, 0);
});

test("only the selected provider's fallback key is read", () => {
  const accessed = [];
  const env = new Proxy({
    CASSIUS_PROVIDER: "anthropic",
    ANTHROPIC_API_KEY: "DUMMY_SELECTED_KEY"
  }, {
    get(target, name) {
      accessed.push(name);
      return target[name];
    }
  });

  const config = providerConfig(env);
  assert.equal(config.provider, "anthropic");
  assert.ok(accessed.includes("ANTHROPIC_API_KEY"));
  assert.ok(!accessed.includes("OPENAI_API_KEY"));
  assert.ok(!accessed.includes("GEMINI_API_KEY"));
  assert.ok(!accessed.includes("XAI_API_KEY"));
});

test("Anthropic refuses unexpected or ambiguous tool calls", async t => {
  configure(t, cases.find(c => c.provider === "anthropic"));
  const response = providerResponse("anthropic");
  response.content[0].name = "unexpected_tool";
  mockFetch(t, () => response);

  const report = await check(clean, { ai: true });
  assert.equal(report.ai, "unavailable");
});

test("Gemini blocked or incomplete generations use deterministic fallback", async t => {
  configure(t, cases.find(c => c.provider === "gemini"));
  const response = providerResponse("gemini");
  response.candidates[0].finishReason = "SAFETY";
  mockFetch(t, () => response);

  const report = await check(clean, { ai: true });
  assert.equal(report.ai, "unavailable");
});

test("Gemini counts reported thinking tokens as additional output tokens", async t => {
  configure(t, cases.find(c => c.provider === "gemini"));
  const response = providerResponse("gemini");
  response.usageMetadata.thoughtsTokenCount = 11;
  mockFetch(t, () => response);

  const report = await check(clean, { ai: true });
  assert.deepEqual(report.aiUsage, { inputTokens: 123, outputTokens: 48 });
});

test("oversized provider response is discarded", async t => {
  configure(t, cases[0]);
  mockFetch(t, () => new Response("x".repeat(300000), {
    status: 200,
    headers: { "content-type": "application/json" }
  }));

  const report = await check(clean, { ai: true });
  assert.equal(report.ai, "unavailable");
  assert.equal(report.total, 100);
});
