import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { MoonIcon, SignOutIcon, SunIcon } from "@phosphor-icons/react";
import { AuthContext } from "./api";
import { InsightsView } from "./views/insights";
import { HealthView } from "./views/health";
import { MusicView } from "./views/music";
import { OverviewView } from "./views/overview";
import { StatusView } from "./views/status";

// Chat pulls in the agent SDK and markdown highlighting, so it loads only when opened.
const Chat = lazy(() => import("../app"));

// sessionStorage drops the token when the tab closes.
const TOKEN_KEY = "lifedata.token";
const TABS = [
  ["overview", "Overview"],
  ["health", "Health"],
  ["music", "Music"],
  ["insights", "Insights"],
  ["status", "Status"],
  ["chat", "Chat"],
] as const;
type Tab = (typeof TABS)[number][0];

function readHash(): { tab: Tab; arg: string | null } {
  const [tab, arg] = window.location.hash.replace(/^#/, "").split("/");
  return { tab: TABS.some(([id]) => id === tab) ? (tab as Tab) : "overview", arg: arg ? decodeURIComponent(arg) : null };
}

function ThemeToggle() {
  const [dark, setDark] = useState(() => document.documentElement.getAttribute("data-mode") === "dark");
  const toggle = () => {
    const mode = dark ? "light" : "dark";
    setDark(!dark);
    document.documentElement.setAttribute("data-mode", mode);
    document.documentElement.style.colorScheme = mode;
    localStorage.setItem("theme", mode);
  };
  return (
    <button type="button" onClick={toggle} aria-label="Toggle theme" className="rounded-lg border border-kumo-line p-2 text-kumo-default hover:bg-kumo-elevated">
      {dark ? <SunIcon size={16} /> : <MoonIcon size={16} />}
    </button>
  );
}

function TokenGate({ onSubmit }: { onSubmit: (token: string) => void }) {
  const [value, setValue] = useState("");
  return (
    <div className="flex h-screen items-center justify-center bg-kumo-elevated">
      <form
        className="w-80 space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim()) onSubmit(value.trim());
        }}
      >
        <label htmlFor="owner-token" className="block text-sm font-semibold text-kumo-default">
          Owner token
        </label>
        <input
          id="owner-token"
          type="password"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          autoComplete="off"
          className="w-full rounded-lg border border-kumo-line bg-kumo-base px-3 py-2 text-sm text-kumo-default"
        />
        <button type="submit" disabled={!value.trim()} className="rounded-lg bg-kumo-contrast px-3 py-2 text-sm text-kumo-inverse disabled:opacity-50">
          Continue
        </button>
      </form>
    </div>
  );
}

export default function Shell() {
  const [token, setToken] = useState(() => sessionStorage.getItem(TOKEN_KEY));
  const [route, setRoute] = useState(readHash);
  useEffect(() => {
    const onHash = () => setRoute(readHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const go = useCallback((tab: Tab, arg?: string) => {
    window.location.hash = arg ? `${tab}/${encodeURIComponent(arg)}` : tab;
  }, []);
  const signOut = useCallback(() => {
    sessionStorage.removeItem(TOKEN_KEY);
    setToken(null);
  }, []);
  const auth = useMemo(() => (token ? { token, signOut } : null), [token, signOut]);

  if (!auth) {
    return (
      <TokenGate
        onSubmit={(t) => {
          sessionStorage.setItem(TOKEN_KEY, t);
          setToken(t);
        }}
      />
    );
  }

  const isChat = route.tab === "chat";
  return (
    <AuthContext.Provider value={auth}>
      <div className="flex h-screen flex-col bg-kumo-elevated">
        <header className="border-b border-kumo-line bg-kumo-base px-4">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 py-2">
            <h1 className="text-lg font-semibold text-kumo-default">lifedata</h1>
            <nav aria-label="Sections" className="order-3 flex w-full gap-1 overflow-x-auto sm:order-none sm:w-auto">
              {TABS.map(([id, label]) => (
                <a
                  key={id}
                  href={`#${id}`}
                  aria-current={route.tab === id ? "page" : undefined}
                  className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-sm ${route.tab === id ? "bg-kumo-elevated font-semibold text-kumo-default" : "text-kumo-inactive hover:text-kumo-default"}`}
                >
                  {label}
                </a>
              ))}
            </nav>
            <div className="flex items-center gap-2">
              <ThemeToggle />
              <button type="button" onClick={signOut} aria-label="Sign out" className="rounded-lg border border-kumo-line p-2 text-kumo-default hover:bg-kumo-elevated">
                <SignOutIcon size={16} />
              </button>
            </div>
          </div>
        </header>
        <main className={isChat ? "min-h-0 flex-1" : "flex-1 overflow-y-auto"}>
          {isChat ? (
            <Suspense fallback={<div className="p-6 text-kumo-inactive">Loading chat…</div>}>
              <Chat token={auth.token} />
            </Suspense>
          ) : (
            <div className="mx-auto max-w-6xl p-4">
              {route.tab === "overview" && <OverviewView onOpenMetric={(id) => go("health", id)} />}
              {route.tab === "health" && <HealthView metric={route.arg ?? "step_count"} onMetric={(id) => go("health", id)} />}
              {route.tab === "music" && <MusicView />}
              {route.tab === "insights" && <InsightsView />}
              {route.tab === "status" && <StatusView />}
            </div>
          )}
        </main>
      </div>
    </AuthContext.Provider>
  );
}
