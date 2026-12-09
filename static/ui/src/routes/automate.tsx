import { useEffect, useRef, useState } from "react";
import { usePicolo } from "../context";
import { Empty, IssueLink, Notice, Page, RequireCap, Stat, duration, useAction, when } from "../components/page";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";
import { Field, Input, Textarea } from "../components/ui/field";
import { Dropdown } from "../components/ui/dropdown";
import { Badge, type Tone } from "../components/ui/badge";
import type { CaptureSession, CaptureStep, Recipe, RecipeStep, Run, RunStep } from "../types";

type CatalogAction = { name: string; kind: "read" | "ai" | "write"; description: string; inputs: Record<string, string> };
type Approval = { id: string; runId: string; recipeName: string; issueKey: string; stepId: string; action: string; input: Record<string, unknown>; why: string; at: string };
type Preview = { issueKey: string; summary: string; status: string; reason: string; steps: RunStep[] };

const TRIGGER_LABELS: Record<string, string> = {
  manual: "Only when someone runs it",
  issue_created: "When a work item is created",
  status_changed: "When a work item changes status",
  issue_commented: "When someone comments",
  issue_assigned: "When a work item is assigned",
};

const STATUS_TONE: Record<string, Tone> = {
  published: "success",
  completed: "success",
  done: "success",
  previewed: "success",
  draft: "neutral",
  paused: "warning",
  "waiting for approval": "warning",
  "would run": "neutral",
  skipped: "neutral",
  failed: "danger",
  rejected: "danger",
};

function triggerText(recipe: Recipe) {
  const parts = [TRIGGER_LABELS[recipe.trigger.event] || recipe.trigger.event];
  if (recipe.trigger.issueTypes.length) parts.push(`for ${recipe.trigger.issueTypes.join(", ")}`);
  if (recipe.trigger.toStatus) parts.push(`to ${recipe.trigger.toStatus}`);
  if (recipe.trigger.event === "issue_commented" && recipe.trigger.commentBy === "reporter") parts.push("by the reporter");
  return parts.join(" ");
}

function value(input: unknown) {
  if (input === null || input === undefined || input === "") return "–";
  return typeof input === "string" ? input : JSON.stringify(input);
}

export function AutomatePage() {
  const { projectKey } = usePicolo();
  const { pendingName, run } = useAction();
  const [catalog, setCatalog] = useState<CatalogAction[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [captures, setCaptures] = useState<CaptureSession[]>([]);
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [editing, setEditing] = useState<Recipe | null>(null);

  async function refresh() {
    if (!projectKey) return;
    const [captureResponse, recipeResponse, approvalResponse, runResponse] = await Promise.all([
      run<CaptureSession[]>("listCaptures", { projectKey }, { quiet: true, key: "listCaptures" }),
      run<Recipe[]>("listRecipes", { projectKey }, { quiet: true, key: "listRecipes" }),
      run<Approval[]>("listApprovals", { projectKey }, { quiet: true, key: "listApprovals" }),
      run<Run[]>("listRuns", { projectKey }, { quiet: true, key: "listRuns" }),
    ]);
    if (captureResponse.ok) setCaptures(captureResponse.result || []);
    if (recipeResponse.ok) setRecipes(recipeResponse.result || []);
    if (approvalResponse.ok) setApprovals(approvalResponse.result || []);
    if (runResponse.ok) setRuns(runResponse.result || []);
  }

  useEffect(() => {
    void run<CatalogAction[]>("listActions", {}, { quiet: true }).then((response) => {
      if (response.ok) setCatalog(response.result || []);
      setCatalogLoading(false);
    });
  }, []);

  useEffect(() => {
    setEditing(null);
    void refresh();
  }, [projectKey]);

  async function learn(sessionId: string) {
    const response = await run<Recipe>("learnRecipe", { projectKey, sessionId }, { job: true, key: `learn:${sessionId}`, success: "Recipe drafted. Review it before saving." });
    if (response.ok && response.result) setEditing(response.result);
  }

  return (
    <Page
      title="Automate"
      description="Record how you handle a ticket in Jira. Picolo learns the steps, you review them, and once published Picolo does the work on every matching ticket."
    >
      <RequireCap cap="build" fallback={<Notice>Your role can run published recipes and approve steps. Recording and publishing need the automation builder role.</Notice>}>
        <CaptureCard projectKey={projectKey} onStopped={() => void refresh()} onLearn={(id) => void learn(id)} learning={pendingName.startsWith("learn:")} />
      </RequireCap>

      {editing ? (
        <RecipeEditor
          recipe={editing}
          catalog={catalog}
          catalogLoading={catalogLoading}
          projectKey={projectKey}
          onCancel={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void refresh();
          }}
        />
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{`Waiting for approval (${approvals.length})`}</CardTitle>
