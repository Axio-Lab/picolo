const jira = require("./jira");
const llm = require("./llm");
const { ACTIONS, catalogForModel, runCatalogAction } = require("./actions");
const { newId, putItem, getItem, deleteItem, listItems } = require("./store");
const { startJob } = require("./jobs");
const { addAudit } = require("./auth");

const MAX_TURNS = 8;

const SPECIALISTS = [
  {
    id: "project-agent",
    name: "Picolo Project",
    instructions: "Report progress, blockers, stale work, and release risk for the project. Cite work item keys.",
    tools: ["getProjectHealth", "getReleaseReadiness", "searchIssues", "getIssue", "summarizeIssue"],
    writePolicy: "approve",
  },
  {
    id: "qa-agent",
    name: "Picolo QA",
    instructions: "Find coverage gaps, draft tests for untested work, and explain failing results and the release verdict.",
    tools: ["getTraceability", "getReleaseReadiness", "getQualityTrends", "getIssue", "searchIssues", "draftTestCases", "saveTestCases"],
    writePolicy: "approve",
  },
  {
    id: "service-agent",
    name: "Picolo Service",
    instructions:
      "Work the service queue: classify each request, find duplicates, draft the reply, and propose routing or resolution. Replies to customers are public comments.",
    tools: ["searchIssues", "getIssue", "classifyRequest", "findSimilarIssues", "draftReply", "addComment", "assignIssue", "transitionIssue", "setPriority"],
    writePolicy: "approve",
  },
  {
    id: "devops-agent",
    name: "Picolo DevOps",
    instructions: "Connect pull requests, test results, and walkthroughs to release risk. Never claim a pipeline result that was not returned.",
    tools: ["getReleaseReadiness", "getQualityTrends", "getPullRequests", "getLinkedLoom", "getIssue", "searchIssues"],
    writePolicy: "approve",
  },
  {
    id: "bug-audit-agent",
    name: "Picolo Bug Audit",
    instructions:
      "Audit open bugs: find incomplete reports, duplicates, and wrong priorities. Propose a comment asking for missing information, a priority change, or a duplicate link.",
    tools: ["searchIssues", "getIssue", "auditBug", "findSimilarIssues", "addComment", "setPriority", "linkIssues", "addLabels"],
    writePolicy: "approve",
  },
];

async function listAgents() {
  const custom = await listItems("agent", "site", { max: 50 });
  return [...SPECIALISTS.map((agent) => ({ ...agent, kind: "Specialist" })), ...custom.map((agent) => ({ ...agent, kind: "Custom" }))];
}

async function findAgent(agentId) {
  const agents = await listAgents();
  const agent = agents.find((item) => item.id === agentId);
  if (!agent) throw new Error("Agent not found.");
  return agent;
}

async function saveAgentDefinition({ id, name, instructions, tools, writePolicy }, ctx) {
  const allowed = (Array.isArray(tools) ? tools : []).filter((tool) => ACTIONS[tool]);
  if (!allowed.length) throw new Error("Choose at least one tool for the agent.");
  if (!jira.plain(name, 80).trim()) throw new Error("Name the agent.");
  if (!jira.plain(instructions, 4000).trim()) throw new Error("Write the agent's instructions.");
  const existing = id ? await getItem("agent", "site", id) : null;
  const agent = {
    id: existing?.id || newId("agent"),
    name: jira.plain(name, 80).trim(),
    instructions: jira.plain(instructions, 4000).trim(),
    tools: allowed,
    writePolicy: writePolicy === "auto" ? "auto" : "approve",
    createdBy: existing?.createdBy || ctx.accountId,
    updatedAt: new Date().toISOString(),
  };
  await putItem("agent", "site", agent);
  return agent;
}

async function deleteAgentDefinition({ agentId }) {
  if (SPECIALISTS.some((agent) => agent.id === agentId)) throw new Error("Specialists cannot be deleted.");
  await deleteItem("agent", "site", agentId);
  return { deleted: agentId };
}

async function runAgent({ agentId, goal, projectKey, issueKey }, ctx) {
  const agent = await findAgent(agentId);
  const key = jira.asProjectKey(projectKey);
  const task = jira.plain(goal, 2000).trim();
  if (!task) throw new Error("Tell the agent what to do.");
  if (!(await llm.isConfigured())) throw new Error("Add a Gemini API key in Admin to run agents.");
  return startJob("agent", { agentId: agent.id, goal: task, projectKey: key, issueKey: issueKey ? jira.asIssueKey(issueKey) : "" }, ctx.accountId);
}

const turnSchema = (tools) => ({
  type: "object",
  properties: {
    thought: { type: "string", description: "One sentence on what you will do next and why." },
    done: { type: "boolean" },
    answer: { type: "string", description: "Final answer for the person when done is true. Cite work item keys." },
    action: {
      type: "object",
      description: "The tool to call this turn. Use name none when done is true.",
      properties: {
        name: { type: "string", enum: ["none", ...tools] },
        input: {
          type: "array",
          items: { type: "object", properties: { name: { type: "string" }, value: { type: "string" } }, required: ["name", "value"] },
        },
      },
      required: ["name", "input"],
    },
  },
  required: ["thought", "done", "answer", "action"],
});

function shrink(value) {
  const text = JSON.stringify(value);
  return text.length > 6000 ? `${text.slice(0, 6000)}... (truncated)` : text;
}

function parseInput(pairs) {
  const input = {};
  for (const pair of pairs || []) {
    let value = pair.value;
    if (typeof value === "string" && /^[[{]/.test(value.trim())) {
      try {
