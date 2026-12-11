import { useEffect, useState, type ReactNode } from "react";
import { HashRouter, NavigationType, Route, Router, Routes, type Navigator } from "react-router-dom";
import { PicoloProvider } from "./context";
import { ToastProvider } from "./components/ui/toaster";
import { Shell } from "./components/shell";
import { HomePage } from "./routes/home";
import { QualityPage } from "./routes/quality";
import { AutomatePage } from "./routes/automate";
import { IntelligencePage } from "./routes/intelligence";
import { InsightsPage } from "./routes/insights";
import { AgentsPage } from "./routes/agents";
import { AdminPage } from "./routes/admin";

type HistoryAction = NavigationType;

type AppLocation = {
  pathname: string;
  search: string;
  hash: string;
  state: unknown;
  key: string;
};

type HistoryUpdate = {
  action?: HistoryAction;
  location?: Partial<AppLocation>;
  pathname?: string;
  search?: string;
  hash?: string;
  state?: unknown;
  key?: string;
};

type ForgeHistory = Navigator & {
  action?: HistoryAction;
  location?: Partial<AppLocation>;
  listen: (listener: (location: HistoryUpdate, action?: HistoryAction) => void) => (() => void) | Promise<() => void>;
};

function toLocation(location?: Partial<AppLocation>): AppLocation {
  const raw = location?.pathname || "/";
  const pathname = raw.startsWith("/") ? raw : `/${raw}`;
  return {
    pathname,
    search: location?.search || "",
    hash: location?.hash || "",
    state: location?.state ?? null,
    key: location?.key || "picolo",
  };
}

function readChange(update: HistoryUpdate | undefined, action?: HistoryAction) {
  if (update?.location) {
    return { action: update.action || action || NavigationType.Push, location: toLocation(update.location) };
  }
  return { action: action || NavigationType.Push, location: toLocation(update) };
}

function AppRouter({ children }: { children: ReactNode }) {
  const [history, setHistory] = useState<ForgeHistory | null>(null);
  const [historyState, setHistoryState] = useState<{ action: HistoryAction; location: AppLocation } | null>(null);
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!cancelled && !settled) setFallback(true);
    }, 1500);

    (async () => {
      try {
        const { view } = await import("@forge/bridge");
        const created = (await view.createHistory()) as ForgeHistory;
        if (cancelled) return;
        settled = true;
        window.clearTimeout(timer);
        setHistory(created);
        setHistoryState({
          action: created.action || NavigationType.Pop,
          location: toLocation(created.location),
        });
        const unlisten = await created.listen((location, action) => {
          setHistoryState(readChange(location, action));
        });
        if (typeof unlisten === "function") unsubscribe = unlisten;
      } catch {
        if (!cancelled) {
          settled = true;
          setFallback(true);
        }
      }
    })();
