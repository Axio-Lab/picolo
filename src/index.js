const Resolver = require("@forge/resolver").default;
const forgeApi = require("@forge/api");
const jira = require("./jira");
const llm = require("./llm");
const auth = require("./auth");
const quality = require("./quality");
const automate = require("./automate");
const intelligence = require("./intelligence");
const insights = require("./insights");
const agents = require("./agents");
const admin = require("./admin");
const graph = require("./graph");
const { ACTIONS, runCatalogAction, catalogForModel } = require("./actions");
const { startJob, getJob, updateJob } = require("./jobs");
// cap: read | write | build | admin. job: the queued kind that does the work.
const OPS = {
  getSession: { cap: "read", run: session },
  listProjects: { cap: "read", run: (_input, ctx) => jira.listProjects(ctx.actor) },
  listVersions: { cap: "read", run: (input, ctx) => jira.projectVersions(ctx.actor, input.projectKey) },
  getJob: { cap: "read", run: readJob },

  getReleaseReadiness: { cap: "read", run: quality.getReleaseReadiness },
  generateTestCases: { cap: "read", job: "generateTests", requiresAi: true },
  listTests: { cap: "read", run: quality.listTests },
  saveTestCases: { cap: "write", run: quality.saveTestCases },
  deleteTest: { cap: "write", run: quality.deleteTest },
  recordTestResult: { cap: "write", run: quality.recordTestResult },
  linkDefect: { cap: "write", run: quality.linkDefect },
  getTraceability: { cap: "read", run: quality.getTraceability },
  getQualityTrends: { cap: "read", run: quality.qualityTrends },
  getCiSetup: { cap: "build", run: ciSetup },
  rotateCiToken: { cap: "build", run: (_input) => ciSetup({ rotate: true }) },

  startCapture: { cap: "build", run: automate.startCapture },
  stopCapture: { cap: "build", run: automate.stopCapture },
  activeCapture: { cap: "read", run: (_input, ctx) => automate.activeCapture(ctx) },
  listCaptures: { cap: "read", run: automate.listCaptures },
  getCapture: { cap: "read", run: automate.getCapture },
  listActions: { cap: "read", run: () => catalogForModel() },
  learnRecipe: { cap: "build", job: "learnRecipe" },
  saveRecipe: { cap: "build", run: automate.saveRecipe },
  listRecipes: { cap: "read", run: automate.listRecipes },
  setRecipeStatus: { cap: "build", run: automate.setRecipeStatus },
  deleteRecipe: { cap: "build", run: automate.deleteRecipe },
  runRecipe: { cap: "write", run: automate.runRecipe },
  backtestRecipe: { cap: "build", run: automate.backtestRecipe },
  listRuns: { cap: "read", run: automate.listRuns },
  listApprovals: { cap: "read", run: automate.listApprovals },
  decideApproval: { cap: "write", run: automate.decideApproval },

  askContext: { cap: "read", run: intelligence.askContext, job: "ask", requiresAi: true },
  draftContent: { cap: "read", run: intelligence.draftContent, job: "draft", requiresAi: true },
  executeProposal: { cap: "write", run: executeProposal },

  getInsights: { cap: "read", run: insights.getInsights },
  getRecommendation: { cap: "read", run: insights.getRecommendation, job: "recommend" },

  listAgents: { cap: "read", run: agents.listAgents },
  saveAgentDefinition: { cap: "build", run: agents.saveAgentDefinition },
  deleteAgentDefinition: { cap: "build", run: agents.deleteAgentDefinition },
  runAgent: { cap: "write", run: agents.runAgent, requiresAi: true },
  listAgentRuns: { cap: "read", run: agents.listAgentRuns },
  decideProposal: { cap: "write", run: agents.decideProposal },

  getSettings: { cap: "admin", run: admin.getSettings },
  saveSettings: { cap: "admin", run: admin.saveSettings },
  setProviderKey: { cap: "admin", run: admin.setProviderKey },
  removeProviderKey: { cap: "admin", run: admin.removeProviderKey },
  setGeminiKey: { cap: "admin", run: admin.setGeminiKey },
  removeGeminiKey: { cap: "admin", run: admin.removeGeminiKey },
  productStatus: { cap: "admin", run: admin.productStatus },
  getGraphStatus: { cap: "admin", run: () => graph.status() },
  syncGraph: { cap: "admin", run: (_input, ctx) => startJob("graphSync", { kind: "all" }, ctx.accountId, { concurrencyKey: "graphSync:all" }) },
  searchUsers: { cap: "admin", run: (input, ctx) => jira.searchUsers(ctx.actor, input.query) },
  listRoleAssignments: { cap: "admin", run: () => auth.listRoleAssignments() },
  setUserRole: { cap: "admin", run: (input) => auth.setUserRole(input.accountId, input.role) },
  getAudit: { cap: "admin", run: (input) => auth.getAudit(input) },
};

const QUIET = new Set(["getSession", "getJob", "activeCapture", "listProjects"]);

async function session(_input, ctx) {
  const user = await jira.currentUser(ctx.actor);
  const role = await auth.getRole(ctx.accountId, ctx.actor);
  const caps = [...auth.ROLE_CAPS[role]];
  if (!caps.includes("admin") && (await auth.isSiteAdmin(ctx.actor))) caps.push("admin");
  return {
    accountId: ctx.accountId,
    displayName: user.displayName,
    role,
    caps,
    aiConfigured: await llm.isConfigured(),
    siteUrl: await jira.siteUrl(ctx.actor),
  };
}

async function readJob({ jobId }, ctx) {
  const job = await getJob(jobId);
  if (!job || (job.accountId && job.accountId !== ctx.accountId)) throw new Error("Job not found.");
  return { id: job.id, kind: job.kind, status: job.status, result: job.result, error: job.error, progress: job.progress };
}

async function ciSetup({ rotate } = {}) {
  const url = await forgeApi.webTrigger.getUrl("ci-results-hook");
  const token = await quality.ciToken({ rotate });
  return { url, token };
}

async function executeProposal({ action, input }, ctx) {
  if (!ACTIONS[action] || ACTIONS[action].kind !== "write") throw new Error("Picolo can only run listed write actions.");
  const result = await runCatalogAction(action, input || {}, ctx);
  await automate.recordPicoloStep(action, input || {}, ctx);
  return result;
}

async function runAction(name, input, ctx, source) {
  const op = OPS[name];
  if (!op) return { ok: false, error: `Unknown action ${name}.` };
  const accountId = ctx.accountId;
  try {
    const decision = await auth.authorize(op.cap, accountId, ctx.actor);
    if (!decision.allowed) {
      await auth.addAudit({ action: name, accountId, allowed: false, reason: decision.reason, source });
      return { ok: false, error: decision.reason };
    }
    if (op.requiresAi && !(await llm.isConfigured())) {
      return { ok: false, error: "Picolo AI is off on this site. An organization admin can add an AI provider key in Admin." };
    }
    // Resolvers stop at 25 seconds, so the UI queues long work; Rovo actions get 55 seconds and run inline when they can.
    const queue = op.job && !(source === "rovo" && op.run);
    const result = queue
      ? await startJob(op.job, input || {}, accountId, { concurrencyKey: `${op.job}:${accountId}` })
      : await op.run(input || {}, ctx);
    if (op.cap !== "read") {
      await auth.addAudit({ action: name, accountId, allowed: true, target: input?.issueKey || input?.projectKey || "", source });
    }
    if (ACTIONS[name]?.kind === "write") await automate.recordPicoloStep(name, input || {}, ctx);
    return { ok: true, result };
  } catch (error) {
    if (!QUIET.has(name)) console.error(`${name} failed`, error.message);
    if (op.cap !== "read") {
      await auth.addAudit({ action: name, accountId, allowed: false, reason: error.message, source });
    }
    return { ok: false, error: error.message };
  }
}

const resolver = new Resolver();
for (const name of Object.keys(OPS)) {
  resolver.define(name, async ({ payload, context }) => {
    await graph.rememberCloudId(context?.cloudId).catch(() => {});
    return runAction(name, payload, { accountId: context?.accountId, actor: undefined }, "ui");
  });
}
exports.handler = resolver.getDefinitions();

// ---------- queued jobs ----------

const JOBS = {
  generateTests: (job, ctx) => quality.generateTestCases(job.input, ctx),
  learnRecipe: (job, ctx) => automate.learnRecipe(job.input, ctx),
  recipe: (job) => automate.executeRecipe(job),
  backtest: (job) => automate.executeBacktest(job),
  agent: (job) => agents.executeAgent(job),
  ask: (job, ctx) => intelligence.askContext(job.input, { ...ctx, aiBudgetMs: 90000 }),
  draft: (job, ctx) => intelligence.draftContent(job.input, { ...ctx, aiBudgetMs: 90000 }),
  recommend: (job, ctx) => insights.getRecommendation(job.input, { ...ctx, aiBudgetMs: 90000 }),
  graphSync: (job) => graph.runQueuedSync(job.input),
};

const SYSTEM_JOBS = new Set(["recipe", "graphSync"]);

exports.runJob = async (event) => {
  const jobId = event?.body?.jobId;
  const job = jobId ? await getJob(jobId) : null;
  if (!job) return;
  await updateJob(job, { status: "running", startedAt: new Date().toISOString() });
  try {
    const ctx = { actor: job.accountId || undefined, accountId: job.accountId };
    if (!job.accountId && !SYSTEM_JOBS.has(job.kind)) throw new Error("This job has no user to act as.");
    const result = await JOBS[job.kind](job, ctx);
    await updateJob(job, { status: "done", result, finishedAt: new Date().toISOString() });
  } catch (error) {
    console.error(`job ${job.kind} failed`, error.message);
    await updateJob(job, { status: "failed", error: error.message, finishedAt: new Date().toISOString() });
  }
};

// ---------- Jira events ----------

exports.onJiraEvent = async (event) => {
  console.log("jira event", event?.eventType, event?.issue?.key, event?.selfGenerated ? "self" : "external");
  try {
    await automate.onJiraEvent(event);
  } catch (error) {
    console.error("event handling failed", event?.eventType, error.message);
  }
};

// ---------- Rovo actions and MCP tools ----------

const ROVO = {
  "get-release-readiness": { op: "getReleaseReadiness" },
  "get-traceability": { op: "getTraceability" },
  "get-quality-trends": { op: "getQualityTrends" },
  "get-project-health": { op: "getInsights" },
  "get-recommendation": { op: "getRecommendation" },
  "ask-context": { op: "askContext" },
  "draft-content": { op: "draftContent" },
  "list-recipes": { op: "listRecipes" },
  "run-recipe": { op: "runRecipe" },
  "list-approvals": { op: "listApprovals" },
  "generate-test-cases": { catalog: "draftTestCases" },
  "find-similar-issues": { catalog: "findSimilarIssues" },
  "classify-request": { catalog: "classifyRequest" },
  "draft-reply": { catalog: "draftReply" },
  "audit-bug": { catalog: "auditBug" },
  "summarize-issue": { catalog: "summarizeIssue" },
  "get-pull-requests": { catalog: "getPullRequests" },
  "get-delivery-context": { catalog: "getDeliveryContext" },
  "get-linked-loom": { catalog: "getLinkedLoom" },
  "search-issues": { catalog: "searchIssues" },
  "add-comment": { catalog: "addComment" },
  "transition-issue": { catalog: "transitionIssue" },
  "assign-issue": { catalog: "assignIssue" },
  "set-priority": { catalog: "setPriority" },
  "link-issues": { catalog: "linkIssues" },
};

for (const [, entry] of Object.entries(ROVO)) {
  if (entry.catalog && !OPS[entry.catalog]) {
    const action = ACTIONS[entry.catalog];
    OPS[entry.catalog] = {
      cap: action.kind === "write" ? "write" : "read",
      requiresAi: action.kind === "ai",
      run: (input, ctx) => runCatalogAction(entry.catalog, input, ctx),
    };
  }
}

exports.rovoAction = async (payload, context) => {
  const moduleKey = payload?.context?.moduleKey || "";
  const entry = Object.entries(ROVO).find(([key]) => moduleKey === key || moduleKey.endsWith(`-${key}`) || moduleKey.endsWith(`__${key}`))?.[1];
  if (!entry) return { ok: false, error: `Picolo does not know the action ${moduleKey}.` };
  const jiraContext = payload?.context?.jira || {};
  const input = { ...payload };
  delete input.context;
  if (!input.projectKey && jiraContext.projectKey) input.projectKey = jiraContext.projectKey;
  if (!input.issueKey && typeof jiraContext.issueKey === "string") input.issueKey = jiraContext.issueKey;
  if (!input.projectKey && input.issueKey) input.projectKey = String(input.issueKey).split("-")[0];
  const accountId = context?.accountId || context?.principal?.accountId;
  const response = await runAction(entry.op || entry.catalog, input, { accountId, actor: undefined, aiBudgetMs: 40000 }, "rovo");
  if (response.ok && response.result?.jobId) {
    return { ok: true, result: { started: true, message: "Picolo started this in the background. Results appear in Picolo under Automate." } };
  }
  return response;
};

// ---------- CI webhook ----------

function respond(statusCode, payload) {
  return { statusCode, headers: { "Content-Type": ["application/json"] }, body: JSON.stringify(payload) };
}

function header(request, name) {
  const headers = request?.headers || {};
  const value = headers[name] ?? headers[name.toLowerCase()] ?? Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
  return Array.isArray(value) ? value[0] : value;
}

exports.ciResults = async (request) => {
  let body;
  try {
    body = typeof request.body === "string" ? JSON.parse(request.body || "{}") : request.body || {};
  } catch (error) {
    return respond(400, { ok: false, error: "Send a JSON body." });
  }
  try {
    const result = await quality.handleCiResults(body, header(request, "x-picolo-token"));
    await auth.addAudit({ action: "recordTestResult", accountId: "ci", allowed: true, target: body.projectKey, source: "ci" });
    return respond(200, { ok: true, result });
  } catch (error) {
    await auth.addAudit({ action: "recordTestResult", accountId: "ci", allowed: false, reason: error.message, source: "ci" });
    return respond(error.status || 400, { ok: false, error: error.message });
  }
};

// ---------- Teamwork Graph connection ----------

exports.onConnectionChange = (request) => graph.onConnectionChange(request);

exports.graphTask = (request) => graph.runTask(request);
