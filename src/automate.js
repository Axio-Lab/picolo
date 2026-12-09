const jira = require("./jira");
const llm = require("./llm");
const { ACTIONS, catalogForModel, runCatalogAction, issueBrief } = require("./actions");
const { read, write, remove, newId, putItem, getItem, deleteItem, listItems } = require("./store");
const { startJob } = require("./jobs");
const { addAudit } = require("./auth");
const graph = require("./graph");

const TRIGGERS = ["manual", "issue_created", "status_changed", "issue_commented", "issue_assigned"];
const MAX_STEPS = 12;

// ---------- capture ----------

async function startCapture({ projectKey, note }, ctx) {
  const key = jira.asProjectKey(projectKey);
  const activeId = await read(`capture:active:${ctx.accountId}`, null);
  if (activeId) throw new Error("You are already recording. Stop that capture first.");
  const session = {
    id: newId("cap"),
    accountId: ctx.accountId,
    projectKey: key,
    note: jira.plain(note, 500),
    status: "recording",
    startedAt: new Date().toISOString(),
    endedAt: "",
    steps: 0,
  };
  await putItem("capture", key, session);
  await write(`capture:active:${ctx.accountId}`, { id: session.id, projectKey: key }, { ttl: { value: 8, unit: "HOURS" } });
  const index = await read(`capture:project:${key}`, { accountIds: [] });
  if (!index.accountIds.includes(ctx.accountId)) index.accountIds.push(ctx.accountId);
  await write(`capture:project:${key}`, index);
  return session;
}

async function stopCapture(_input, ctx) {
  const active = await read(`capture:active:${ctx.accountId}`, null);
  if (!active) throw new Error("You are not recording.");
  const session = await getItem("capture", active.projectKey, active.id);
  await remove(`capture:active:${ctx.accountId}`);
  const index = await read(`capture:project:${active.projectKey}`, { accountIds: [] });
  index.accountIds = index.accountIds.filter((id) => id !== ctx.accountId);
  await write(`capture:project:${active.projectKey}`, index);
  if (!session) throw new Error("The capture was not found.");
  const steps = await captureSteps(session.id);
  session.status = "stopped";
  session.endedAt = new Date().toISOString();
  session.steps = steps.length;
  session.durationMs = steps.length
    ? Math.max(0, Date.parse(steps[steps.length - 1].at) - Date.parse(session.startedAt))
    : Date.parse(session.endedAt) - Date.parse(session.startedAt);
  await putItem("capture", session.projectKey, session);
  return { session, steps };
}

async function captureSteps(sessionId) {
  return (await listItems("capstep", sessionId, { max: 200 })).reverse();
}

async function activeCapture(ctx) {
  const active = await read(`capture:active:${ctx.accountId}`, null);
  if (!active) return null;
  const session = await getItem("capture", active.projectKey, active.id);
  return session ? { session, steps: await captureSteps(session.id) } : null;
}

async function listCaptures({ projectKey }) {
  return listItems("capture", jira.asProjectKey(projectKey), { max: 30 });
}

async function getCapture({ projectKey, sessionId }) {
  const session = await getItem("capture", jira.asProjectKey(projectKey), sessionId);
  if (!session) throw new Error("Capture not found.");
  return { session, steps: await captureSteps(sessionId) };
}

async function appendStep(sessionId, step) {
  const row = { id: newId("step"), sessionId, at: new Date().toISOString(), ...step };
  await putItem("capstep", sessionId, row);
  return row;
}

// Picolo's own writes are self-generated events, so the page records them directly.
async function recordPicoloStep(name, input, ctx) {
  if (!ACTIONS[name] || ACTIONS[name].kind !== "write") return;
  const active = await read(`capture:active:${ctx.accountId}`, null);
  if (!active) return;
  await appendStep(active.id, { source: "picolo", action: name, input, issueKey: input.issueKey || "" });
}

function issueFields(issue) {
  const fields = issue?.fields || {};
  return {
    key: issue?.key || "",
    projectKey: fields.project?.key || String(issue?.key || "").split("-")[0],
    type: fields.issuetype?.name || fields.issueType?.name || "",
    summary: fields.summary || "",
    reporterId: fields.reporter?.accountId || "",
  };
}

async function normalizeEvent(event) {
  const issue = issueFields(event.issue);
  const actor = event.atlassianId || "";
  const base = { source: "jira", eventType: event.eventType, issueKey: issue.key, issueType: issue.type, issueSummary: issue.summary };
  const steps = [];
  if (event.eventType === "avi:jira:created:issue") {
    steps.push({
      ...base,
      action: "createIssue",
      input: { projectKey: issue.projectKey, issueType: issue.type, summary: issue.summary },
    });
  }
  if (event.eventType === "avi:jira:updated:issue") {
    for (const item of event.changelog?.items || []) {
      if (item.field === "status") steps.push({ ...base, action: "transitionIssue", input: { issueKey: issue.key, status: item.toString } });
      else if (item.field === "priority") steps.push({ ...base, action: "setPriority", input: { issueKey: issue.key, priority: item.toString } });
      else if (item.field === "labels") {
        const before = new Set(String(item.fromString || "").split(/\s+/).filter(Boolean));
        const added = String(item.toString || "").split(/\s+/).filter((label) => label && !before.has(label));
        if (added.length) steps.push({ ...base, action: "addLabels", input: { issueKey: issue.key, labels: added.join(",") } });
      } else if (!["assignee", "resolution", "Rank", "Workflow", "comment"].includes(item.field)) {
        steps.push({ ...base, action: "note", input: { field: item.field, from: item.fromString || "", to: item.toString || "" } });
      }
    }
  }
  if (event.eventType === "avi:jira:assigned:issue") {
    const to = (event.changelog?.items || []).find((item) => item.field === "assignee")?.to || null;
    let assignee = to || "unassigned";
    if (to && to === issue.reporterId) assignee = "reporter";
    else if (to && to === actor) assignee = "actor";
    steps.push({ ...base, action: "assignIssue", input: { issueKey: issue.key, assignee }, hints: { accountId: to } });
  }
  if (event.eventType === "avi:jira:commented:issue" && event.comment?.id) {
    try {
      const comment = await jira.getComment("app", issue.key, event.comment.id);
      steps.push({
        ...base,
        action: "addComment",
        input: { issueKey: issue.key, body: comment.body, visibility: comment.internal ? "internal" : "public" },
      });
    } catch (error) {
      steps.push({ ...base, action: "note", input: { field: "comment", to: `Comment ${event.comment.id} could not be read: ${error.message}` } });
    }
  }
  return steps;
}

// ---------- recipes ----------

async function listRecipes({ projectKey }) {
  return listItems("recipe", jira.asProjectKey(projectKey), { max: 100 });
}

async function getRecipe(projectKey, recipeId) {
  const recipe = await getItem("recipe", jira.asProjectKey(projectKey), recipeId);
  if (!recipe) throw new Error("Recipe not found.");
  return recipe;
}

const TEMPLATE = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g;

function validateRecipe(raw, projectKey) {
  const trigger = raw.trigger || {};
  const recipe = {
    name: jira.plain(raw.name, 120).trim() || "Untitled recipe",
    description: jira.plain(raw.description, 1000),
    trigger: {
      event: TRIGGERS.includes(trigger.event) ? trigger.event : "manual",
      issueTypes: (trigger.issueTypes || []).map((type) => jira.plain(type, 60)).filter(Boolean).slice(0, 10),
      toStatus: jira.plain(trigger.toStatus, 60),
      commentBy: ["anyone", "reporter"].includes(trigger.commentBy) ? trigger.commentBy : "anyone",
    },
    condition: raw.condition?.question ? { question: jira.plain(raw.condition.question, 400) } : null,
    steps: [],
    assumptions: (raw.assumptions || []).map((item) => jira.plain(item, 300)).slice(0, 10),
  };
  const seen = new Set();
  for (const step of (raw.steps || []).slice(0, MAX_STEPS)) {
    if (!ACTIONS[step.action]) throw new Error(`Step "${step.id || step.action}" uses an unknown action.`);
    const id = String(step.id || `s${recipe.steps.length + 1}`).replace(/[^a-zA-Z0-9_]/g, "") || `s${recipe.steps.length + 1}`;
    if (seen.has(id)) throw new Error(`Two steps use the id ${id}.`);
    const input = {};
    const pairs = Array.isArray(step.input) ? step.input : Object.entries(step.input || {}).map(([name, value]) => ({ name, value }));
    for (const pair of pairs) {
      if (pair.value === undefined || pair.value === null) continue;
      const value = typeof pair.value === "string" ? pair.value : JSON.stringify(pair.value);
      for (const match of value.matchAll(TEMPLATE)) {
        const path = match[1].split(".");
        if (path[0] === "steps" && !seen.has(path[1])) throw new Error(`Step ${id} reads ${match[1]} before that step runs.`);
        if (!["issue", "steps", "trigger", "project"].includes(path[0])) throw new Error(`Step ${id} uses an unknown variable ${match[1]}.`);
      }
      input[jira.plain(pair.name, 60)] = value;
    }
    recipe.steps.push({
      id,
      action: step.action,
      input,
      why: jira.plain(step.why, 300),
      approval: Boolean(step.approval),
      onlyIf: step.onlyIf ? jira.plain(step.onlyIf, 200) : "",
    });
    seen.add(id);
  }
  if (!recipe.steps.length) throw new Error("A recipe needs at least one step.");
  recipe.projectKey = projectKey;
  return recipe;
}

const RECIPE_SCHEMA = {
  type: "object",
  properties: {
    name: { type: "string" },
    description: { type: "string" },
    trigger: {
      type: "object",
      properties: {
        event: { type: "string", enum: TRIGGERS },
        issueTypes: { type: "array", items: { type: "string" } },
        toStatus: { type: "string" },
        commentBy: { type: "string", enum: ["anyone", "reporter"] },
      },
      required: ["event", "issueTypes", "toStatus", "commentBy"],
    },
    condition: {
      type: "object",
      description: "A yes or no question about the work item that gates the whole recipe. Use an empty question when every matching item qualifies.",
      properties: { question: { type: "string" } },
      required: ["question"],
    },
    steps: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          action: { type: "string", enum: Object.keys(ACTIONS) },
          input: {
            type: "array",
            items: { type: "object", properties: { name: { type: "string" }, value: { type: "string" } }, required: ["name", "value"] },
          },
          why: { type: "string" },
          approval: { type: "boolean" },
          onlyIf: { type: "string", description: "Optional variable path that must be true, such as steps.check.answer." },
        },
        required: ["id", "action", "input", "why", "approval", "onlyIf"],
      },
    },
    assumptions: { type: "array", items: { type: "string" } },
  },
  required: ["name", "description", "trigger", "condition", "steps", "assumptions"],
};

function literalRecipe(session, steps) {
  const issueKeys = steps.map((step) => step.issueKey).filter(Boolean);
  const mainKey = issueKeys[0] || "";
  const executable = steps.filter((step) => ACTIONS[step.action] && step.action !== "createIssue");
  return {
    name: session.note || `Replay of capture ${session.id.slice(-6)}`,
    description: "Replays the recorded actions on the work item you choose. Add a Gemini key in Admin to learn a trigger and adapt replies.",
    trigger: { event: "manual", issueTypes: [], toStatus: "", commentBy: "anyone" },
    condition: null,
    steps: executable.map((step, index) => ({
      id: `s${index + 1}`,
      action: step.action,
      input: Object.fromEntries(
        Object.entries(step.input || {}).map(([name, value]) => [name, name === "issueKey" && value === mainKey ? "{{issue.key}}" : value]),
      ),
      why: `Recorded ${step.action} on ${step.issueKey}.`,
      approval: false,
      onlyIf: "",
    })),
    assumptions: ["Replays recorded values literally."],
  };
}

async function learnRecipe({ projectKey, sessionId }, ctx) {
  const key = jira.asProjectKey(projectKey);
  const { session, steps } = await getCapture({ projectKey: key, sessionId });
  if (!steps.length) throw new Error("This capture has no recorded actions. Work a ticket in Jira while recording, then stop.");
  let draft;
  if (await llm.isConfigured()) {
    const issueKeys = [...new Set(steps.map((step) => step.issueKey).filter(Boolean))].slice(0, 5);
    const issues = [];
    for (const issueKey of issueKeys) {
      try {
        issues.push(await issueBrief(ctx.actor, issueKey, 10));
      } catch (error) {
        issues.push({ key: issueKey, error: error.message });
      }
    }
    draft = await llm.generate({
      tier: "deep",
      timeoutMs: 150000,
      maxTokens: 8000,
      system: [
        "You turn a recorded human workflow in Jira into a reusable automation recipe.",
        "Generalize: replace the specific work item with {{issue.key}}, the reporter with 'reporter', and use variables",
        "{{issue.summary}}, {{issue.type}}, {{issue.reporterId}}, {{trigger.actor}}, and {{steps.<stepId>.<field>}} for outputs of earlier steps.",
        "When the person wrote a comment, do not copy its text for other tickets. Add a draftReply step whose example input is the person's comment,",
        "then an addComment step whose body is {{steps.<draftStepId>.body}} with the same visibility the person used.",
        "When the person made a judgement (closing, prioritizing, routing), add a decide or classifyRequest step and gate later steps with onlyIf.",
        "Pick the trigger event that started the person's work, and restrict issueTypes to the types the person worked on.",
        "Mark approval true on steps that send customer-visible replies or close work unless the person clearly does this for every ticket.",
        "Use only the listed actions and their input names. List every assumption you made.",
      ].join(" "),
      prompt: [
        `Project: ${key}. Person's note about the workflow: ${session.note || "none"}.`,
        llm.data("available actions", catalogForModel()),
        llm.data(
          "recorded steps in order",
          steps.map((step) => ({ at: step.at, source: step.source, action: step.action, input: step.input, issueType: step.issueType, hints: step.hints })),
        ),
        llm.data("work items the person touched", issues),
      ].join("\n\n"),
      schema: RECIPE_SCHEMA,
    });
  } else {
    draft = literalRecipe(session, steps);
  }
  const recipe = validateRecipe(draft, key);
  return {
    ...recipe,
    id: newId("recipe"),
    status: "draft",
    sessionId,
    baselineMs: session.durationMs || 0,
    learnedWithAi: await llm.isConfigured(),
  };
}

async function saveRecipe({ projectKey, recipe }, ctx) {
  const key = jira.asProjectKey(projectKey);
  const existing = recipe.id ? await getItem("recipe", key, recipe.id) : null;
  const valid = validateRecipe(recipe, key);
  const saved = {
    ...(existing || {}),
    ...valid,
    id: existing?.id || recipe.id || newId("recipe"),
    status: existing?.status === "published" ? "draft" : existing?.status || "draft",
    ownerAccountId: existing?.ownerAccountId || ctx.accountId,
    sessionId: existing?.sessionId || recipe.sessionId || "",
    baselineMs: Number(existing?.baselineMs || recipe.baselineMs || 0),
    stats: existing?.stats || { runs: 0, completed: 0, failed: 0, paused: 0, skipped: 0, writes: 0, timeSavedMs: 0, aiCalls: 0 },
    updatedAt: new Date().toISOString(),
    createdAt: existing?.createdAt || new Date().toISOString(),
  };
  await putItem("recipe", key, saved);
  await refreshActiveIndex(key);
  await graph.queueSync("playbook", key, { recipeId: saved.id }, ctx.accountId);
  return saved;
}

async function setRecipeStatus({ projectKey, recipeId, status }, ctx) {
  if (!["published", "paused", "draft"].includes(status)) throw new Error("Unknown recipe status.");
  const recipe = await getRecipe(projectKey, recipeId);
  recipe.status = status;
  if (status === "published") {
    // Autonomous runs act as the person who publishes, so their Jira permissions apply.
    recipe.ownerAccountId = ctx.accountId;
    recipe.publishedAt = new Date().toISOString();
  }
  await putItem("recipe", recipe.projectKey, recipe);
  await refreshActiveIndex(recipe.projectKey);
  await graph.queueSync("playbook", recipe.projectKey, { recipeId: recipe.id }, ctx.accountId);
  return recipe;
}

async function deleteRecipe({ projectKey, recipeId }, ctx) {
  const recipe = await getRecipe(projectKey, recipeId);
  await deleteItem("recipe", recipe.projectKey, recipe.id);
  await refreshActiveIndex(recipe.projectKey);
  await graph.queueSync("playbook", recipe.projectKey, { recipeId: recipe.id }, ctx?.accountId);
  return { deleted: recipe.id };
}

async function refreshActiveIndex(projectKey) {
  const recipes = await listRecipes({ projectKey });
  const active = recipes
    .filter((recipe) => recipe.status === "published" && recipe.trigger?.event !== "manual")
    .map((recipe) => ({ id: recipe.id, trigger: recipe.trigger }));
  await write(`recipes:active:${projectKey}`, { recipes: active });
}

// ---------- engine ----------

function getPath(vars, path) {
  return path.split(".").reduce((value, part) => (value === undefined || value === null ? undefined : value[part]), vars);
}

function resolveValue(value, vars) {
  if (typeof value !== "string") return value;
  const whole = value.match(/^\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}$/);
  if (whole) {
    const found = getPath(vars, whole[1]);
    return found === undefined ? "" : found;
  }
  return value.replace(TEMPLATE, (_, path) => {
    const found = getPath(vars, path);
    if (found === undefined || found === null) return "";
    return typeof found === "string" ? found : JSON.stringify(found);
  });
}

function resolveInput(input, vars) {
  const out = {};
  for (const [name, value] of Object.entries(input || {})) {
    let resolved = resolveValue(value, vars);
    if (typeof resolved === "string" && /^[[{]/.test(resolved.trim())) {
      try {
        resolved = JSON.parse(resolved);
      } catch (error) {
        // keep text
      }
    }
    out[name] = resolved;
  }
  return out;
}

function truthy(value) {
  if (typeof value === "string") return !["", "false", "no", "0"].includes(value.trim().toLowerCase());
  return Boolean(value);
}

async function issueVars(actor, issueKey) {
  if (!issueKey) return {};
  const issue = await jira.getIssue(actor, issueKey, { comments: 0 });
  return {
    key: issue.key,
    summary: issue.summary,
    type: issue.type,
    status: issue.status,
    priority: issue.priority,
    reporterId: issue.reporter?.accountId || "",
    assigneeId: issue.assignee?.accountId || "",
    projectKey: issue.projectKey,
  };
}

async function executeRecipe(job) {
  const { projectKey, recipeId, issueKey, triggerActor, eventType, mode, resumeRunId, approvedStepId } = job.input;
  const recipe = await getRecipe(projectKey, recipeId);
  const owner = recipe.ownerAccountId || job.accountId;
  const dryRun = mode === "dryRun";

  let run = resumeRunId ? await getItem("run", recipe.projectKey, resumeRunId) : null;
  // A person who starts a run acts as themselves; event-triggered runs act as the publisher.
  const actor = run?.actor || job.accountId || owner;
  const ctx = { actor, accountId: actor, triggerActor: triggerActor || run?.triggerActor || actor, projectKey: recipe.projectKey };
  if (!run) {
    run = {
      actor,
      id: newId("run"),
      recipeId: recipe.id,
      recipeName: recipe.name,
      projectKey: recipe.projectKey,
      issueKey: issueKey || "",
      eventType: eventType || "manual",
      triggerActor: triggerActor || job.accountId,
      mode: dryRun ? "dryRun" : "run",
      status: "running",
      steps: [],
      vars: {},
      startedAt: new Date().toISOString(),
      activeMs: 0,
    };
  }
  const startedAt = Date.now();
  const vars = {
    issue: await issueVars(actor, run.issueKey),
    trigger: { actor: run.triggerActor, eventType: run.eventType },
    project: { key: recipe.projectKey },
    steps: run.vars || {},
  };

  if (!resumeRunId && recipe.condition?.question && run.issueKey) {
    const decision = await runCatalogAction("decide", { issueKey: run.issueKey, question: recipe.condition.question }, ctx);
    run.condition = decision;
    if (!decision.answer) {
      run.status = "skipped";
      return finishRun(recipe, run, startedAt, `Condition not met: ${decision.reason}`);
    }
  }

  const done = new Set(run.steps.filter((step) => ["done", "skipped", "would run"].includes(step.status)).map((step) => step.id));
  for (const step of recipe.steps) {
    if (done.has(step.id)) continue;
    const record = { id: step.id, action: step.action, status: "running", startedAt: new Date().toISOString() };
    run.steps = run.steps.filter((item) => item.id !== step.id).concat(record);
    if (step.onlyIf && !truthy(resolveValue(`{{${step.onlyIf}}}`, vars))) {
      record.status = "skipped";
      record.reason = `${step.onlyIf} was false`;
      continue;
    }
    const input = resolveInput(step.input, vars);
    record.input = input;
    const kind = ACTIONS[step.action].kind;
    if (kind === "write") {
      if (dryRun) {
        record.status = "would run";
        continue;
      }
      const needsApproval = recipe.status !== "published" || step.approval;
      if (needsApproval && approvedStepId !== step.id) {
        record.status = "waiting for approval";
        run.status = "paused";
        run.pausedAt = step.id;
        run.vars = vars.steps;
        await putItem("approval", recipe.projectKey, {
          id: run.id,
          runId: run.id,
          recipeId: recipe.id,
          recipeName: recipe.name,
          issueKey: run.issueKey,
          stepId: step.id,
          action: step.action,
          input,
          why: step.why,
          at: new Date().toISOString(),
        });
        return finishRun(recipe, run, startedAt);
      }
    }
    try {
      const output = await runCatalogAction(step.action, input, ctx);
      vars.steps[step.id] = output;
      record.output = output;
      record.status = "done";
      if (kind === "write") {
        await addAudit({ action: step.action, accountId: actor, allowed: true, target: input.issueKey || "", source: `recipe ${recipe.name}` });
      }
    } catch (error) {
      record.status = "failed";
      record.error = error.message;
      run.status = "failed";
      run.error = `${step.id} (${step.action}): ${error.message}`;
      return finishRun(recipe, run, startedAt);
    }
  }
  run.status = dryRun ? "previewed" : "completed";
  return finishRun(recipe, run, startedAt);
}

async function finishRun(recipe, run, startedAt, reason) {
  run.activeMs = Number(run.activeMs || 0) + (Date.now() - startedAt);
  if (reason) run.reason = reason;
  if (run.status !== "paused") {
    run.finishedAt = new Date().toISOString();
    delete run.pausedAt;
  }
  if (run.mode !== "dryRun") {
    await putItem("run", recipe.projectKey, run, { ttl: { value: 180, unit: "DAYS" } });
    if (run.status !== "paused") await deleteItem("approval", recipe.projectKey, run.id);
    const stats = recipe.stats || { runs: 0, completed: 0, failed: 0, paused: 0, skipped: 0, writes: 0, timeSavedMs: 0, aiCalls: 0 };
    const fresh = await getItem("recipe", recipe.projectKey, recipe.id);
    if (fresh) {
      const s = fresh.stats || stats;
      if (run.status === "completed") {
        s.runs += 1;
        s.completed += 1;
        s.writes += run.steps.filter((step) => step.status === "done" && ACTIONS[step.action].kind === "write").length;
        if (fresh.baselineMs) s.timeSavedMs += Math.max(0, fresh.baselineMs - run.activeMs);
      } else if (run.status === "failed") {
        s.runs += 1;
        s.failed += 1;
      } else if (run.status === "skipped") {
        s.skipped += 1;
      } else if (run.status === "paused") {
        s.paused += 1;
      }
      s.lastRunAt = new Date().toISOString();
      fresh.stats = s;
      await putItem("recipe", recipe.projectKey, fresh);
      if (["completed", "failed"].includes(run.status)) await graph.queueSync("playbook", recipe.projectKey, { recipeId: recipe.id });
    }
  }
  return run;
}

async function runRecipe({ projectKey, recipeId, issueKey }, ctx) {
  const recipe = await getRecipe(projectKey, recipeId);
  const key = issueKey ? jira.asIssueKey(issueKey) : "";
  if (recipe.steps.some((step) => JSON.stringify(step.input).includes("{{issue.")) && !key) {
    throw new Error("Choose the work item this recipe should run on.");
  }
  if (key) await jira.getIssue(ctx.actor, key, { comments: 0 });
  return startJob(
    "recipe",
    { projectKey: recipe.projectKey, recipeId: recipe.id, issueKey: key, triggerActor: ctx.accountId, eventType: "manual", mode: "run" },
    ctx.accountId,
    { concurrencyKey: `${recipe.id}:${key}` },
  );
}

async function backtestRecipe({ projectKey, recipeId, sample }, ctx) {
  const recipe = await getRecipe(projectKey, recipeId);
  return startJob("backtest", { projectKey: recipe.projectKey, recipeId: recipe.id, sample: Math.min(Number(sample) || 3, 5) }, ctx.accountId);
}

async function executeBacktest(job) {
  const { projectKey, recipeId, sample } = job.input;
  const recipe = await getRecipe(projectKey, recipeId);
  const types = recipe.trigger.issueTypes.length ? ` AND issuetype in (${recipe.trigger.issueTypes.map(jira.jqlString).join(",")})` : "";
  const issues = await jira.searchIssues(job.accountId, `project = ${recipe.projectKey}${types} ORDER BY created DESC`, { max: sample });
  const previews = [];
  for (const issue of issues) {
    try {
      const run = await executeRecipe({
        accountId: job.accountId,
        input: { projectKey, recipeId, issueKey: issue.key, triggerActor: job.accountId, eventType: "backtest", mode: "dryRun" },
      });
      previews.push({ issueKey: issue.key, summary: issue.summary, status: run.status, reason: run.reason || run.error || "", steps: run.steps });
    } catch (error) {
      previews.push({ issueKey: issue.key, summary: issue.summary, status: "failed", reason: error.message, steps: [] });
    }
  }
  return { recipeId, matched: issues.length, previews };
}

async function listRuns({ projectKey, recipeId }) {
  const runs = await listItems("run", jira.asProjectKey(projectKey), { max: 200 });
  return recipeId ? runs.filter((run) => run.recipeId === recipeId) : runs;
}

async function listApprovals({ projectKey }) {
  return listItems("approval", jira.asProjectKey(projectKey), { max: 100 });
}

async function decideApproval({ projectKey, runId, approve }, ctx) {
  const key = jira.asProjectKey(projectKey);
  const approval = await getItem("approval", key, runId);
  if (!approval) throw new Error("That approval is no longer waiting.");
  if (!approve) {
    const run = await getItem("run", key, runId);
    await deleteItem("approval", key, runId);
    if (run) {
      run.status = "rejected";
      run.finishedAt = new Date().toISOString();
      run.rejectedBy = ctx.accountId;
      await putItem("run", key, run, { ttl: { value: 180, unit: "DAYS" } });
    }
    return { runId, status: "rejected" };
  }
  await deleteItem("approval", key, runId);
  return startJob(
    "recipe",
    { projectKey: key, recipeId: approval.recipeId, issueKey: approval.issueKey, resumeRunId: runId, approvedStepId: approval.stepId, approvedBy: ctx.accountId },
    ctx.accountId,
  );
}

// ---------- event entry ----------

function matchesTrigger(trigger, event, issue) {
  const types = (trigger.issueTypes || []).map((type) => type.toLowerCase());
  if (types.length && !types.includes(String(issue.type).toLowerCase())) return false;
  switch (trigger.event) {
    case "issue_created":
      return event.eventType === "avi:jira:created:issue";
    case "issue_assigned":
      return event.eventType === "avi:jira:assigned:issue";
    case "issue_commented":
      if (event.eventType !== "avi:jira:commented:issue") return false;
      return trigger.commentBy !== "reporter" || event.atlassianId === issue.reporterId;
    case "status_changed": {
      if (event.eventType !== "avi:jira:updated:issue") return false;
      const change = (event.changelog?.items || []).find((item) => item.field === "status");
      if (!change) return false;
      return !trigger.toStatus || String(change.toString).toLowerCase() === trigger.toStatus.toLowerCase();
    }
    default:
      return false;
  }
}

async function onJiraEvent(event) {
  if (event.selfGenerated) return;
  const issue = issueFields(event.issue);
  if (!issue.key || !issue.projectKey) return;

  const capture = await read(`capture:project:${issue.projectKey}`, { accountIds: [] });
  if (event.atlassianId && capture.accountIds.includes(event.atlassianId)) {
    const active = await read(`capture:active:${event.atlassianId}`, null);
    if (active && active.projectKey === issue.projectKey) {
      for (const step of await normalizeEvent(event)) await appendStep(active.id, step);
    }
  }

  const index = await read(`recipes:active:${issue.projectKey}`, { recipes: [] });
  for (const entry of index.recipes) {
    if (!matchesTrigger(entry.trigger, event, issue)) continue;
    const guardKey = `recipe-guard:${entry.id}:${issue.key}:${event.eventType}`;
    if (await read(guardKey, null)) continue;
    await write(guardKey, { at: Date.now() }, { ttl: { value: 2, unit: "MINUTES" } });
    await startJob(
      "recipe",
      { projectKey: issue.projectKey, recipeId: entry.id, issueKey: issue.key, triggerActor: event.atlassianId || "", eventType: entry.trigger.event, mode: "run" },
      "",
      { concurrencyKey: `${entry.id}:${issue.key}` },
    );
  }
}

module.exports = {
  TRIGGERS,
  startCapture,
  stopCapture,
  activeCapture,
  listCaptures,
  getCapture,
  recordPicoloStep,
  learnRecipe,
  saveRecipe,
  listRecipes,
  setRecipeStatus,
  deleteRecipe,
  runRecipe,
  backtestRecipe,
  executeRecipe,
  executeBacktest,
  listRuns,
  listApprovals,
  decideApproval,
  onJiraEvent,
  _test: { validateRecipe, resolveInput, matchesTrigger, normalizeEvent, literalRecipe, issueFields },
};
