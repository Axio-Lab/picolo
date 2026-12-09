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
