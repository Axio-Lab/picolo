const forgeApi = require("@forge/api");
const jira = require("./jira");
const llm = require("./llm");
const auth = require("./auth");
const quality = require("./quality");
const graph = require("./graph");
const { read, write, getSecret, setSecret, deleteSecret } = require("./store");

const HINTS_KEY = "ai:key-hints";

async function keyHints() {
  const stored = await read(HINTS_KEY, null);
  if (stored && typeof stored === "object" && !stored.last4) return stored;
  const legacy = await read("ai:key-hint", null);
  return legacy?.last4 ? { gemini: legacy } : {};
}

async function providerStatus() {
  const hints = await keyHints();
  return Promise.all(
    llm.PROVIDERS.map(async (provider) => {
      let configured = Boolean(provider.hosted);
      if (!provider.hosted) {
        try {
          configured = Boolean(await getSecret(provider.secret));
        } catch (error) {
          configured = false;
        }
      }
      return {
        id: provider.id,
        label: provider.label,
        hosted: Boolean(provider.hosted),
        configured,
        keyHint: hints[provider.id]?.last4 || "",
        setAt: hints[provider.id]?.at || "",
      };
    }),
  );
}

async function getSettings() {
  const [settings, providers] = await Promise.all([llm.getAiSettings(), providerStatus()]);
  const active = providers.find((provider) => provider.id === settings.provider) || providers[0];
  return {
    ai: {
      ...settings,
      configured: active.configured,
