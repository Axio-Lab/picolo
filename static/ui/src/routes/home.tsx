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
