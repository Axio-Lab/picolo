const test = require("node:test");
const assert = require("node:assert/strict");
const { providerById, modelsFor } = require("../src/providers");

test("Atlassian-hosted usage is priced from Forge LLM credits", () => {
  const { hostedCostUsd } = require("../src/llm");
  const atlassian = providerById("atlassian");
  assert.equal(atlassian.hosted, true);
  assert.ok(atlassian.models.every((model) => atlassian.credits[model]));
  // Haiku 5.5: 5 credits per million tokens, $0.10 per input credit and $0.50 per output credit.
  assert.equal(hostedCostUsd("claude-haiku-5-5", 1_000_000, 1_000_000), 0.5 + 2.5);
  assert.equal(hostedCostUsd("claude-sonnet-5-5", 2_000_000, 0), 4);
});

test("model replies wrapped in prose still parse as JSON", () => {
  const { parseJson } = require("../src/llm")._test;
  assert.deepEqual(parseJson('Here is the reply:\n{"body":"Hi","resolvesRequest":true}\nLet me know.'), { body: "Hi", resolvesRequest: true });
  assert.equal(parseJson('{"body":"cut off'), undefined);
});

test("model replies with text around the JSON are still read", () => {
  const { parseJson } = require("../src/llm")._test;
  assert.deepEqual(parseJson('Here is the reply:\n{"body":"Hi","resolvesRequest":true}\nDone.'), { body: "Hi", resolvesRequest: true });
  assert.equal(parseJson('{"body":"cut off'), undefined);
});

test("each provider keeps its own models", () => {
  const gemini = providerById("gemini");
  const openai = providerById("openai");
  assert.deepEqual(modelsFor(gemini, { fastModel: "gemini-3.8-flash", deepModel: "gemini-4-neon" }), {
    fastModel: "gemini-3.8-flash",
    deepModel: "gemini-4-neon",
  });
  assert.deepEqual(modelsFor(openai, { fastModel: "gemini-3.8-flash", deepModel: "gemini-4-neon" }), {
    fastModel: openai.fastModel,
    deepModel: openai.deepModel,
  });
});
