const crypto = require("crypto");
const jira = require("./jira");
const llm = require("./llm");
const graph = require("./graph");
const { read, write, newId, putItem, getItem, deleteItem, listItems, getSecret, setSecret } = require("./store");

const RESULT_STATUSES = ["passed", "failed", "blocked", "skipped"];
const TEST_KINDS = ["positive", "negative", "edge", "regression"];
const NON_REQUIREMENT_TYPES = /^(bug|epic|sub-?task|test)$/i;
const BLOCKING_PRIORITY = /^(highest|blocker|critical)$/i;
const CI_TOKEN_SECRET = "ci:token";
const QUALITY_SETTINGS_KEY = "settings:quality";

async function qualitySettings() {
  const stored = await read(QUALITY_SETTINGS_KEY, {});
  return { defectOnCiFailure: stored.defectOnCiFailure !== false };
}

async function saveQualitySettings({ defectOnCiFailure }) {
  const value = { defectOnCiFailure: Boolean(defectOnCiFailure) };
  await write(QUALITY_SETTINGS_KEY, value);
  return value;
}

function cleanTest(raw, projectKey, issueKey, accountId) {
  const steps = Array.isArray(raw.steps) ? raw.steps : String(raw.steps || "").split("\n");
  const test = {
    id: raw.id && String(raw.id).startsWith("test-") ? raw.id : newId("test"),
    projectKey,
    issueKey: issueKey ? jira.asIssueKey(issueKey) : "",
    title: jira.plain(raw.title, 200).trim(),
    kind: TEST_KINDS.includes(raw.kind) ? raw.kind : "positive",
    preconditions: jira.plain(raw.preconditions, 1000).trim(),
    steps: steps.map((step) => jira.plain(step, 500).trim()).filter(Boolean).slice(0, 30),
    expected: jira.plain(raw.expected, 1000).trim(),
    priority: ["High", "Medium", "Low"].includes(raw.priority) ? raw.priority : "Medium",
    lastStatus: raw.lastStatus || "not run",
    lastRunAt: raw.lastRunAt || "",
    createdBy: raw.createdBy || accountId || "",
    createdAt: raw.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  if (!test.title) throw new Error("Every test needs a title.");
  if (!test.steps.length) throw new Error(`"${test.title}" needs at least one step.`);
  if (!test.expected) throw new Error(`"${test.title}" needs an expected result.`);
  return test;
}

async function listTests({ projectKey, issueKey }) {
  const key = jira.asProjectKey(projectKey);
  const tests = await listItems("test", key, { max: 3000 });
  return issueKey ? tests.filter((test) => test.issueKey === jira.asIssueKey(issueKey)) : tests;
}

async function saveTestCases({ projectKey, issueKey, tests }, ctx) {
  const key = jira.asProjectKey(projectKey);
  if (issueKey) await jira.getIssue(ctx.actor, issueKey, { comments: 0 });
  const list = Array.isArray(tests) ? tests : [tests];
  if (!list.length) throw new Error("Select at least one test to save.");
  const saved = [];
  for (const raw of list) {
    const existing = raw.id ? await getItem("test", key, raw.id) : null;
    const test = cleanTest({ ...(existing || {}), ...raw }, key, issueKey || raw.issueKey || existing?.issueKey, ctx.accountId);
    await putItem("test", key, test);
    saved.push(test);
  }
  for (const changed of new Set(saved.map((test) => test.issueKey).filter(Boolean))) {
    await graph.queueSync("tests", key, { issueKey: changed }, ctx.accountId);
  }
  return { saved: saved.length, tests: saved };
}

async function deleteTest({ projectKey, testId }, ctx) {
  const key = jira.asProjectKey(projectKey);
  const test = await getItem("test", key, testId);
  if (!test) throw new Error("That test is not saved for this project.");
  await deleteItem("test", key, testId);
  if (test.issueKey) await graph.queueSync("tests", key, { issueKey: test.issueKey }, ctx?.accountId);
  return { deleted: testId };
}

async function issueContextForTests(actor, issueKey) {
  const issue = await jira.getIssue(actor, issueKey, { comments: 10 });
  let looms = [];
  try {
    looms = (await jira.remoteLinks(actor, issueKey)).filter((link) => /loom\.com/i.test(link.url));
  } catch (error) {
    looms = [];
  }
  return { issue, looms };
}

const TEST_SCHEMA = {
  type: "object",
  properties: {
    tests: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          kind: { type: "string", enum: TEST_KINDS },
          preconditions: { type: "string" },
          steps: { type: "array", items: { type: "string" } },
          expected: { type: "string" },
          priority: { type: "string", enum: ["High", "Medium", "Low"] },
          covers: { type: "string", description: "The acceptance criterion or behavior this test checks, quoted from the work item." },
        },
        required: ["title", "kind", "preconditions", "steps", "expected", "priority", "covers"],
      },
    },
    gaps: {
      type: "array",
      items: { type: "string" },
      description: "Questions for the product owner where the work item is ambiguous or missing acceptance criteria.",
    },
  },
  required: ["tests", "gaps"],
};

// fast is used where the caller has a short time budget, such as Rovo actions.
async function generateTestCases({ projectKey, issueKey, fast }, ctx) {
  const key = jira.asProjectKey(projectKey || String(issueKey || "").split("-")[0]);
  const { issue, looms } = await issueContextForTests(ctx.actor, issueKey);
  const existing = (await listTests({ projectKey: key, issueKey: issue.key })).map((test) => test.title);
  const result = await llm.generate({
