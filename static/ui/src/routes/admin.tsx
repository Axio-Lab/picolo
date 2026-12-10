import { useEffect, useState } from "react";
import { usePicolo } from "../context";
import { Empty, Loading, Notice, Page, Stat, useAction, when } from "../components/page";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";
import { Field, Input } from "../components/ui/field";
import { Dropdown } from "../components/ui/dropdown";
import { Badge } from "../components/ui/badge";
import { ProviderIcon } from "../components/ui/provider-icon";

type AiProvider = { id: string; label: string; hosted?: boolean; configured: boolean; keyHint: string; setAt: string };
type Settings = {
  ai: {
    configured: boolean;
    hosted?: boolean;
    hostedBudgetUsd?: number;
    keyHint: string;
    setAt: string;
    provider: string;
    providers: AiProvider[];
    fastModel: string;
    deepModel: string;
    models: string[];
  };
  roles: { defaultRole: string; all: string[] };
  quality: { defectOnCiFailure: boolean };
  usage: { calls: number; inputTokens: number; outputTokens: number; hostedUsd?: number; models: Record<string, number> };
};
type Check = { name: string; ok: boolean; detail: string };
type Assignment = { accountId: string; displayName: string; role: string };
type User = { accountId: string; displayName: string };
type AuditEntry = { id: string; action: string; accountId: string; allowed: boolean; reason: string; target: string; source: string; at: string };
type AuditPage = { items: AuditEntry[]; nextCursor: string };
type LoadState = "loading" | "ready" | "error";

const FALLBACK_PROVIDERS: AiProvider[] = [
  { id: "atlassian", label: "Atlassian", hosted: true, configured: true, keyHint: "", setAt: "" },
  { id: "gemini", label: "Gemini", configured: false, keyHint: "", setAt: "" },
  { id: "openai", label: "OpenAI", configured: false, keyHint: "", setAt: "" },
  { id: "anthropic", label: "Anthropic", configured: false, keyHint: "", setAt: "" },
  { id: "grok", label: "Grok", configured: false, keyHint: "", setAt: "" },
  { id: "openrouter", label: "OpenRouter", configured: false, keyHint: "", setAt: "" },
];

function providerOptions(providers: AiProvider[]) {
  return providers.map((provider) => ({
    value: provider.id,
    label: provider.hosted ? `${provider.label} · included, no key` : provider.configured ? `${provider.label} · key saved` : provider.label,
    icon: <ProviderIcon id={provider.id} />,
  }));
}

// The session already knows whether a key is stored. Settings confirm it and add
// the hint. Until one of those has loaded, the badge must not say "Not connected".
function KeyStatus({ settings, sessionConfigured, error }: { settings: Settings | null; sessionConfigured?: boolean; error: string }) {
  const known = Boolean(settings) || sessionConfigured !== undefined;
  const connected = settings ? settings.ai.configured : Boolean(sessionConfigured);
  if (!known) return <Loading>Checking the saved key…</Loading>;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 text-sm">
        <Badge tone={connected ? "success" : "warning"}>{connected ? "Connected" : "Not connected"}</Badge>
        {settings?.ai.keyHint ? <span className="text-muted-foreground">{`Key ending ${settings.ai.keyHint}, saved ${when(settings.ai.setAt)}`}</span> : null}
      </div>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}

export function AdminPage() {
  const { can, refreshSession, session } = usePicolo();
  const { pendingName, run } = useAction();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [settingsState, setSettingsState] = useState<LoadState>("loading");
  const [settingsError, setSettingsError] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [checks, setChecks] = useState<Check[]>([]);
  const [checksState, setChecksState] = useState<LoadState>("loading");
  const [checksError, setChecksError] = useState("");
  const [graphNote, setGraphNote] = useState("");
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [auditState, setAuditState] = useState<LoadState>("loading");
  const [auditError, setAuditError] = useState("");
  // Cursors that lead to each page already visited, so Previous can return exactly.
  const [auditCursors, setAuditCursors] = useState<string[]>([""]);
  const [auditPage, setAuditPage] = useState(0);
  const [auditMore, setAuditMore] = useState(false);

  async function loadAudit(pageIndex: number, cursors: string[]) {
    if (pageIndex === 0 && cursors.length <= 1) setAuditState("loading");
    const response = await run<AuditPage>("getAudit", { cursor: cursors[pageIndex] || "" }, { quiet: true, key: "getAudit" });
    if (!response.ok || !response.result) {
      setAuditState("error");
      setAuditError(response.error || "Picolo could not read the audit log.");
      return;
    }
    const next = [...cursors];
    if (response.result.nextCursor) next[pageIndex + 1] = response.result.nextCursor;
    setAudit(response.result.items || []);
    setAuditCursors(next);
    setAuditPage(pageIndex);
    setAuditMore(Boolean(response.result.nextCursor));
    setAuditError("");
    setAuditState("ready");
  }

  async function loadSettings() {
    const response = await run<Settings>("getSettings", {}, { quiet: true, key: "getSettings" });
    if (response.ok && response.result) {
      setSettings(response.result);
      setSettingsError("");
      setSettingsState("ready");
      return;
    }
    setSettingsState("error");
    setSettingsError(response.error || "Picolo could not read the saved key.");
  }

  async function loadRoles() {
