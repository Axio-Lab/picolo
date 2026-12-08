import { useState, type ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { NavLink } from "react-router-dom";
import { useToast } from "./ui/toaster";
import { Spinner } from "./ui/spinner";
import { callForge, openInJira, waitForJob, type ActionResult } from "../lib/forge";
import { usePicolo, type Capability } from "../context";

export function Page({ title, description, actions, children }: { title: string; description: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="max-w-prose">
          <h1 className="text-2xl font-medium">{title}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{description}</p>
        </div>
        {actions}
      </header>
      {children}
    </section>
  );
}

type RunOptions = { quiet?: boolean; key?: string; success?: string; job?: boolean };

export function useAction() {
  const { toast } = useToast();
  const [pendingName, setPendingName] = useState("");

  async function run<T>(name: string, input: Record<string, unknown>, options: RunOptions = {}): Promise<ActionResult<T>> {
    const key = options.key || name;
    setPendingName(key);
    try {
      let response = await callForge<T>(name, input);
      if (response.ok && options.job) {
        const jobId = (response.result as { jobId?: string } | undefined)?.jobId;
        if (jobId) response = await waitForJob<T>(jobId);
      }
      if (!response.ok) toast(response.error || "The action failed.", { persist: true });
      else if (!options.quiet && options.success) toast(options.success);
      return response;
    } finally {
      setPendingName((current) => (current === key ? "" : current));
    }
  }

  return { pending: pendingName !== "", pendingName, run };
}

export function IssueLink({ issueKey, summary }: { issueKey: string; summary?: string }) {
  const { session } = usePicolo();
  if (!issueKey) return null;
  return (
    <button
      type="button"
      className="inline-flex max-w-full items-center gap-1 text-left text-sm underline decoration-muted-foreground underline-offset-4 hover:decoration-foreground"
      onClick={() => void openInJira(`${session?.siteUrl || ""}/browse/${issueKey}`)}
    >
      <span className="shrink-0 font-medium">{issueKey}</span>
      {summary ? <span className="truncate text-muted-foreground">{summary}</span> : null}
      <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden />
    </button>
  );
}

export function Notice({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "warning" }) {
  return (
    <div className={tone === "warning" ? "rounded-md border border-warning p-3 text-sm" : "rounded-md border border-border p-3 text-sm text-muted-foreground"}>
      {children}
    </div>
  );
}

export function AiNotice() {
  const { session, can } = usePicolo();
  if (!session || session.aiConfigured) return null;
  return (
    <Notice tone="warning">
      Picolo AI is off on this site.{" "}
      {can("admin") ? (
        <NavLink to="/admin" className="underline underline-offset-4">
          Add a Gemini API key in Admin.
        </NavLink>
      ) : (
        "Ask an organization admin to add a Gemini API key in Admin."
      )}
    </Notice>
