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
      hosted: active.hosted,
      hostedBudgetUsd: llm.hostedBudgetUsd(),
      keyHint: active.keyHint,
      setAt: active.setAt,
      providers,
    },
    roles: { ...(await auth.roleSettings()), all: auth.ROLES },
    quality: await quality.qualitySettings(),
    usage: await llm.usageThisMonth(),
  };
}

async function saveSettings({ ai, roles, quality: qualityInput }) {
  if (ai) await llm.saveAiSettings(ai);
  if (roles) await auth.saveRoleSettings(roles);
  if (qualityInput) await quality.saveQualitySettings(qualityInput);
  return getSettings();
}

function chosenProvider(provider) {
  const found = llm.providerById(provider);
  if (!found) throw new Error("Choose a provider.");
  if (found.hosted) throw new Error(`${found.label} AI is included with Picolo and needs no key.`);
  return found;
}

async function setProviderKey({ provider, apiKey }) {
  const chosen = chosenProvider(provider || "gemini");
  const key = String(apiKey || "").trim();
  if (key.length < 20 || /\s/.test(key)) throw new Error(`Paste the full ${chosen.label} API key.`);
  await setSecret(chosen.secret, key);
  const hints = await keyHints();
  hints[chosen.id] = { last4: key.slice(-4), at: new Date().toISOString() };
  await write(HINTS_KEY, hints);
  return { configured: true, provider: chosen.id, keyHint: key.slice(-4) };
}

async function removeProviderKey({ provider }) {
  const chosen = chosenProvider(provider || "gemini");
  await deleteSecret(chosen.secret);
  const hints = await keyHints();
  delete hints[chosen.id];
  await write(HINTS_KEY, hints);
  return { configured: false, provider: chosen.id };
}

const setGeminiKey = (input) => setProviderKey({ ...input, provider: "gemini" });
const removeGeminiKey = () => removeProviderKey({ provider: "gemini" });

