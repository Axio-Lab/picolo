import { useEffect, useState } from "react";
import { usePicolo } from "../context";
import { AiNotice, Empty, IssueLink, Loading, Page, RequireCap, useAction, when } from "../components/page";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";
import { Field, Input, Textarea } from "../components/ui/field";
import { Badge, type Tone } from "../components/ui/badge";
import type { TestCase, TraceRow } from "../types";

type Draft = TestCase & { selected: boolean };
type DraftResult = { issueKey: string; summary: string; drafts: TestCase[]; gaps: string[] };
type CiSetup = { url: string; token: string };

const STATUS_TONE: Record<string, Tone> = { passed: "success", failed: "danger", blocked: "warning", skipped: "neutral", "not run": "neutral" };

export function QualityPage() {
  const { projectKey, issueKey } = usePicolo();
  const { pendingName, run } = useAction();
  const [target, setTarget] = useState(issueKey);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [gaps, setGaps] = useState<string[]>([]);
  const [tests, setTests] = useState<TestCase[]>([]);
  const [trace, setTrace] = useState<TraceRow[]>([]);
  const [filter, setFilter] = useState("");

  useEffect(() => setTarget(issueKey), [issueKey]);

  async function refresh() {
    if (!projectKey) return;
    const [testResponse, traceResponse] = await Promise.all([
      run<TestCase[]>("listTests", { projectKey }, { quiet: true, key: "listTests" }),
      run<{ rows: TraceRow[] }>("getTraceability", { projectKey }, { quiet: true, key: "getTraceability" }),
    ]);
    if (testResponse.ok && testResponse.result) setTests(testResponse.result);
    if (traceResponse.ok && traceResponse.result) setTrace(traceResponse.result.rows);
  }

  useEffect(() => {
    setDrafts([]);
    setGaps([]);
    void refresh();
  }, [projectKey]);

  async function generate() {
    const response = await run<DraftResult>("generateTestCases", { projectKey, issueKey: target }, { job: true, success: "Test drafts are ready." });
    if (response.ok && response.result) {
      setDrafts(response.result.drafts.map((draft) => ({ ...draft, selected: true })));
      setGaps(response.result.gaps);
    }
  }

  function updateDraft(id: string, patch: Partial<Draft>) {
    setDrafts((current) => current.map((draft) => (draft.id === id ? { ...draft, ...patch } : draft)));
  }

  async function saveSelected() {
    const chosen = drafts.filter((draft) => draft.selected);
    const response = await run<{ saved: number }>(
      "saveTestCases",
      {
        projectKey,
        issueKey: chosen[0]?.issueKey || target,
        tests: chosen.map(({ selected: _selected, id: _id, ...test }) => test),
      },
      { success: `${chosen.length} tests saved.` },
    );
    if (response.ok) {
      setDrafts((current) => current.filter((draft) => !draft.selected));
      void refresh();
    }
  }

  const visible = tests.filter((test) => !filter || test.issueKey === filter.toUpperCase() || test.title.toLowerCase().includes(filter.toLowerCase()));

  return (
    <Page title="Quality" description="Design tests from the work item, record manual and CI results, raise defects, and trace coverage.">
      <AiNotice />
      <Card>
        <CardHeader>
          <CardTitle>Design tests</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-48">
              <Field label="Work item" htmlFor="test-target">
                <Input id="test-target" value={target} placeholder="PROJ-12" onChange={(event) => setTarget(event.target.value.toUpperCase())} />
              </Field>
            </div>
            <Button disabled={!projectKey || !target} loading={pendingName === "generateTestCases"} onClick={() => void generate()}>
              Draft tests with AI
            </Button>
          </div>
          {pendingName === "generateTestCases" ? (
            <Loading>Reading the work item, its comments, and linked walkthroughs. This takes up to a minute.</Loading>
          ) : null}
          {gaps.length ? (
            <div className="rounded-md border border-warning p-3 text-sm">
              <p className="font-medium">Questions for the product owner</p>
              <ul className="mt-1 list-disc pl-5">
                {gaps.map((gap) => (
                  <li key={gap}>{gap}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {drafts.map((draft) => (
            <div key={draft.id} className="flex flex-col gap-2 rounded-md border border-border p-3">
              <div className="flex flex-wrap items-center gap-3">
                <input
                  id={`pick-${draft.id}`}
                  type="checkbox"
                  className="h-5 w-5"
                  checked={draft.selected}
                  onChange={(event) => updateDraft(draft.id, { selected: event.target.checked })}
                  aria-label={`Save ${draft.title}`}
                />
                <Badge>{draft.kind}</Badge>
                <Badge>{draft.priority}</Badge>
                {draft.covers ? <span className="text-xs text-muted-foreground">Covers: {draft.covers}</span> : null}
              </div>
              <Input value={draft.title} aria-label="Title" onChange={(event) => updateDraft(draft.id, { title: event.target.value })} />
              <Textarea
                value={draft.steps.join("\n")}
                aria-label="Steps, one per line"
                onChange={(event) => updateDraft(draft.id, { steps: event.target.value.split("\n") })}
              />
              <Input value={draft.expected} aria-label="Expected result" onChange={(event) => updateDraft(draft.id, { expected: event.target.value })} />
            </div>
          ))}
          {drafts.length ? (
            <RequireCap cap="write" fallback={<Empty>Your role can draft tests but not save them.</Empty>}>
              <Button loading={pendingName === "saveTestCases"} disabled={!drafts.some((draft) => draft.selected)} onClick={() => void saveSelected()}>
                {`Save ${drafts.filter((draft) => draft.selected).length} selected tests`}
              </Button>
            </RequireCap>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-row flex-wrap items-end justify-between gap-3">
          <CardTitle>{`Tests (${tests.length})`}</CardTitle>
          <div className="w-64">
            <Input value={filter} placeholder="Filter by key or title" aria-label="Filter tests" onChange={(event) => setFilter(event.target.value)} />
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {visible.length === 0 ? <Empty>No saved tests yet. Draft tests above, or save your own.</Empty> : null}
          {visible.slice(0, 100).map((test) => (
            <TestRow key={test.id} test={test} projectKey={projectKey} onChanged={() => void refresh()} />
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Traceability</CardTitle>
        </CardHeader>
        <CardContent>
          {trace.length === 0 ? (
            <Empty>Open work items that are not bugs or epics appear here with their tests and defects.</Empty>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-sm">
                <thead className="text-xs text-muted-foreground">
                  <tr>
                    <th className="py-2 font-normal">Work item</th>
                    <th className="py-2 font-normal">Tests</th>
                    <th className="py-2 font-normal">Passed</th>
                    <th className="py-2 font-normal">Failed</th>
                    <th className="py-2 font-normal">Not run</th>
                    <th className="py-2 font-normal">Open defects</th>
                  </tr>
                </thead>
                <tbody>
                  {trace.map((row) => (
                    <tr key={row.key} className="border-t border-border align-top">
                      <td className="max-w-xs py-2 pr-3">
                        <IssueLink issueKey={row.key} summary={row.summary} />
                      </td>
                      <td className="py-2">{row.tests === 0 ? <Badge tone="warning">none</Badge> : row.tests}</td>
                      <td className="py-2">{row.passed}</td>
                      <td className="py-2">{row.failed ? <Badge tone="danger">{String(row.failed)}</Badge> : 0}</td>
                      <td className="py-2">{row.notRun}</td>
                      <td className="py-2">
                        <div className="flex flex-col gap-1">
                          {row.openDefects.map((defect) => (
                            <IssueLink key={defect.key} issueKey={defect.key} />
                          ))}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <RequireCap cap="build">
        <CiCard projectKey={projectKey} />
      </RequireCap>
    </Page>
  );
}

function TestRow({ test, projectKey, onChanged }: { test: TestCase; projectKey: string; onChanged: () => void }) {
  const { pendingName, run } = useAction();
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState("");
  const [defect, setDefect] = useState(true);

  async function record(status: string) {
    const response = await run(
      "recordTestResult",
      { projectKey, testId: test.id, status, notes, createDefect: status === "failed" && defect },
      { key: `${status}:${test.id}`, success: status === "failed" && defect ? "Failure recorded and a Bug was opened." : "Result recorded." },
    );
    if (response.ok) {
      setNotes("");
      onChanged();
    }
  }

  return (
    <div className="flex flex-col gap-2 border-t border-border pt-3 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" className="text-left text-sm font-medium" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
          {test.title}
        </button>
        <div className="flex items-center gap-2">
          {test.issueKey ? <IssueLink issueKey={test.issueKey} /> : null}
          <Badge tone={STATUS_TONE[test.lastStatus || "not run"]}>{test.lastStatus || "not run"}</Badge>
          {test.lastDefectKey ? <IssueLink issueKey={test.lastDefectKey} /> : null}
        </div>
      </div>
      {open ? (
        <div className="flex flex-col gap-3 text-sm">
          {test.preconditions ? <p className="text-muted-foreground">Preconditions: {test.preconditions}</p> : null}
          <ol className="list-decimal pl-5">
            {test.steps.map((step, index) => (
              <li key={index}>{step}</li>
            ))}
          </ol>
          <p>Expected: {test.expected}</p>
          {test.lastRunAt ? <p className="text-xs text-muted-foreground">Last run {when(test.lastRunAt)}</p> : null}
          <RequireCap cap="write">
            <Textarea value={notes} placeholder="What happened (used as the actual result on a defect)" aria-label="Run notes" onChange={(event) => setNotes(event.target.value)} />
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="h-5 w-5" checked={defect} onChange={(event) => setDefect(event.target.checked)} />
              Open a Bug linked to the work item when this fails
            </label>
            <div className="flex flex-wrap gap-2">
              {["passed", "failed", "blocked", "skipped"].map((status) => (
                <Button
                  key={status}
                  variant={status === "failed" ? "destructive" : "secondary"}
                  loading={pendingName === `${status}:${test.id}`}
                  onClick={() => void record(status)}
                >
                  {status[0].toUpperCase() + status.slice(1)}
                </Button>
              ))}
              <Button
                variant="ghost"
                loading={pendingName === `delete:${test.id}`}
                onClick={() => void run("deleteTest", { projectKey, testId: test.id }, { key: `delete:${test.id}`, success: "Test deleted." }).then((response) => response.ok && onChanged())}
              >
                Delete
              </Button>
            </div>
          </RequireCap>
        </div>
      ) : null}
    </div>
  );
}

function CiCard({ projectKey }: { projectKey: string }) {
  const { pendingName, run } = useAction();
  const [setup, setSetup] = useState<CiSetup | null>(null);

  const example = setup
    ? `curl -X POST '${setup.url}' \\
  -H 'Content-Type: application/json' \\
  -H 'x-picolo-token: ${setup.token}' \\
  -d '{"projectKey":"${projectKey || "PROJ"}","build":"$BUILD_NUMBER","results":[{"title":"<saved test title>","status":"passed"}]}'`
    : "";

  return (
    <Card>
      <CardHeader>
        <CardTitle>CI results</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="max-w-prose text-sm text-muted-foreground">
          Post results from Bitbucket Pipelines, GitHub Actions, or any CI. Picolo matches each result to a saved test by id or exact title, records
          it, and opens a linked Bug on a new failure.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" loading={pendingName === "getCiSetup"} onClick={() => void run<CiSetup>("getCiSetup", {}).then((response) => response.ok && setSetup(response.result || null))}>
            Show webhook and token
          </Button>
          {setup ? (
            <Button
              variant="ghost"
              loading={pendingName === "rotateCiToken"}
              onClick={() => void run<CiSetup>("rotateCiToken", {}, { success: "Token rotated. Update your CI secret." }).then((response) => response.ok && setSetup(response.result || null))}
            >
              Rotate token
            </Button>
          ) : null}
        </div>
        {setup ? <pre className="overflow-x-auto rounded-md border border-border p-3 text-xs leading-5">{example}</pre> : null}
      </CardContent>
    </Card>
  );
}
