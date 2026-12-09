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
    tier: fast ? "fast" : "deep",
    timeoutMs: fast ? 45000 : 120000,
    maxTokens: 8000,
    system:
      "You are a senior QA engineer. Design manual test cases a tester can execute without guessing. " +
      "Cover each acceptance criterion with at least one positive test, add negative and edge cases for inputs, permissions, and failure paths, " +
      "and do not repeat tests that already exist. Each step is one concrete action. Never invent product behavior that the work item does not state; " +
      "put open questions in gaps instead.",
    prompt: [
      `Design test cases for ${issue.key}.`,
      llm.data("work item", {
        key: issue.key,
        type: issue.type,
        summary: issue.summary,
        description: issue.description,
        labels: issue.labels,
        components: issue.components,
        links: issue.links,
        comments: issue.comments.map((comment) => `${comment.author}: ${comment.body}`),
        loomWalkthroughs: looms.map((loom) => loom.title),
      }),
      llm.data("existing tests", existing),
    ].join("\n\n"),
    schema: TEST_SCHEMA,
  });
  const drafts = (result.tests || []).slice(0, 25).map((test) => ({
    ...test,
    id: newId("draft"),
    issueKey: issue.key,
  }));
  return { issueKey: issue.key, summary: issue.summary, drafts, gaps: (result.gaps || []).slice(0, 10) };
}

async function createDefect({ projectKey, test, run, notes }, ctx) {
  const key = jira.asProjectKey(projectKey);
  const lines = [
    `Test "${test.title}" ${run.status} ${run.source === "ci" ? `in CI${run.build ? ` build ${run.build}` : ""}` : "in a manual run"}.`,
    "",
    test.preconditions ? `Preconditions:\n${test.preconditions}` : "",
    `Steps:\n${test.steps.map((step, index) => `${index + 1}. ${step}`).join("\n")}`,
    "",
    `Expected:\n${test.expected}`,
    "",
    `Actual:\n${notes || run.notes || "Not recorded."}`,
    "",
    `Picolo test id: ${test.id}`,
  ].filter((line) => line !== null);
  const created = await jira.createIssue(ctx.actor, {
    projectKey: key,
    issueType: "Bug",
    summary: `[Test failed] ${test.title}`.slice(0, 255),
    description: lines.join("\n"),
    labels: ["picolo-defect"],
  });
  if (test.issueKey) {
    try {
      await jira.linkIssues(ctx.actor, { fromKey: created.key, toKey: test.issueKey, linkType: "Relates" });
    } catch (error) {
      console.warn("defect link failed", error.message);
    }
  }
  return created;
}

async function recordTestResult({ projectKey, testId, status, notes, build, createDefect: wantDefect, source }, ctx) {
  const key = jira.asProjectKey(projectKey);
  const value = String(status || "").toLowerCase();
  if (!RESULT_STATUSES.includes(value)) throw new Error("Result must be passed, failed, blocked, or skipped.");
  const test = await getItem("test", key, testId);
  if (!test) throw new Error("That test is not saved for this project.");
  const run = {
    id: newId("run"),
    testId: test.id,
    issueKey: test.issueKey,
    status: value,
    notes: jira.plain(notes, 2000),
    build: jira.plain(build, 100),
    source: source || "manual",
    by: ctx.accountId,
    at: new Date().toISOString(),
    defectKey: "",
  };
  if (value === "failed" && wantDefect) {
    const defect = await createDefect({ projectKey: key, test, run, notes }, ctx);
    run.defectKey = defect.key;
  }
  await putItem("testrun", key, run);
  test.lastStatus = value;
  test.lastRunAt = run.at;
  test.lastDefectKey = run.defectKey || test.lastDefectKey || "";
  await putItem("test", key, test);
  if (test.issueKey) await graph.queueSync("tests", key, { issueKey: test.issueKey }, ctx.accountId);
  return { run, test };
}

async function linkDefect({ projectKey, testId, notes }, ctx) {
  const key = jira.asProjectKey(projectKey);
  const test = await getItem("test", key, testId);
  if (!test) throw new Error("That test is not saved for this project.");
  const run = { status: test.lastStatus || "failed", source: "manual", notes };
  const defect = await createDefect({ projectKey: key, test, run, notes }, ctx);
  test.lastDefectKey = defect.key;
  await putItem("test", key, test);
  return defect;
}

async function getTraceability({ projectKey, issueKey }, ctx) {
  const key = jira.asProjectKey(projectKey);
  const tests = await listTests({ projectKey: key, issueKey });
  const runs = await listItems("testrun", key, { max: 2000 });
  const jql = issueKey
    ? `key = ${jira.asIssueKey(issueKey)}`
    : `project = ${key} AND issuetype not in (Bug, Epic) AND statusCategory != Done ORDER BY updated DESC`;
  const requirements = (await jira.searchIssues(ctx.actor, jql, { max: 200 })).filter(
    (issue) => !NON_REQUIREMENT_TYPES.test(issue.type),
  );
  const defectKeys = [...new Set(runs.map((run) => run.defectKey).concat(tests.map((test) => test.lastDefectKey)).filter(Boolean))];
  let defects = [];
  if (defectKeys.length) {
    defects = await jira.searchIssues(ctx.actor, `key in (${defectKeys.slice(0, 100).join(",")})`, { max: 100 });
  }
  const defectStatus = Object.fromEntries(defects.map((defect) => [defect.key, defect]));
  const rows = requirements.map((issue) => {
    const linked = tests.filter((test) => test.issueKey === issue.key);
    const runsForIssue = runs.filter((run) => run.issueKey === issue.key);
    const openDefects = [...new Set(runsForIssue.map((run) => run.defectKey).concat(linked.map((test) => test.lastDefectKey)).filter(Boolean))]
      .map((defectKey) => defectStatus[defectKey])
      .filter((defect) => defect && defect.statusCategory !== "done");
    return {
      key: issue.key,
      summary: issue.summary,
      status: issue.status,
      tests: linked.length,
      passed: linked.filter((test) => test.lastStatus === "passed").length,
      failed: linked.filter((test) => test.lastStatus === "failed").length,
      notRun: linked.filter((test) => test.lastStatus === "not run").length,
      openDefects: openDefects.map((defect) => ({ key: defect.key, summary: defect.summary, status: defect.status })),
    };
  });
  return {
    rows,
    tests: issueKey ? tests : [],
    runs: issueKey ? issueRuns(runs, issueKey) : runs.slice(0, 50),
  };
}

function issueRuns(runs, issueKey) {
  const key = jira.asIssueKey(issueKey);
  return runs.filter((run) => run.issueKey === key).slice(0, 100);
}

async function scopeIssues(actor, projectKey, version) {
  if (version) {
    return {
      label: `fix version ${version}`,
      issues: await jira.searchIssues(actor, `project = ${projectKey} AND fixVersion = ${jira.jqlString(version)}`, { max: 500 }),
    };
  }
  try {
    const sprint = await jira.searchIssues(actor, `project = ${projectKey} AND sprint in openSprints()`, { max: 500 });
    if (sprint.length) return { label: "the open sprint", issues: sprint };
  } catch (error) {
    // Projects without a board reject sprint JQL; fall back to recent work.
  }
  return {
    label: "open work and work resolved in the last 14 days",
    issues: await jira.searchIssues(actor, `project = ${projectKey} AND (statusCategory != Done OR resolved >= -14d)`, { max: 500 }),
  };
}

async function getReleaseReadiness({ projectKey, version }, ctx) {
  const key = jira.asProjectKey(projectKey);
  const { label, issues } = await scopeIssues(ctx.actor, key, version);
  const tests = await listTests({ projectKey: key });
  const requirements = issues.filter((issue) => !NON_REQUIREMENT_TYPES.test(issue.type));
  const openBugs = issues.filter((issue) => /^bug$/i.test(issue.type) && issue.statusCategory !== "done");
  const blockingBugs = openBugs.filter((issue) => BLOCKING_PRIORITY.test(issue.priority));
  const testsByIssue = {};
  for (const test of tests) (testsByIssue[test.issueKey] = testsByIssue[test.issueKey] || []).push(test);
  const untested = requirements.filter((issue) => !(testsByIssue[issue.key] || []).length);
  const failing = requirements.filter((issue) => (testsByIssue[issue.key] || []).some((test) => test.lastStatus === "failed"));
  const notRun = requirements.filter((issue) =>
    (testsByIssue[issue.key] || []).some((test) => ["not run", "blocked"].includes(test.lastStatus)),
  );
  const notDone = requirements.filter((issue) => issue.statusCategory !== "done");

  const graphContext = await deliveryFor(ctx.actor, requirements, issues);
  const linked = (issue) => graphContext.byKey[issue.key] || { pullRequests: [], deployments: [], goals: [] };
  const allPrs = issues.flatMap((issue) => linked(issue).pullRequests);
  const openPrOnDone = requirements.filter(
    (issue) => issue.statusCategory === "done" && linked(issue).pullRequests.some((pr) => ["OPEN", "DRAFT"].includes(pr.status)),
  );
  const failedDeploy = issues.filter((issue) => {
    const latest = [...linked(issue).deployments].sort((a, b) => String(b.at).localeCompare(String(a.at)))[0];
    return latest && ["FAILED", "ROLLED_BACK"].includes(latest.state);
  });
  const deployments = issues.flatMap((issue) => linked(issue).deployments);
  const goals = [...new Map(issues.flatMap((issue) => linked(issue).goals).map((goal) => [goal.url || goal.name, goal])).values()];

  const reasons = [];
  if (blockingBugs.length) reasons.push(`${blockingBugs.length} open bug(s) at Highest, Blocker, or Critical priority`);
  if (failing.length) reasons.push(`${failing.length} work item(s) with a failing test`);
  if (failedDeploy.length) reasons.push(`${failedDeploy.length} work item(s) whose latest deployment failed or rolled back`);
  const risks = [];
  if (openPrOnDone.length) risks.push(`${openPrOnDone.length} done work item(s) with a pull request still open`);
  if (untested.length) risks.push(`${untested.length} work item(s) with no test`);
  if (notRun.length) risks.push(`${notRun.length} work item(s) with tests not run or blocked`);
  if (openBugs.length - blockingBugs.length > 0) risks.push(`${openBugs.length - blockingBugs.length} other open bug(s)`);
  if (notDone.length) risks.push(`${notDone.length} work item(s) not done`);

  let verdict = "Ready";
  if (reasons.length) verdict = "Not ready";
  else if (risks.length) verdict = "At risk";
  const summary =
    verdict === "Ready"
      ? `Every work item in ${label} is done and has passing tests, with no open bugs.`
      : `${verdict} for ${label}: ${[...reasons, ...risks].join("; ")}.`;

  const pick = (list) => list.slice(0, 50).map((issue) => ({ key: issue.key, summary: issue.summary, status: issue.status, priority: issue.priority }));
  const decision = {
    projectKey: key,
    version: version || "",
    scope: label,
    verdict,
    summary,
    counts: {
      inScope: issues.length,
      requirements: requirements.length,
      covered: requirements.length - untested.length,
      untested: untested.length,
      failing: failing.length,
      notRun: notRun.length,
      openBugs: openBugs.length,
      blockingBugs: blockingBugs.length,
      notDone: notDone.length,
    },
    lists: {
      blockingBugs: pick(blockingBugs),
      failing: pick(failing),
      untested: pick(untested),
      openBugs: pick(openBugs),
      notDone: pick(notDone),
      openPrOnDone: pick(openPrOnDone),
      failedDeploy: pick(failedDeploy),
    },
    delivery: {
      available: graphContext.available,
      note: graphContext.reason || graphContext.errors?.[0] || "",
      checked: graphContext.checked || 0,
      pullRequests: {
        total: allPrs.length,
        open: allPrs.filter((pr) => ["OPEN", "DRAFT"].includes(pr.status)).length,
        merged: allPrs.filter((pr) => pr.status === "MERGED").length,
      },
      deployments: {
        total: deployments.length,
        successful: deployments.filter((deployment) => deployment.state === "SUCCESSFUL").length,
        failed: deployments.filter((deployment) => ["FAILED", "ROLLED_BACK"].includes(deployment.state)).length,
      },
      byKey: graphContext.byKey,
    },
    goals: goals.slice(0, 10),
    issueKeys: issues.slice(0, 50).map((issue) => issue.key),
    at: new Date().toISOString(),
    by: ctx.accountId,
  };
  await write(`decision:${key}`, { ...decision, delivery: { ...decision.delivery, byKey: undefined } });
  await putItem("decision", key, { id: newId("decision"), ...decision, lists: undefined, delivery: undefined });
  await graph.queueSync("decision", key, {}, ctx.accountId);
  return decision;
}

// Requirements first: they decide the verdict, and Teamwork Graph lookups are capped per request.
async function deliveryFor(actor, requirements, issues) {
  const ordered = [...new Map([...requirements, ...issues].map((issue) => [issue.key, issue])).values()];
  try {
    return await graph.deliveryContext(actor, ordered);
  } catch (error) {
    console.warn("teamwork graph lookup skipped", error.message);
    return { available: false, reason: error.message, byKey: {} };
  }
}

async function ciToken({ rotate } = {}) {
  let token = await getSecret(CI_TOKEN_SECRET);
  if (!token || rotate) {
    token = crypto.randomBytes(24).toString("hex");
    await setSecret(CI_TOKEN_SECRET, token);
  }
  return token;
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ""));
  const right = Buffer.from(String(b || ""));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

// CI posts { projectKey, build, results: [{ testId | title, status, message }] } with header x-picolo-token.
async function handleCiResults(body, headerToken) {
  const expected = await getSecret(CI_TOKEN_SECRET);
  if (!expected || !safeEqual(headerToken, expected)) {
    const error = new Error("Send the Picolo CI token in the x-picolo-token header.");
    error.status = 401;
    throw error;
  }
  const key = jira.asProjectKey(body.projectKey);
  const results = Array.isArray(body.results) ? body.results : [body];
  if (!results.length || results.length > 500) throw new Error("Send between 1 and 500 results.");
  const settings = await qualitySettings();
  const tests = await listTests({ projectKey: key });
  const byTitle = Object.fromEntries(tests.map((test) => [test.title.toLowerCase(), test]));
  const outcome = { recorded: 0, defects: [], unmatched: [] };
  for (const result of results) {
    const test = (result.testId && tests.find((item) => item.id === result.testId)) || byTitle[String(result.title || "").toLowerCase()];
    if (!test) {
      outcome.unmatched.push(result.testId || result.title || "unnamed");
      continue;
    }
    const recorded = await recordTestResult(
      {
        projectKey: key,
        testId: test.id,
        status: result.status,
        notes: result.message,
        build: body.build,
        source: "ci",
        createDefect: settings.defectOnCiFailure && String(result.status).toLowerCase() === "failed" && !test.lastDefectKey,
      },
      { actor: "app", accountId: "ci" },
    );
    outcome.recorded += 1;
    if (recorded.run.defectKey) outcome.defects.push(recorded.run.defectKey);
  }
  return outcome;
}

async function qualityTrends({ projectKey }) {
  const key = jira.asProjectKey(projectKey);
  const runs = await listItems("testrun", key, { max: 2000 });
  const since = Date.now() - 30 * 86400000;
  const recent = runs.filter((run) => Date.parse(run.at) >= since);
  const failed = recent.filter((run) => run.status === "failed");
  const failingByTest = {};
  for (const run of failed) failingByTest[run.testId] = (failingByTest[run.testId] || 0) + 1;
  const tests = await listTests({ projectKey: key });
  const titles = Object.fromEntries(tests.map((test) => [test.id, test.title]));
  return {
    tests: tests.length,
    runs30d: recent.length,
    passRate30d: recent.length ? Math.round((recent.filter((run) => run.status === "passed").length / recent.length) * 100) : null,
    failed30d: failed.length,
    ciRuns30d: recent.filter((run) => run.source === "ci").length,
    defectsRaised30d: recent.filter((run) => run.defectKey).length,
    flaky: Object.entries(failingByTest)
      .filter(([, count]) => count >= 2)
      .map(([testId, count]) => ({ testId, title: titles[testId] || testId, failures: count }))
      .slice(0, 10),
  };
}

module.exports = {
  RESULT_STATUSES,
  listTests,
  saveTestCases,
  deleteTest,
  generateTestCases,
  recordTestResult,
  linkDefect,
  getTraceability,
  getReleaseReadiness,
  ciToken,
  handleCiResults,
  qualityTrends,
  qualitySettings,
  saveQualitySettings,
};
