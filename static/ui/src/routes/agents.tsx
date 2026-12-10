import { useEffect, useState } from "react";
import { usePicolo } from "../context";
import { AiNotice, Empty, IssueLink, Loading, Page, RequireCap, useAction, when } from "../components/page";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";
import { Field, Input, Textarea } from "../components/ui/field";
import { Dropdown } from "../components/ui/dropdown";
import { Badge, type Tone } from "../components/ui/badge";

type Agent = { id: string; name: string; instructions: string; tools: string[]; writePolicy: "approve" | "auto"; kind: "Specialist" | "Custom" };
type Turn = { thought: string; action: string; input: Record<string, unknown>; result?: string; error?: string };
type Proposal = { id: string; action: string; input: Record<string, unknown>; reason: string; status: string; error?: string };
type AgentRun = {
  id: string;
  agent: string;
  goal: string;
  issueKey: string;
  status: string;
  answer: string;
  turns: Turn[];
  proposals: Proposal[];
  startedAt: string;
};
type CatalogAction = { name: string; kind: string; description: string };

const STATUS_TONE: Record<string, Tone> = { completed: "success", done: "success", "needs approval": "warning", proposed: "warning", failed: "danger", rejected: "neutral" };

const EXAMPLES: Record<string, string> = {
  "project-agent": "What is at risk in this sprint, and who should unblock it?",
  "qa-agent": "Which open stories have no tests? Draft tests for the most important one.",
  "service-agent": "Work the five newest open requests: classify, find duplicates, and draft replies.",
  "devops-agent": "Which work items in the release have open pull requests or failing tests?",
  "bug-audit-agent": "Audit the ten newest open bugs for missing information, wrong priority, and duplicates.",
};

function show(value: unknown) {
  return typeof value === "string" ? value : JSON.stringify(value);
}

export function AgentsPage() {
  const { projectKey, issueKey } = usePicolo();
  const { pendingName, run } = useAction();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [agentsLoading, setAgentsLoading] = useState(true);
  const [agentId, setAgentId] = useState("project-agent");
  const [goal, setGoal] = useState("");
  const [current, setCurrent] = useState<AgentRun | null>(null);
  const [history, setHistory] = useState<AgentRun[]>([]);
  const [editing, setEditing] = useState<Partial<Agent> | null>(null);

  async function loadAgents() {
    const response = await run<Agent[]>("listAgents", {}, { quiet: true, key: "listAgents" });
    if (response.ok && response.result) setAgents(response.result);
    setAgentsLoading(false);
  }

  async function loadHistory() {
    if (!projectKey) return;
    const response = await run<AgentRun[]>("listAgentRuns", { projectKey }, { quiet: true, key: "listAgentRuns" });
    if (response.ok) setHistory(response.result || []);
  }

  useEffect(() => {
    void loadAgents();
  }, []);

  useEffect(() => {
    setCurrent(null);
    void loadHistory();
  }, [projectKey]);

  const agent = agents.find((item) => item.id === agentId);

  async function start() {
    const response = await run<AgentRun>("runAgent", { agentId, goal: goal || EXAMPLES[agentId] || "", projectKey, issueKey }, { job: true, key: "runAgent" });
    if (response.ok && response.result) {
      setCurrent(response.result);
      void loadHistory();
    }
  }

  return (
    <Page title="Agents" description="Give an agent a goal. It reads Jira with your access, works step by step, and proposes changes for you to approve.">
      <AiNotice />
      <Card>
        <CardHeader>
          <CardTitle>Run an agent</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="grid gap-3 md:grid-cols-3">
            <Dropdown
              label="Agent"
              value={agentId}
              loading={agentsLoading}
              onChange={setAgentId}
              options={agents.map((item) => ({ value: item.id, label: `${item.name}${item.kind === "Custom" ? " (custom)" : ""}` }))}
            />
            <div className="md:col-span-2">
              <Field label="Goal" htmlFor="goal" hint={agent ? agent.instructions : undefined}>
                <Input id="goal" value={goal} placeholder={EXAMPLES[agentId] || "What should the agent do?"} onChange={(event) => setGoal(event.target.value)} />
              </Field>
            </div>
          </div>
          {agent ? (
            <p className="text-xs text-muted-foreground">
              {`Tools: ${agent.tools.join(", ")}. Changes: ${agent.writePolicy === "auto" ? "run immediately" : "proposed for approval"}.`}
            </p>
          ) : null}
          <RequireCap cap="write" fallback={<Empty>Your role can read agent runs but not start them.</Empty>}>
            <div>
              <Button disabled={!projectKey} loading={pendingName === "runAgent"} onClick={() => void start()}>
                Run agent
              </Button>
            </div>
          </RequireCap>
          {pendingName === "runAgent" ? <Loading>The agent is working. Each step reads Jira or calls Gemini, so this can take a few minutes.</Loading> : null}
        </CardContent>
      </Card>

      {current ? <RunView run={current} projectKey={projectKey} onChange={setCurrent} /> : null}

      <Card>
        <CardHeader>
          <CardTitle>Past runs</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {history.length === 0 ? <Empty>No agent runs in this project yet.</Empty> : null}
          {history.map((item) => (
            <button
              key={item.id}
              type="button"
              className="flex flex-wrap items-center gap-2 border-t border-border pt-2 text-left text-sm first:border-t-0 first:pt-0"
              onClick={() => setCurrent(item)}
            >
              <Badge tone={STATUS_TONE[item.status]}>{item.status}</Badge>
              <span className="font-medium">{item.agent}</span>
              <span className="truncate text-muted-foreground">{item.goal}</span>
              <span className="text-xs text-muted-foreground">{when(item.startedAt)}</span>
            </button>
          ))}
        </CardContent>
      </Card>

      <RequireCap cap="build">
        <Card>
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-3">
            <CardTitle>Custom agents</CardTitle>
            <Button variant="secondary" onClick={() => setEditing({ name: "", instructions: "", tools: [], writePolicy: "approve" })}>
              New agent
            </Button>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {agents.filter((item) => item.kind === "Custom").length === 0 && !editing ? <Empty>Build an agent for your own process from Picolo's tools.</Empty> : null}
            {agents
              .filter((item) => item.kind === "Custom")
              .map((item) => (
                <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2 first:border-t-0 first:pt-0">
                  <span className="text-sm">{item.name}</span>
                  <div className="flex gap-2">
                    <Button variant="ghost" onClick={() => setEditing(item)}>
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      loading={pendingName === `delete:${item.id}`}
                      onClick={() => void run("deleteAgentDefinition", { agentId: item.id }, { key: `delete:${item.id}`, success: "Agent deleted." }).then(() => loadAgents())}
                    >
                      Delete
                    </Button>
                  </div>
                </div>
              ))}
            {editing ? (
              <AgentEditor
                agent={editing}
                onCancel={() => setEditing(null)}
                onSaved={(saved) => {
                  setEditing(null);
                  setAgentId(saved.id);
                  void loadAgents();
                }}
              />
            ) : null}
          </CardContent>
        </Card>
      </RequireCap>
    </Page>
  );
}

function RunView({ run: agentRun, projectKey, onChange }: { run: AgentRun; projectKey: string; onChange: (run: AgentRun) => void }) {
  const { pendingName, run } = useAction();

  async function decide(proposal: Proposal, approve: boolean) {
    const response = await run<AgentRun>(
      "decideProposal",
      { projectKey, runId: agentRun.id, proposalId: proposal.id, approve },
      { key: `${approve ? "approve" : "reject"}:${proposal.id}`, success: approve ? "Done in Jira." : "Rejected." },
    );
    if (response.ok && response.result) onChange(response.result);
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>{agentRun.agent}</CardTitle>
          <Badge tone={STATUS_TONE[agentRun.status]}>{agentRun.status}</Badge>
          {agentRun.issueKey ? <IssueLink issueKey={agentRun.issueKey} /> : null}
        </div>
        <p className="text-xs text-muted-foreground">{agentRun.goal}</p>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="max-w-prose whitespace-pre-wrap text-sm">{agentRun.answer}</p>
        {agentRun.proposals.length ? (
          <div className="flex flex-col gap-3">
            <p className="text-sm font-medium">Proposed changes</p>
            {agentRun.proposals.map((proposal) => (
              <div key={proposal.id} className="flex flex-col gap-2 rounded-md border border-border p-3">
                <div className="flex items-center gap-2">
                  <Badge tone={STATUS_TONE[proposal.status]}>{proposal.status}</Badge>
                  <span className="text-sm font-medium">{proposal.action}</span>
                  {typeof proposal.input.issueKey === "string" ? <IssueLink issueKey={proposal.input.issueKey} /> : null}
                </div>
                <p className="text-xs text-muted-foreground">{proposal.reason}</p>
                <dl className="grid gap-1 text-sm">
                  {Object.entries(proposal.input)
                    .filter(([name]) => name !== "issueKey")
                    .map(([name, value]) => (
                      <div key={name} className="flex gap-2">
                        <dt className="w-24 shrink-0 text-muted-foreground">{name}</dt>
                        <dd className="whitespace-pre-wrap break-words">{show(value)}</dd>
                      </div>
                    ))}
                </dl>
                {proposal.error ? <p className="text-xs text-destructive">{proposal.error}</p> : null}
                {proposal.status === "proposed" ? (
                  <RequireCap cap="write">
                    <div className="flex gap-2">
                      <Button loading={pendingName === `approve:${proposal.id}`} onClick={() => void decide(proposal, true)}>
                        Approve
                      </Button>
                      <Button variant="secondary" loading={pendingName === `reject:${proposal.id}`} onClick={() => void decide(proposal, false)}>
                        Reject
                      </Button>
                    </div>
                  </RequireCap>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">{`${agentRun.turns.length} steps`}</summary>
          <ol className="mt-2 flex flex-col gap-2">
            {agentRun.turns.map((turn, index) => (
              <li key={index} className="flex flex-col gap-0.5 border-t border-border pt-2">
                <span>{`${index + 1}. ${turn.thought}`}</span>
                <span className="text-xs text-muted-foreground">{`${turn.action} ${show(turn.input).slice(0, 200)}`}</span>
                {turn.error ? <span className="text-xs text-destructive">{turn.error}</span> : null}
                {turn.result ? <span className="text-xs text-muted-foreground">{turn.result.slice(0, 300)}</span> : null}
              </li>
            ))}
          </ol>
        </details>
      </CardContent>
    </Card>
  );
}

function AgentEditor({ agent, onCancel, onSaved }: { agent: Partial<Agent>; onCancel: () => void; onSaved: (agent: Agent) => void }) {
  const { pendingName, run } = useAction();
  const [draft, setDraft] = useState<Partial<Agent>>(agent);
  const [catalog, setCatalog] = useState<CatalogAction[]>([]);

  useEffect(() => {
    void run<CatalogAction[]>("listActions", {}, { quiet: true }).then((response) => response.ok && setCatalog(response.result || []));
  }, []);

  function toggle(name: string) {
    const tools = new Set(draft.tools || []);
    if (tools.has(name)) tools.delete(name);
    else tools.add(name);
    setDraft({ ...draft, tools: [...tools] });
  }

  async function save() {
    const response = await run<Agent>("saveAgentDefinition", draft, { success: "Agent saved." });
    if (response.ok && response.result) onSaved(response.result);
  }

  return (
    <div className="flex flex-col gap-3 rounded-md border border-border p-3">
      <Field label="Name" htmlFor="agent-name">
        <Input id="agent-name" value={draft.name || ""} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
      </Field>
      <Field label="Instructions" htmlFor="agent-instructions" hint="Describe the process the way you would brief a new teammate.">
        <Textarea id="agent-instructions" value={draft.instructions || ""} onChange={(event) => setDraft({ ...draft, instructions: event.target.value })} />
      </Field>
      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium">Tools</legend>
        <div className="grid gap-2 md:grid-cols-2">
          {catalog.map((action) => (
            <label key={action.name} className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1 h-5 w-5" checked={(draft.tools || []).includes(action.name)} onChange={() => toggle(action.name)} />
              <span>
                {`${action.name} `}
                <span className="text-xs text-muted-foreground">{`(${action.kind}) ${action.description}`}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <Dropdown
        label="Changes"
        value={draft.writePolicy || "approve"}
        onChange={(writePolicy) => setDraft({ ...draft, writePolicy: writePolicy as Agent["writePolicy"] })}
        options={[
          { value: "approve", label: "Propose changes for approval" },
          { value: "auto", label: "Make changes immediately" },
        ]}
      />
      <div className="flex gap-2">
        <Button loading={pendingName === "saveAgentDefinition"} onClick={() => void save()}>
          Save agent
        </Button>
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
