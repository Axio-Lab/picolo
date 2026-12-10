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

