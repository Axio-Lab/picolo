import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useToast } from "./components/ui/toaster";
import { callForge } from "./lib/forge";

export type Project = {
  key: string;
  name: string;
  projectTypeKey: string;
};

export type Capability = "read" | "write" | "build" | "admin";

export type Session = {
  accountId: string;
  displayName: string;
  role: string;
  caps: Capability[];
  aiConfigured: boolean;
  siteUrl: string;
};

type PicoloContextValue = {
  projects: Project[];
  project: Project | null;
  projectKey: string;
  setProjectKey: (key: string) => void;
  issueKey: string;
  setIssueKey: (key: string) => void;
  session: Session | null;
  refreshSession: () => Promise<void>;
  can: (cap: Capability) => boolean;
  loading: boolean;
};

const PicoloContext = createContext<PicoloContextValue | null>(null);
const PROJECT_MEMORY = "picolo:project";

export function PicoloProvider({ children }: { children: ReactNode }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectKey, setProjectKeyState] = useState("");
  const [issueKey, setIssueKey] = useState("");
  const { toast } = useToast();
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  async function refreshSession() {
    const response = await callForge<Session>("getSession");
    if (response.ok && response.result) setSession(response.result);
  }

  function setProjectKey(key: string) {
    setProjectKeyState(key);
    try {
      window.localStorage.setItem(PROJECT_MEMORY, key);
    } catch {
      // storage can be blocked in the iframe
    }
  }

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const [sessionResult, projectResult] = await Promise.all([
        callForge<Session>("getSession"),
        callForge<Project[]>("listProjects"),
      ]);
      if (cancelled) return;
      if (sessionResult.ok && sessionResult.result) setSession(sessionResult.result);
      if (projectResult.ok && projectResult.result) {
        const list = projectResult.result;
        setProjects(list);
        let remembered = "";
        try {
          remembered = window.localStorage.getItem(PROJECT_MEMORY) || "";
        } catch {
          remembered = "";
        }
        setProjectKeyState((current) => current || (list.some((item) => item.key === remembered) ? remembered : list[0]?.key || ""));
      }
      if (!sessionResult.ok || !projectResult.ok) {
        toast(sessionResult.error || projectResult.error || "Open Picolo from the Jira Apps menu to load this site.", { persist: true });
      }
      setLoading(false);
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  const value = useMemo(() => {
    const project = projects.find((item) => item.key === projectKey) || null;
    return {
      projects,
      project,
      projectKey,
      setProjectKey,
      issueKey,
      setIssueKey,
      session,
      refreshSession,
      can: (cap: Capability) => Boolean(session?.caps.includes(cap)),
      loading,
    };
  }, [projects, projectKey, issueKey, session, loading]);

  return <PicoloContext.Provider value={value}>{children}</PicoloContext.Provider>;
}

export function usePicolo() {
  const value = useContext(PicoloContext);
  if (!value) throw new Error("usePicolo must be used inside PicoloProvider");
  return value;
}
