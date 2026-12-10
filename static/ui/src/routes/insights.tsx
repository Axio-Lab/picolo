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
