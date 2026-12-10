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
