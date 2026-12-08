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
