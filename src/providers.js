// The providers Picolo can call. Atlassian is hosted through Forge LLMs and needs
// no key; the rest use a key the organization brings. One of them is the default
// Picolo calls. The others keep their saved keys until the default changes.
const PROVIDERS = [
  {
    id: "atlassian",
    label: "Atlassian",
    hosted: true,
    secret: "",
    models: ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-sonnet-5", "claude-opus-5-5"],
    fastModel: "claude-haiku-5-5",
    deepModel: "claude-sonnet-5-5",
    // Forge LLM credits per million tokens. Input credits cost $0.10, output credits $0.50.
    credits: { "claude-haiku-5-5": 5, "claude-sonnet-5-5": 20, "claude-sonnet-5": 20, "claude-opus-5-5": 40 },
  },
  {
    id: "gemini",
    label: "Gemini",
    secret: "ai:gemini-key",
    models: ["gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon", "gemini-4-argon", "gemini-3.8-flash", "gemini-3.5-flash-lite"],
    fastModel: "gemini-4-hydrogen",
    deepModel: "gemini-4-neon",
  },
  {
    id: "openai",
    label: "OpenAI",
    secret: "ai:openai-key",
    models: ["gpt-5.4-mini", "gpt-5.4", "gpt-5.5", "gpt-5.2"],
    fastModel: "gpt-5.4-mini",
    deepModel: "gpt-5.4",
  },
  {
    id: "anthropic",
    label: "Anthropic",
    secret: "ai:anthropic-key",
    models: ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-2"],
    fastModel: "claude-haiku-5-5",
    deepModel: "claude-sonnet-5-5",
  },
  {
    id: "grok",
    label: "Grok",
    secret: "ai:grok-key",
    models: ["grok-4.6", "grok-4.7", "grok-4.5"],
    fastModel: "grok-4.6",
    deepModel: "grok-4.7",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    secret: "ai:openrouter-key",
    models: [
      "google/gemini-3.8-flash",
      "google/gemini-4-neon",
      "anthropic/claude-haiku-5.5",
      "anthropic/claude-sonnet-5.5",
      "openai/gpt-5.4-mini",
      "openai/gpt-5.4",
      "x-ai/grok-4.7",
    ],
    fastModel: "google/gemini-3.8-flash",
    deepModel: "google/gemini-4-neon",
  },
];

function providerById(id) {
  return PROVIDERS.find((provider) => provider.id === id) || null;
}

// Picks the fast and deep model for a provider from what was saved, falling
// back to that provider's defaults when the saved names belong to another one.
function modelsFor(provider, saved) {
  const fastModel = provider.models.includes(saved?.fastModel) ? saved.fastModel : provider.fastModel;
  const deepModel = provider.models.includes(saved?.deepModel) ? saved.deepModel : provider.deepModel;
  return { fastModel, deepModel };
}

module.exports = { PROVIDERS, providerById, modelsFor };
