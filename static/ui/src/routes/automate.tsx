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
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {approvals.length === 0 ? <Empty>Steps that need a person appear here before Picolo runs them.</Empty> : null}
          {approvals.map((approval) => (
            <div key={approval.id} className="flex flex-col gap-2 border-t border-border pt-3 first:border-t-0 first:pt-0">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium">{approval.recipeName}</span>
                <IssueLink issueKey={approval.issueKey} />
                <span className="text-xs text-muted-foreground">{when(approval.at)}</span>
              </div>
              <p className="text-sm">
                Wants to run <span className="font-medium">{approval.action}</span>
                {approval.why ? ` because ${approval.why}` : ""}
              </p>
              <dl className="grid gap-1 rounded-md border border-border p-3 text-sm">
                {Object.entries(approval.input).map(([name, input]) => (
                  <div key={name} className="flex gap-2">
                    <dt className="w-28 shrink-0 text-muted-foreground">{name}</dt>
                    <dd className="whitespace-pre-wrap break-words">{value(input)}</dd>
                  </div>
                ))}
              </dl>
              <RequireCap cap="write">
                <div className="flex gap-2">
                  <Button
                    loading={pendingName === `approve:${approval.id}`}
                    onClick={() =>
                      void run("decideApproval", { projectKey, runId: approval.runId, approve: true }, { key: `approve:${approval.id}`, job: true, success: "Approved. Picolo continued the run." }).then(() => refresh())
                    }
                  >
                    Approve and continue
                  </Button>
                  <Button
                    variant="secondary"
                    loading={pendingName === `reject:${approval.id}`}
                    onClick={() => void run("decideApproval", { projectKey, runId: approval.runId, approve: false }, { key: `reject:${approval.id}`, success: "Rejected." }).then(() => refresh())}
                  >
                    Reject
                  </Button>
                </div>
              </RequireCap>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{`Recipes (${recipes.length})`}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {recipes.length === 0 ? <Empty>Record a capture, then learn a recipe from it.</Empty> : null}
          {recipes.map((recipe) => (
            <RecipeRow key={recipe.id} recipe={recipe} projectKey={projectKey} onEdit={() => setEditing(recipe)} onChanged={() => void refresh()} />
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Captures</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {captures.length === 0 ? <Empty>No captures yet.</Empty> : null}
          {captures.map((capture) => (
            <div key={capture.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2 first:border-t-0 first:pt-0">
              <div className="flex flex-col">
                <span className="text-sm">{capture.note || "Untitled capture"}</span>
                <span className="text-xs text-muted-foreground">
                  {when(capture.startedAt)} · {capture.steps} steps · {duration(capture.durationMs)} · {capture.status}
                </span>
              </div>
              {capture.status === "stopped" ? (
                <RequireCap cap="build">
                  <Button variant="secondary" disabled={!capture.steps} loading={pendingName === `learn:${capture.id}`} onClick={() => void learn(capture.id)}>
                    Learn recipe
                  </Button>
                </RequireCap>
              ) : null}
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Recent runs</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {runs.length === 0 ? <Empty>Runs from events, manual starts, and approvals appear here.</Empty> : null}
          {runs.slice(0, 40).map((item) => (
            <RunRow key={item.id} run={item} />
          ))}
        </CardContent>
      </Card>
    </Page>
  );
}

function CaptureCard({ projectKey, onStopped, onLearn, learning }: { projectKey: string; onStopped: () => void; onLearn: (id: string) => void; learning: boolean }) {
  const { pendingName, run } = useAction();
  const [note, setNote] = useState("");
  const [active, setActive] = useState<{ session: CaptureSession; steps: CaptureStep[] } | null>(null);
  const [stopped, setStopped] = useState<CaptureSession | null>(null);
  const timer = useRef<number>();

  async function poll() {
    const response = await run<{ session: CaptureSession; steps: CaptureStep[] } | null>("activeCapture", {}, { quiet: true, key: "activeCapture" });
    if (response.ok) setActive(response.result || null);
  }

  useEffect(() => {
    void poll();
  }, []);

  useEffect(() => {
    window.clearInterval(timer.current);
    if (active) timer.current = window.setInterval(() => void poll(), 4000);
    return () => window.clearInterval(timer.current);
  }, [Boolean(active)]);

  async function start() {
    const response = await run<CaptureSession>("startCapture", { projectKey, note }, { success: "Recording. Work the ticket in Jira now." });
    if (response.ok) {
      setStopped(null);
      setNote("");
      await poll();
    }
  }

  async function stop() {
    const response = await run<{ session: CaptureSession; steps: CaptureStep[] }>("stopCapture", {}, { success: "Capture saved." });
    if (response.ok && response.result) {
      setActive(null);
      setStopped(response.result.session);
      onStopped();
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{active ? "Recording" : "Record a process"}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {!active ? (
          <>
            <p className="max-w-prose text-sm text-muted-foreground">
              Start recording, then do the work in Jira in another tab. Picolo records what
              you change on work items in {projectKey || "this project"}.
            </p>
            <Field label="What are you about to do?" htmlFor="capture-note" hint="This helps Picolo generalize, for example: resolve password reset requests.">
              <Input id="capture-note" value={note} onChange={(event) => setNote(event.target.value)} />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button disabled={!projectKey} loading={pendingName === "startCapture"} onClick={() => void start()}>
                Start recording
              </Button>
              {stopped ? (
                <Button variant="secondary" disabled={!stopped.steps} loading={learning} onClick={() => onLearn(stopped.id)}>
                  {`Learn recipe from ${stopped.steps} steps`}
                </Button>
              ) : null}
            </div>
          </>
        ) : (
          <>
            <p className="text-sm">
              {active.session.note || "Recording"} · started {when(active.session.startedAt)} in {active.session.projectKey}
            </p>
            {active.steps.length === 0 ? <Empty>Waiting for your first change in Jira. Events usually arrive within seconds.</Empty> : null}
            <ol className="flex flex-col gap-2">
              {active.steps.map((step) => (
                <li key={step.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <Badge>{step.action}</Badge>
                  <IssueLink issueKey={step.issueKey} />
                  <span className="truncate text-muted-foreground">{summarizeInput(step.input)}</span>
                </li>
              ))}
            </ol>
            <Button variant="destructive" loading={pendingName === "stopCapture"} onClick={() => void stop()}>
              Stop recording
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function summarizeInput(input: Record<string, unknown>) {
  return Object.entries(input || {})
    .filter(([name]) => name !== "issueKey")
    .map(([name, input]) => `${name}: ${value(input).slice(0, 80)}`)
    .join(" · ");
}

function RecipeEditor({
  recipe,
  catalog,
  catalogLoading,
  projectKey,
  onCancel,
  onSaved,
}: {
  recipe: Recipe;
  catalog: CatalogAction[];
  catalogLoading: boolean;
  projectKey: string;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const { pendingName, run } = useAction();
  const [draft, setDraft] = useState<Recipe>(recipe);
  const [addAction, setAddAction] = useState("");
  const kinds = Object.fromEntries(catalog.map((action) => [action.name, action]));

  useEffect(() => setDraft(recipe), [recipe]);

  function patchStep(id: string, patch: Partial<RecipeStep>) {
    setDraft((current) => ({ ...current, steps: current.steps.map((step) => (step.id === id ? { ...step, ...patch } : step)) }));
  }

  function addStep() {
    const action = kinds[addAction];
    if (!action) return;
    const ids = new Set(draft.steps.map((step) => step.id));
    let index = draft.steps.length + 1;
    while (ids.has(`s${index}`)) index += 1;
    const input = Object.fromEntries(Object.keys(action.inputs).map((name) => [name, name === "issueKey" ? "{{issue.key}}" : ""]));
    setDraft((current) => ({
      ...current,
      steps: [...current.steps, { id: `s${index}`, action: action.name, input, why: "", approval: action.kind === "write", onlyIf: "" }],
    }));
    setAddAction("");
  }

  async function save() {
    const response = await run<Recipe>("saveRecipe", { projectKey, recipe: draft }, { success: "Recipe saved as a draft. Backtest it, then publish." });
    if (response.ok) onSaved();
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{recipe.stats ? "Edit recipe" : "Review learned recipe"}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {recipe.learnedWithAi === false ? (
          <Notice tone="warning">AI is off, so this recipe replays the exact values you recorded. Replace fixed values with variables before publishing.</Notice>
        ) : null}
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Name" htmlFor="recipe-name">
            <Input id="recipe-name" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
          </Field>
          <Dropdown
            label="Trigger"
            value={draft.trigger.event}
            onChange={(event) => setDraft({ ...draft, trigger: { ...draft.trigger, event } })}
            options={Object.entries(TRIGGER_LABELS).map(([event, label]) => ({ value: event, label }))}
          />
          <Field label="Work item types" htmlFor="recipe-types" hint="Comma separated. Empty matches every type.">
            <Input
              id="recipe-types"
              value={draft.trigger.issueTypes.join(", ")}
              onChange={(event) =>
                setDraft({ ...draft, trigger: { ...draft.trigger, issueTypes: event.target.value.split(",").map((type) => type.trim()).filter(Boolean) } })
              }
            />
          </Field>
          {draft.trigger.event === "status_changed" ? (
            <Field label="New status" htmlFor="recipe-status" hint="Empty matches any status change.">
              <Input id="recipe-status" value={draft.trigger.toStatus} onChange={(event) => setDraft({ ...draft, trigger: { ...draft.trigger, toStatus: event.target.value } })} />
            </Field>
          ) : null}
          {draft.trigger.event === "issue_commented" ? (
            <Dropdown
              label="Comment by"
              value={draft.trigger.commentBy}
              onChange={(commentBy) => setDraft({ ...draft, trigger: { ...draft.trigger, commentBy } })}
              options={[
                { value: "anyone", label: "Anyone" },
                { value: "reporter", label: "The reporter" },
              ]}
            />
          ) : null}
        </div>
        <Field label="Only run when (optional)" htmlFor="recipe-condition" hint="Picolo answers this yes or no from the work item before any step runs.">
          <Input
            id="recipe-condition"
            value={draft.condition?.question || ""}
            placeholder="Is this a password reset request?"
            onChange={(event) => setDraft({ ...draft, condition: event.target.value ? { question: event.target.value } : null })}
          />
        </Field>
        <Field label="Description" htmlFor="recipe-description">
          <Textarea id="recipe-description" value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} />
        </Field>

        <div className="flex flex-col gap-3">
          <p className="text-sm font-medium">Steps</p>
          {draft.steps.map((step, index) => (
            <div key={step.id} className="flex flex-col gap-2 rounded-md border border-border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-sm text-muted-foreground">{`${index + 1}. ${step.id}`}</span>
                  <span className="text-sm font-medium">{step.action}</span>
                  <Badge tone={kinds[step.action]?.kind === "write" ? "warning" : "neutral"}>{kinds[step.action]?.kind || "action"}</Badge>
                </div>
                <Button variant="ghost" onClick={() => setDraft({ ...draft, steps: draft.steps.filter((item) => item.id !== step.id) })}>
                  Remove
                </Button>
              </div>
              {step.why ? <p className="text-xs text-muted-foreground">{step.why}</p> : null}
              {Object.entries(step.input).map(([name, input]) => (
                <Field key={name} label={name} htmlFor={`${step.id}-${name}`} hint={kinds[step.action]?.inputs[name]}>
                  <Input id={`${step.id}-${name}`} value={input} onChange={(event) => patchStep(step.id, { input: { ...step.input, [name]: event.target.value } })} />
                </Field>
              ))}
              <div className="grid gap-3 md:grid-cols-2">
                <Field label="Only if (optional)" htmlFor={`${step.id}-onlyIf`} hint="An earlier output, for example steps.s2.answer">
                  <Input id={`${step.id}-onlyIf`} value={step.onlyIf} onChange={(event) => patchStep(step.id, { onlyIf: event.target.value })} />
                </Field>
                {kinds[step.action]?.kind === "write" ? (
                  <label className="flex items-center gap-2 self-end pb-3 text-sm">
                    <input type="checkbox" className="h-5 w-5" checked={step.approval} onChange={(event) => patchStep(step.id, { approval: event.target.checked })} />
                    Ask a person before this step, even when published
                  </label>
                ) : null}
              </div>
            </div>
          ))}
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-72">
              <Dropdown
                label="Add a step"
                placeholder="Choose an action"
                value={addAction}
                loading={catalogLoading}
                onChange={setAddAction}
                options={catalog.map((action) => ({ value: action.name, label: `${action.name} (${action.kind})` }))}
              />
            </div>
            <Button variant="secondary" disabled={!addAction} onClick={addStep}>
              Add
            </Button>
          </div>
        </div>

        {draft.assumptions.length ? (
          <div className="rounded-md border border-warning p-3 text-sm">
            <p className="font-medium">Check these assumptions</p>
            <ul className="mt-1 list-disc pl-5">
              {draft.assumptions.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        ) : null}
        <p className="text-xs text-muted-foreground">
          {"Variables: {{issue.key}}, {{issue.summary}}, {{issue.type}}, {{issue.reporterId}}, {{trigger.actor}}, {{steps.<id>.<field>}}."}
        </p>
        <div className="flex gap-2">
          <Button disabled={!draft.steps.length} loading={pendingName === "saveRecipe"} onClick={() => void save()}>
            Save draft
          </Button>
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function RecipeRow({ recipe, projectKey, onEdit, onChanged }: { recipe: Recipe; projectKey: string; onEdit: () => void; onChanged: () => void }) {
  const { pendingName, run } = useAction();
  const [issue, setIssue] = useState("");
  const [previews, setPreviews] = useState<Preview[] | null>(null);
  const [lastRun, setLastRun] = useState<Run | null>(null);
  const stats = recipe.stats;

  async function setStatus(status: string) {
    const response = await run("setRecipeStatus", { projectKey, recipeId: recipe.id, status }, {
      key: `status:${recipe.id}`,
      success: status === "published" ? "Published. Picolo now acts on matching tickets as you." : "Recipe paused.",
    });
    if (response.ok) onChanged();
  }

  async function backtest() {
    const response = await run<{ previews: Preview[] }>("backtestRecipe", { projectKey, recipeId: recipe.id, sample: 3 }, { job: true, key: `backtest:${recipe.id}` });
    if (response.ok && response.result) setPreviews(response.result.previews);
  }

  async function runNow() {
    const response = await run<Run>("runRecipe", { projectKey, recipeId: recipe.id, issueKey: issue }, { job: true, key: `run:${recipe.id}` });
    if (response.ok && response.result) setLastRun(response.result);
    onChanged();
  }

  return (
    <div className="flex flex-col gap-3 border-t border-border pt-4 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex max-w-prose flex-col gap-1">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium">{recipe.name}</span>
            <Badge tone={STATUS_TONE[recipe.status]}>{recipe.status}</Badge>
          </div>
          <span className="text-xs text-muted-foreground">
            {triggerText(recipe)} · {recipe.steps.length} steps
            {recipe.condition ? ` · only if: ${recipe.condition.question}` : ""}
          </span>
        </div>
        <RequireCap cap="build">
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" onClick={onEdit}>
              Edit
            </Button>
            <Button variant="secondary" loading={pendingName === `backtest:${recipe.id}`} onClick={() => void backtest()}>
              Backtest
            </Button>
            {recipe.status === "published" ? (
              <Button variant="secondary" loading={pendingName === `status:${recipe.id}`} onClick={() => void setStatus("paused")}>
                Pause
              </Button>
            ) : (
              <Button loading={pendingName === `status:${recipe.id}`} onClick={() => void setStatus("published")}>
                Publish
              </Button>
            )}
            <Button
              variant="ghost"
              loading={pendingName === `delete:${recipe.id}`}
              onClick={() => void run("deleteRecipe", { projectKey, recipeId: recipe.id }, { key: `delete:${recipe.id}`, success: "Recipe deleted." }).then((response) => response.ok && onChanged())}
            >
              Delete
            </Button>
          </div>
        </RequireCap>
      </div>
      {stats ? (
        <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
          <Stat label="Runs" value={stats.runs} />
          <Stat label="Completed" value={stats.completed} />
          <Stat label="Failed" value={stats.failed} />
          <Stat label="Changes made" value={stats.writes} />
          <Stat label="Time saved" value={duration(stats.timeSavedMs)} hint={recipe.baselineMs ? `vs ${duration(recipe.baselineMs)} by hand` : undefined} />
        </div>
      ) : null}
      <RequireCap cap="write">
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-40">
            <Input value={issue} placeholder="PROJ-12" aria-label="Work item to run on" onChange={(event) => setIssue(event.target.value.toUpperCase())} />
          </div>
          <Button variant="secondary" loading={pendingName === `run:${recipe.id}`} onClick={() => void runNow()}>
            Run now
          </Button>
          {recipe.status !== "published" ? <span className="text-xs text-muted-foreground">Drafts ask before every change.</span> : null}
        </div>
      </RequireCap>
      {lastRun ? <RunRow run={lastRun} open /> : null}
      {previews ? (
        <div className="flex flex-col gap-2 rounded-md border border-border p-3">
          <p className="text-sm font-medium">Backtest on recent work items, no changes made</p>
          {previews.length === 0 ? <Empty>No work items match this recipe yet.</Empty> : null}
          {previews.map((preview) => (
            <div key={preview.issueKey} className="flex flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <IssueLink issueKey={preview.issueKey} summary={preview.summary} />
                <Badge tone={STATUS_TONE[preview.status]}>{preview.status}</Badge>
              </div>
              {preview.reason ? <p className="text-xs text-muted-foreground">{preview.reason}</p> : null}
              <StepList steps={preview.steps} />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function StepList({ steps }: { steps: RunStep[] }) {
  return (
    <ol className="flex flex-col gap-1 text-sm">
      {steps.map((step) => (
        <li key={step.id} className="flex flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={STATUS_TONE[step.status]}>{step.status}</Badge>
            <span>{step.action}</span>
            {step.input ? <span className="truncate text-xs text-muted-foreground">{summarizeInput(step.input)}</span> : null}
          </div>
          {step.error ? <p className="text-xs text-destructive">{step.error}</p> : null}
          {step.reason ? <p className="text-xs text-muted-foreground">{step.reason}</p> : null}
          {step.output && typeof step.output === "object" && "body" in (step.output as Record<string, unknown>) ? (
            <p className="whitespace-pre-wrap text-xs text-muted-foreground">{String((step.output as Record<string, unknown>).body).slice(0, 600)}</p>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

function RunRow({ run, open: initiallyOpen = false }: { run: Run; open?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <div className="flex flex-col gap-2 border-t border-border pt-2 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge tone={STATUS_TONE[run.status]}>{run.status}</Badge>
        <button type="button" className="font-medium" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
          {run.recipeName}
        </button>
        <IssueLink issueKey={run.issueKey} />
        <span className="text-xs text-muted-foreground">
          {run.eventType} · {when(run.startedAt)} · {duration(run.activeMs)}
        </span>
      </div>
      {open ? (
        <div className="flex flex-col gap-1 pl-2">
          {run.condition ? <p className="text-xs text-muted-foreground">{`Condition: ${run.condition.answer ? "yes" : "no"}. ${run.condition.reason}`}</p> : null}
          {run.reason ? <p className="text-xs text-muted-foreground">{run.reason}</p> : null}
          {run.error ? <p className="text-xs text-destructive">{run.error}</p> : null}
          <StepList steps={run.steps} />
        </div>
      ) : null}
    </div>
  );
}
