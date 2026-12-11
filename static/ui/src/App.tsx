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
