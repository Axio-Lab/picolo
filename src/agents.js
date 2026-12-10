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
        value = JSON.parse(value);
      } catch (error) {
        // keep text
      }
    }
    input[pair.name] = value;
  }
  return input;
}

async function executeAgent(job) {
  const { agentId, goal, projectKey, issueKey } = job.input;
  const agent = await findAgent(agentId);
  const ctx = { actor: job.accountId, accountId: job.accountId, projectKey };
  const run = {
    id: newId("agentrun"),
    agentId: agent.id,
    agent: agent.name,
    goal,
    projectKey,
    issueKey,
    by: job.accountId,
    status: "running",
    turns: [],
    proposals: [],
    answer: "",
    startedAt: new Date().toISOString(),
  };
  const tools = catalogForModel(agent.tools);
  for (let turn = 0; turn < MAX_TURNS; turn += 1) {
    const step = await llm.generate({
      tier: "deep",
      timeoutMs: 90000,
      maxTokens: 3000,
      system: [
        `You are ${agent.name}, working inside Jira for a team. ${agent.instructions}`,
        "Work step by step. Each turn, either call one tool from the list or finish with done true and an answer.",
        "Use project and work item keys exactly as given. Never invent keys or results.",
        agent.writePolicy === "approve"
          ? "Write tools are proposals: the person approves them after you finish. After proposing what is needed, finish."
          : "Write tools run immediately.",
      ].join(" "),
      prompt: [
        `Project: ${projectKey}.${issueKey ? ` Work item: ${issueKey}.` : ""}`,
        `Task: ${goal}`,
        llm.data("tools", tools),
        llm.data(
          "previous turns",
          run.turns.map((item) => ({ thought: item.thought, action: item.action, input: item.input, result: item.result, error: item.error })),
        ),
        turn === MAX_TURNS - 1 ? "This is the last turn. Finish now with done true." : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
      schema: turnSchema(agent.tools),
    });
    if (step.done || !step.action?.name || step.action.name === "none") {
      run.answer = step.answer || step.thought;
      break;
    }
    const record = { thought: step.thought, action: step.action.name, input: parseInput(step.action.input) };
    run.turns.push(record);
    if (!agent.tools.includes(record.action) || !ACTIONS[record.action]) {
      record.error = `${record.action} is not one of this agent's tools.`;
      continue;
    }
    if (ACTIONS[record.action].kind === "write" && agent.writePolicy !== "auto") {
      record.result = "Proposed. Waiting for the person to approve.";
      run.proposals.push({ id: `p${run.proposals.length + 1}`, action: record.action, input: record.input, reason: step.thought, status: "proposed" });
      continue;
    }
    try {
      const result = await runCatalogAction(record.action, record.input, ctx);
      record.result = shrink(result);
      if (ACTIONS[record.action].kind === "write") {
        await addAudit({ action: record.action, accountId: job.accountId, allowed: true, target: record.input.issueKey || "", source: `agent ${agent.name}` });
      }
    } catch (error) {
      record.error = error.message;
    }
  }
  if (!run.answer) run.answer = "The agent stopped before finishing. Review the steps below.";
  run.status = run.proposals.length ? "needs approval" : "completed";
  run.finishedAt = new Date().toISOString();
  await putItem("agentrun", projectKey, run, { ttl: { value: 180, unit: "DAYS" } });
  return run;
}

async function listAgentRuns({ projectKey }) {
  return listItems("agentrun", jira.asProjectKey(projectKey), { max: 30 });
}

async function decideProposal({ projectKey, runId, proposalId, approve }, ctx) {
  const key = jira.asProjectKey(projectKey);
  const run = await getItem("agentrun", key, runId);
  if (!run) throw new Error("Agent run not found.");
  const proposal = run.proposals.find((item) => item.id === proposalId);
  if (!proposal || proposal.status !== "proposed") throw new Error("That proposal is no longer waiting.");
  if (approve) {
    try {
      proposal.result = await runCatalogAction(proposal.action, proposal.input, ctx);
      proposal.status = "done";
      await addAudit({ action: proposal.action, accountId: ctx.accountId, allowed: true, target: proposal.input.issueKey || "", source: `agent ${run.agent}` });
    } catch (error) {
      proposal.status = "failed";
      proposal.error = error.message;
    }
  } else {
    proposal.status = "rejected";
  }
  proposal.decidedBy = ctx.accountId;
  if (run.proposals.every((item) => item.status !== "proposed")) run.status = "completed";
  await putItem("agentrun", key, run, { ttl: { value: 180, unit: "DAYS" } });
  if (proposal.status === "failed") throw new Error(proposal.error);
  return run;
}

module.exports = {
  SPECIALISTS,
  listAgents,
  saveAgentDefinition,
  deleteAgentDefinition,
  runAgent,
  executeAgent,
  listAgentRuns,
  decideProposal,
};
