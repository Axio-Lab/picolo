const jira = require("./jira");
const { read, write, newId, putItem, listItems, pageItems } = require("./store");

const ROLE_CAPS = {
  "general user": ["read"],
  developer: ["read", "write"],
  "QA engineer": ["read", "write"],
  "project manager": ["read", "write"],
  "automation builder": ["read", "write", "build"],
  "project admin": ["read", "write", "build"],
  "organization admin": ["read", "write", "build", "admin"],
};
const ROLES = Object.keys(ROLE_CAPS);
const ROLE_SETTINGS_KEY = "settings:roles";

async function roleSettings() {
  const stored = await read(ROLE_SETTINGS_KEY, {});
  return { defaultRole: ROLES.includes(stored.defaultRole) ? stored.defaultRole : "developer" };
}

async function saveRoleSettings({ defaultRole }) {
  if (!ROLES.includes(defaultRole) || defaultRole === "organization admin") {
    throw new Error("Choose a default role below organization admin.");
  }
  await write(ROLE_SETTINGS_KEY, { defaultRole });
  return { defaultRole };
}

async function isSiteAdmin(actor) {
  try {
    return await jira.hasPermission(actor, "ADMINISTER");
  } catch (error) {
    console.warn("admin check failed", error.message);
    return false;
  }
}

// actor is undefined in a UI session, or the accountId in a trigger or queued job.
async function getRole(accountId, actor) {
  const stored = await read(`role:${accountId}`, null);
  if (stored?.role && ROLES.includes(stored.role)) return stored.role;
  if (await isSiteAdmin(actor)) return "organization admin";
  return (await roleSettings()).defaultRole;
}

async function authorize(capability, accountId, actor) {
  if (!accountId) return { allowed: false, reason: "Picolo could not identify the signed-in user." };
  const role = await getRole(accountId, actor);
  if (ROLE_CAPS[role].includes(capability)) return { allowed: true, role };
  if (capability === "admin" && (await isSiteAdmin(actor))) return { allowed: true, role };
  const needed = {
    write: "developer, QA engineer, project manager, or higher",
    build: "automation builder, project admin, or organization admin",
    admin: "organization admin",
  }[capability];
  return { allowed: false, role, reason: `Your Picolo role is ${role}. This needs ${needed}.` };
}

async function setUserRole(targetAccountId, role) {
  if (!ROLES.includes(role)) throw new Error("Unknown role.");
  if (!targetAccountId) throw new Error("Choose a person.");
  await write(`role:${targetAccountId}`, { role, at: new Date().toISOString() });
  const index = await read("roles:index", { accountIds: [] });
  if (!index.accountIds.includes(targetAccountId)) {
    index.accountIds.push(targetAccountId);
    await write("roles:index", index);
  }
  return { accountId: targetAccountId, role };
}

async function listRoleAssignments() {
  const index = await read("roles:index", { accountIds: [] });
  const users = await jira.usersByIds(undefined, index.accountIds);
  const names = Object.fromEntries(users.map((user) => [user.accountId, user.displayName]));
  const rows = [];
  for (const accountId of index.accountIds) {
    const stored = await read(`role:${accountId}`, null);
    if (stored?.role) rows.push({ accountId, displayName: names[accountId] || accountId, role: stored.role });
  }
  return rows;
}

async function addAudit({ action, accountId, allowed, reason, target, source }) {
  const entry = {
    id: newId("audit"),
    action,
    accountId: accountId || "unknown",
    allowed: Boolean(allowed),
    reason: reason ? String(reason).slice(0, 300) : "",
    target: target || "",
    source: source || "ui",
    at: new Date().toISOString(),
  };
  await putItem("audit", "site", entry, { ttl: { value: 365, unit: "DAYS" } });
  return entry;
}

async function getAudit({ cursor, limit } = {}) {
  return pageItems("audit", "site", { limit: Math.min(Number(limit) || 10, 10), cursor });
}

module.exports = {
  ROLES,
  ROLE_CAPS,
  getRole,
  authorize,
  setUserRole,
  listRoleAssignments,
  roleSettings,
  saveRoleSettings,
  isSiteAdmin,
  addAudit,
  getAudit,
};
