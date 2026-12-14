export const aiEnvironmentNames = [
  "CASSIUS_AI",
  "CASSIUS_PROVIDER",
  "CASSIUS_API_KEY",
  "CASSIUS_MODEL",
  "CASSIUS_BASE_URL",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "XAI_API_KEY",
  "GEMINI_API_KEY"
];

export function clearAiEnvironment(t) {
  const original = new Map(aiEnvironmentNames.map(name => [name, process.env[name]]));
  for (const name of aiEnvironmentNames) delete process.env[name];

  t.after(() => {
    for (const [name, value] of original) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
}

export function cleanChildEnvironment(overrides = {}) {
  const env = { ...process.env };
  for (const name of aiEnvironmentNames) delete env[name];
  delete env.CASSIUS_MCP_ROOT;
  return { ...env, ...overrides };
}

export function mockFetch(t, handler) {
  const original = globalThis.fetch;
  const calls = [];

  globalThis.fetch = async (url, init) => {
    const call = {
      url: String(url),
      method: init.method,
      headers: new Headers(init.headers),
      body: JSON.parse(init.body),
      redirect: init.redirect,
      signal: init.signal
    };
    calls.push(call);
    const value = await handler(call, calls.length);
    if (value instanceof Response) return value;
    return new Response(JSON.stringify(value), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };

  t.after(() => {
    globalThis.fetch = original;
  });

  return calls;
}

export const sampleReview = {
  what: "The available evidence describes a text formatting skill.",
  says: "Its actual behavior remains unconfirmed.",
  risk: "unchanged"
};

export function chatResponse(value = sampleReview, usage = {
  prompt_tokens: 123,
  completion_tokens: 37
}) {
  return {
    choices: [{
      finish_reason: "stop",
      message: {
        role: "assistant",
        content: JSON.stringify(value)
      }
    }],
    usage
  };
}
