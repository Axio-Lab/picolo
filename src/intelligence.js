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
