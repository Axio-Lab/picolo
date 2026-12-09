import { useEffect, useState } from "react";
import { usePicolo } from "../context";
import { Empty, IssueLink, Page, Stat, useAction, when } from "../components/page";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";
import { Button } from "../components/ui/button";
import { Dropdown } from "../components/ui/dropdown";
import { Badge } from "../components/ui/badge";
import type { Decision, IssueRef } from "../types";

type Version = { id: string; name: string; released: boolean; releaseDate: string };

const tone = { Ready: "success", "At risk": "warning", "Not ready": "danger" } as const;

const LISTS: { key: keyof Decision["lists"]; label: string }[] = [
  { key: "blockingBugs", label: "Blocking bugs" },
  { key: "failing", label: "Failing tests" },
  { key: "untested", label: "No tests" },
  { key: "openBugs", label: "Open bugs" },
  { key: "notDone", label: "Not done" },
  { key: "openPrOnDone", label: "Done, PR open" },
  { key: "failedDeploy", label: "Failed deploys" },
];

export function HomePage() {
  const { projectKey } = usePicolo();
  const { pendingName, run } = useAction();
  const [versions, setVersions] = useState<Version[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [version, setVersion] = useState("");
  const [decision, setDecision] = useState<Decision | null>(null);
  const [list, setList] = useState<keyof Decision["lists"]>("blockingBugs");

  useEffect(() => {
    let cancelled = false;
    setDecision(null);
    setVersion("");
    setVersions([]);
    if (!projectKey) {
      setVersionsLoading(false);
      return;
    }
    setVersionsLoading(true);
    void run<Version[]>("listVersions", { projectKey }, { quiet: true }).then((response) => {
      if (cancelled) return;
      setVersions(response.ok && response.result ? response.result.filter((item) => !item.released) : []);
      setVersionsLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [projectKey]);

  async function score() {
    const response = await run<Decision>("getReleaseReadiness", { projectKey, version });
    if (response.ok && response.result) {
      setDecision(response.result);
      const first = LISTS.find((item) => response.result?.lists[item.key]?.length);
      setList(first?.key || "blockingBugs");
    }
  }

  const items: IssueRef[] = decision?.lists[list] || [];

  return (
    <Page title="Release readiness" description="Score a release from live Jira work, saved tests, latest results, and open bugs.">
      <Card>
        <CardHeader className="flex-row flex-wrap items-end justify-between gap-4">
          <div className="w-full max-w-xs">
            <Dropdown
              label="Scope"
              hint="Pick an unreleased fix version, or score the open sprint."
              placeholder="Open sprint, or recent work"
              value={version}
              loading={versionsLoading}
              onChange={setVersion}
              options={
                versions.length
                  ? [
                      { value: "", label: "Open sprint, or recent work" },
                      ...versions.map((item) => ({
                        value: item.name,
                        label: `${item.name}${item.releaseDate ? ` (due ${item.releaseDate})` : ""}`,
                      })),
                    ]
                  : []
              }
            />
          </div>
          <Button disabled={!projectKey} loading={pendingName === "getReleaseReadiness"} onClick={() => void score()}>
            Score release
          </Button>
        </CardHeader>
        <CardContent>
          {!decision ? (
            <Empty>Scoring reads the work in scope as you, so your Jira permissions apply.</Empty>
          ) : (
            <div className="flex flex-col gap-5 border-t border-border pt-4">
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-3">
                  <Badge tone={tone[decision.verdict]}>{decision.verdict}</Badge>
                  <span className="text-xs text-muted-foreground">
                    {decision.scope} · {when(decision.at)}
                  </span>
                </div>
                <p className="max-w-prose text-sm">{decision.summary}</p>
              </div>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <Stat label="Work items in scope" value={decision.counts.requirements} />
                <Stat label="With tests" value={`${decision.counts.covered}/${decision.counts.requirements}`} />
                <Stat label="Failing" value={decision.counts.failing} />
                <Stat label="Open bugs" value={decision.counts.openBugs} hint={`${decision.counts.blockingBugs} blocking`} />
              </div>
              {decision.delivery ? (
                <div className="flex flex-col gap-2 border-t border-border pt-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-sm font-medium">From Teamwork Graph</span>
                    <span className="text-xs text-muted-foreground">
                      {decision.delivery.available
                        ? `Pull requests, deployments, and goals linked to ${decision.delivery.checked} work items`
                        : decision.delivery.note}
                    </span>
                  </div>
                  {decision.delivery.available ? (
                    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                      <Stat label="Pull requests" value={decision.delivery.pullRequests.total} hint={`${decision.delivery.pullRequests.open} open`} />
                      <Stat label="Merged" value={decision.delivery.pullRequests.merged} />
                      <Stat
                        label="Deployments"
                        value={decision.delivery.deployments.total}
                        hint={`${decision.delivery.deployments.failed} failed or rolled back`}
                      />
                      <Stat label="Goals moved" value={decision.goals?.length || 0} />
                    </div>
                  ) : null}
                  {decision.goals?.length ? (
                    <p className="text-xs text-muted-foreground">
                      Goals:{" "}
                      {decision.goals.map((goal, index) => (
                        <span key={goal.url || goal.name}>
                          {index ? ", " : ""}
                          {goal.url ? (
                            <a className="underline underline-offset-2" href={goal.url} target="_blank" rel="noreferrer">
                              {goal.name}
                            </a>
                          ) : (
                            goal.name
                          )}
                        </span>
                      ))}
                    </p>
                  ) : null}
                  {decision.delivery.available && decision.delivery.note ? (
                    <p className="text-xs text-muted-foreground">{decision.delivery.note}</p>
                  ) : null}
                </div>
              ) : null}
              <div className="flex flex-wrap gap-2" role="tablist">
                {LISTS.map((item) => (
                  <Button
                    key={item.key}
                    role="tab"
                    aria-selected={list === item.key}
                    variant={list === item.key ? "default" : "secondary"}
                    onClick={() => setList(item.key)}
                  >
                    {`${item.label} (${decision.lists[item.key]?.length || 0})`}
                  </Button>
                ))}
              </div>
              {items.length === 0 ? (
                <Empty>No records exist.</Empty>
              ) : (
                <ul className="flex flex-col gap-2">
                  {items.map((issue) => (
                    <li key={issue.key} className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2 first:border-t-0 first:pt-0">
                      <IssueLink issueKey={issue.key} summary={issue.summary} />
                      <span className="text-xs text-muted-foreground">
                        {[issue.status, issue.priority].filter(Boolean).join(" · ")}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>How the verdict is decided</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          Not ready when any open bug is Highest, Blocker, or Critical, any work item has a failing test, or its latest deployment failed or rolled
          back. At risk when work has no tests, tests not run, other open bugs, work not done, or done work with a pull request still open. Ready
          otherwise. Each verdict is published to Teamwork Graph so Rovo can answer from it.
        </CardContent>
      </Card>
    </Page>
  );
}
