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
