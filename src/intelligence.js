const jira = require("./jira");
const llm = require("./llm");
const { ACTIONS, catalogForModel, issueBrief, deliveryOf } = require("./actions");

const STOP = new Set(["what", "which", "where", "when", "who", "why", "how", "is", "are", "the", "and", "for", "with", "this", "that", "our", "any", "there", "about", "from", "have", "has", "does", "should", "can"]);

function terms(question) {
  return [...new Set(String(question || "").toLowerCase().match(/[a-z0-9][a-z0-9-]{2,}/g) || [])]
    .filter((word) => !STOP.has(word))
    .slice(0, 6);
}

async function gatherSources(question, projectKey, issueKey, actor) {
  const sources = [];
  const seen = new Set();
  const add = (issue) => {
    if (!issue?.key || seen.has(issue.key)) return;
    seen.add(issue.key);
    sources.push(issue);
  };
  if (issueKey) {
    const [focus, delivery] = await Promise.all([issueBrief(actor, issueKey, 10), deliveryOf(actor, issueKey)]);
    if (delivery) focus.delivery = delivery;
    add(focus);
    for (const link of focus.links || []) {
      if (link.key) add({ key: link.key, summary: link.summary, status: link.status, relation: link.type });
    }
  }
  const words = terms(question);
  if (words.length) {
    const text = words.map((word) => `text ~ ${jira.jqlString(word)}`).join(" OR ");
    const found = await jira.searchIssues(actor, `project = ${projectKey} AND (${text}) ORDER BY updated DESC`, { max: 12 });
    found.forEach(add);
  }
  const recent = await jira.searchIssues(actor, `project = ${projectKey} AND statusCategory != Done ORDER BY updated DESC`, { max: 15 });
  recent.forEach(add);
  // Fetch full text for the most relevant hits so answers can quote descriptions and comments.
  const detailed = [];
  for (const source of sources.slice(0, 8)) {
    if (source.description !== undefined) detailed.push(source);
    else {
      try {
        detailed.push(await issueBrief(actor, source.key, 3));
      } catch (error) {
        detailed.push(source);
      }
    }
  }
  return [...detailed, ...sources.slice(8, 30)];
}

const ANSWER_SCHEMA = {
  type: "object",
  properties: {
    answer: { type: "string" },
    citations: { type: "array", items: { type: "string" }, description: "Work item keys the answer relies on." },
    confidence: { type: "string", enum: ["high", "medium", "low"] },
    followUps: { type: "array", items: { type: "string" } },
    proposal: {
      type: "object",
      description: "Set action to none unless the person asked Picolo to change something.",
      properties: {
        action: { type: "string", enum: ["none", ...Object.keys(ACTIONS).filter((name) => ACTIONS[name].kind === "write")] },
        input: {
          type: "array",
          items: { type: "object", properties: { name: { type: "string" }, value: { type: "string" } }, required: ["name", "value"] },
        },
        summary: { type: "string" },
      },
      required: ["action", "input", "summary"],
    },
  },
  required: ["answer", "citations", "confidence", "followUps", "proposal"],
};

async function askContext({ projectKey, issueKey, question }, ctx) {
  const key = jira.asProjectKey(projectKey);
  const asked = jira.plain(question, 2000).trim();
  if (!asked) throw new Error("Ask a question.");
  const sources = await gatherSources(asked, key, issueKey ? jira.asIssueKey(issueKey) : "", ctx.actor);
  if (!sources.length) {
    return { answer: "No work items in this project are visible to you, so Picolo has nothing to answer from.", citations: [], sources: [], confidence: "low", followUps: [], proposal: null };
  }
  const result = await llm.generate({
    tier: "fast",
    timeoutMs: ctx.aiBudgetMs || 22000,
    maxTokens: 3000,
    system:
      "You answer questions about a Jira project for the person asking. Answer only from the work items provided and cite their keys. " +
      "A work item's delivery field holds its linked pull requests, deployments, and goals from Teamwork Graph. " +
      "If the work items do not contain the answer, say what is missing. When the person asks you to change something, " +
      "fill proposal with one action from the allowed list; Picolo will ask them to confirm before it runs.",
    prompt: [
      `Project ${key}.${issueKey ? ` The person is looking at ${issueKey}.` : ""}`,
      `Question: ${asked}`,
      llm.data("allowed write actions", catalogForModel(Object.keys(ACTIONS).filter((name) => ACTIONS[name].kind === "write"))),
      llm.data("work items", sources),
    ].join("\n\n"),
    schema: ANSWER_SCHEMA,
  });
  const known = new Set(sources.map((source) => source.key));
  const proposal =
    result.proposal?.action && result.proposal.action !== "none" && ACTIONS[result.proposal.action]?.kind === "write"
    ? {
        action: result.proposal.action,
        input: Object.fromEntries((result.proposal.input || []).map((pair) => [pair.name, pair.value])),
        summary: result.proposal.summary,
      }
    : null;
  return {
    answer: result.answer,
    citations: (result.citations || []).filter((citation) => known.has(citation)),
    confidence: result.confidence,
    followUps: (result.followUps || []).slice(0, 3),
    proposal,
    sources: sources.map((source) => ({ key: source.key, summary: source.summary, status: source.status })),
  };
}

const DRAFT_KINDS = {
  story: "a user story with a clear summary, the user need, and acceptance criteria as a numbered list",
  acceptance: "acceptance criteria for the work item as a numbered list of testable statements",
  releaseNotes: "customer-facing release notes grouped into New, Improved, and Fixed, from the completed work items",
  standup: "a standup update: done since yesterday, in progress, and blocked, naming work item keys",
  bugReport: "a complete bug report with steps to reproduce, expected result, actual result, and environment",
};

async function draftContent({ projectKey, issueKey, kind, prompt: extra, version }, ctx) {
  const key = jira.asProjectKey(projectKey);
  const goal = DRAFT_KINDS[kind] || DRAFT_KINDS.story;
  let material = [];
  if (issueKey) material.push(await issueBrief(ctx.actor, issueKey, 10));
  if (kind === "releaseNotes") {
    const jql = version
      ? `project = ${key} AND fixVersion = ${jira.jqlString(version)} AND statusCategory = Done`
      : `project = ${key} AND resolved >= -14d`;
    material = material.concat(await jira.searchIssues(ctx.actor, jql, { max: 60 }));
  }
  if (kind === "standup") {
    material = material.concat(
      await jira.searchIssues(ctx.actor, `project = ${key} AND updated >= -1d ORDER BY status`, { max: 60 }),
    );
  }
  const result = await llm.generate({
    tier: "fast",
    timeoutMs: ctx.aiBudgetMs || 22000,
    maxTokens: 3000,
    system: `Write ${goal}. Use only facts from the data; leave a clearly marked TODO where information is missing.`,
    prompt: [extra ? `Instructions from the person: ${jira.plain(extra, 2000)}` : "", llm.data("work items", material)].filter(Boolean).join("\n\n"),
    schema: {
      type: "object",
      properties: { title: { type: "string" }, body: { type: "string" } },
      required: ["title", "body"],
    },
  });
  return { kind: kind || "story", title: result.title, body: result.body, basedOn: material.map((item) => item.key).filter(Boolean) };
}

module.exports = { askContext, draftContent, DRAFT_KINDS };
