import { useEffect, useState } from "react";
import { usePicolo } from "../context";
import { Empty, IssueLink, Loading, Page, Stat, useAction, when } from "../components/page";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";
import { Badge } from "../components/ui/badge";
import type { IssueRef } from "../types";

type Insights = {
  flow: {
    counts: Record<string, number | null>;
    leadTime30d: { resolved: number; medianDays: number | null };
    sprint: { total: number; done: number; inProgress: number; todo: number; percentDone: number } | null;
    lists: { stale: (IssueRef & { updated: string })[]; urgentBugs: IssueRef[]; unassigned: IssueRef[] };
  };
  quality: { tests: number; runs30d: number; passRate30d: number | null; failed30d: number; ciRuns30d: number; defectsRaised30d: number; flaky: { testId: string; title: string; failures: number }[] };
  automation: {
    recipes: number;
    published: number;
    runs30d: number;
    completed30d: number;
    failed30d: number;
    skipped30d: number;
    waitingApproval: number;
    timeSavedHours: number;
    failures: { recipe: string; issueKey: string; error: string }[];
  };
  release: { verdict: string; summary: string; at: string; scope: string } | null;
};

type Recommendation = { source: "rules" | "gemini"; headline: string; items: { risk: string; evidence: string; action: string }[] };

const VERDICT_TONE: Record<string, "success" | "warning" | "danger"> = { Ready: "success", "At risk": "warning", "Not ready": "danger" };

export function InsightsPage() {
  const { projectKey } = usePicolo();
  const { pendingName, run } = useAction();
  const [data, setData] = useState<Insights | null>(null);
  const [advice, setAdvice] = useState<Recommendation | null>(null);

  async function load() {
    if (!projectKey) return;
    const response = await run<Insights>("getInsights", { projectKey });
    if (response.ok && response.result) setData(response.result);
  }

  useEffect(() => {
    setData(null);
    setAdvice(null);
    void load();
  }, [projectKey]);

  async function recommend() {
    const response = await run<Recommendation>("getRecommendation", { projectKey }, { job: true });
    if (response.ok && response.result) setAdvice(response.result);
  }

  const c = data?.flow.counts || {};

  return (
    <Page
      title="Insights"
      description="Live flow, quality, and automation numbers for this project, counted from Jira as you."
      actions={
        <Button variant="secondary" loading={pendingName === "getInsights"} disabled={!projectKey} onClick={() => void load()}>
          Refresh
        </Button>
      }
    >
      {!data ? (
        pendingName === "getInsights" ? <Loading>Counting work in Jira</Loading> : <Empty>Choose a project.</Empty>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Flow</CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Stat label="Open" value={c.open} />
              <Stat label="In progress" value={c.inProgress} hint={`${c.staleInProgress ?? "–"} not updated in 7 days`} />
              <Stat label="Created / resolved, 14 days" value={`${c.created14d ?? "–"} / ${c.resolved14d ?? "–"}`} />
              <Stat label="Median lead time, 30 days" value={data.flow.leadTime30d.medianDays === null ? null : `${data.flow.leadTime30d.medianDays} d`} hint={`${data.flow.leadTime30d.resolved} resolved`} />
              <Stat label="Unassigned open" value={c.unassignedOpen} />
              <Stat label="Blocked" value={c.blocked} />
              <Stat label="Open bugs" value={c.openBugs} hint={`${c.urgentBugs ?? "–"} High or Highest`} />
              <Stat label="Bugs created / fixed, 14 days" value={`${c.bugsCreated14d ?? "–"} / ${c.bugsResolved14d ?? "–"}`} />
            </CardContent>
          </Card>

          {data.flow.sprint ? (
            <Card>
              <CardHeader>
                <CardTitle>Open sprint</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-2">
                <div className="h-2 w-full overflow-hidden rounded-full bg-secondary" role="progressbar" aria-valuenow={data.flow.sprint.percentDone} aria-valuemin={0} aria-valuemax={100}>
                  <div className="h-full bg-primary" style={{ width: `${data.flow.sprint.percentDone}%` }} />
                </div>
                <p className="text-sm text-muted-foreground">
                  {`${data.flow.sprint.done} done, ${data.flow.sprint.inProgress} in progress, ${data.flow.sprint.todo} to do of ${data.flow.sprint.total} (${data.flow.sprint.percentDone}%)`}
                </p>
              </CardContent>
            </Card>
          ) : null}

          <div className="grid gap-4 lg:grid-cols-3">
            <IssueList title="Stuck in progress" items={data.flow.lists.stale} detail={(issue) => `updated ${when((issue as IssueRef & { updated: string }).updated)}`} />
            <IssueList title="Urgent bugs" items={data.flow.lists.urgentBugs} detail={(issue) => issue.priority || ""} />
            <IssueList title="Unassigned" items={data.flow.lists.unassigned} detail={(issue) => issue.type || ""} />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Quality, 30 days</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <div className="grid grid-cols-2 gap-3">
                  <Stat label="Saved tests" value={data.quality.tests} />
                  <Stat label="Pass rate" value={data.quality.passRate30d === null ? null : `${data.quality.passRate30d}%`} hint={`${data.quality.runs30d} results, ${data.quality.ciRuns30d} from CI`} />
                  <Stat label="Failures" value={data.quality.failed30d} />
                  <Stat label="Defects raised" value={data.quality.defectsRaised30d} />
                </div>
                {data.quality.flaky.length ? (
                  <div className="flex flex-col gap-1 text-sm">
                    <span className="text-xs text-muted-foreground">Failed more than once</span>
                    {data.quality.flaky.map((test) => (
                      <span key={test.testId}>{`${test.title} (${test.failures})`}</span>
                    ))}
                  </div>
                ) : null}
                {data.release ? (
                  <div className="flex flex-col gap-1 border-t border-border pt-3">
                    <div className="flex items-center gap-2">
                      <Badge tone={VERDICT_TONE[data.release.verdict]}>{data.release.verdict}</Badge>
                      <span className="text-xs text-muted-foreground">{`Last scored ${when(data.release.at)}`}</span>
                    </div>
                    <p className="text-sm">{data.release.summary}</p>
                  </div>
                ) : null}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Automation, 30 days</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <div className="grid grid-cols-2 gap-3">
                  <Stat label="Published recipes" value={`${data.automation.published} of ${data.automation.recipes}`} />
                  <Stat label="Runs" value={data.automation.runs30d} hint={`${data.automation.completed30d} completed, ${data.automation.skipped30d} skipped`} />
                  <Stat label="Failed runs" value={data.automation.failed30d} />
                  <Stat label="Time saved" value={`${data.automation.timeSavedHours} h`} hint={`${data.automation.waitingApproval} waiting for approval`} />
                </div>
                {data.automation.failures.map((failure, index) => (
                  <div key={index} className="flex flex-col text-sm">
                    <span>
                      {failure.recipe} <IssueLink issueKey={failure.issueKey} />
                    </span>
                    <span className="text-xs text-destructive">{failure.error}</span>
                  </div>
                ))}
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="flex-row flex-wrap items-center justify-between gap-3">
              <CardTitle>What to do next</CardTitle>
              <Button loading={pendingName === "getRecommendation"} onClick={() => void recommend()}>
                Recommend
              </Button>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {!advice ? (
                <Empty>Picolo reads the numbers above and names the biggest risks with one action each.</Empty>
              ) : advice.items.length === 0 ? (
                <Empty>No risks stand out in the current numbers.</Empty>
              ) : (
                <>
                  <p className="text-sm font-medium">{advice.headline}</p>
                  {advice.items.map((item) => (
                    <div key={item.risk} className="flex flex-col gap-1 border-t border-border pt-3">
                      <span className="text-sm font-medium">{item.risk}</span>
                      <span className="text-xs text-muted-foreground">{item.evidence}</span>
                      <span className="text-sm">{item.action}</span>
                    </div>
                  ))}
                  <span className="text-xs text-muted-foreground">{advice.source === "gemini" ? "Written by Gemini from these numbers." : "From Picolo rules. Add a Gemini key for written advice."}</span>
                </>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </Page>
  );
}

function IssueList({ title, items, detail }: { title: string; items: IssueRef[]; detail: (issue: IssueRef) => string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {items.length === 0 ? <Empty>No records exist.</Empty> : null}
        {items.map((issue) => (
          <div key={issue.key} className="flex flex-col">
            <IssueLink issueKey={issue.key} summary={issue.summary} />
            <span className="text-xs text-muted-foreground">{detail(issue)}</span>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
