import { createContext, useCallback, useContext, useEffect, useState } from "react";

export interface Auth {
  token: string;
  signOut: () => void;
}

export const AuthContext = createContext<Auth | null>(null);

export interface MetricInfo {
  id: string;
  label: string;
  unit: string | null;
  aggregation: "sum" | "stats" | "latest" | "sleep" | "workout";
}

export interface DailyPoint {
  date: string;
  value: number | null;
  count: number;
  min: number | null;
  max: number | null;
  stages: Record<string, number> | null;
}

export interface Overview {
  timezone: string;
  today: string;
  health: (MetricInfo & { today: number | null; average: number | null; days: { date: string; value: number | null }[]; lastSampleAt: number | null })[];
  music: { today: MusicDay | null; days: MusicDay[]; note: string };
  sources: { source: string; status: string; lastSuccessAt: number | null; lastError: string | null; consecutiveFailures: number }[];
  appleHealth: { lastUploadAt: number | null };
  note: string;
}

export interface MusicDay {
  date: string;
  plays: number;
  estimatedHours: number;
}

export interface DailyMetric {
  metric: MetricInfo;
  days: DailyPoint[];
  note: string;
}

export interface MetricList {
  metrics: (MetricInfo & { lastSampleAt: number | null })[];
}

export interface MusicSummary {
  totals: { plays: number; estimatedHours: number };
  days: MusicDay[];
  topArtists: { artist: string; plays: number }[];
  topTracks: { trackId: string; trackName: string | null; artist: string | null; plays: number }[];
  note: string;
}

export interface Insights {
  pairs: {
    id: string;
    x: { id: string; label: string; unit: string | null };
    y: { id: string; label: string; unit: string | null };
    r: number | null;
    n: number;
    reason?: "insufficient_days" | "no_variation";
    points: { date: string; x: number | null; y: number | null }[];
  }[];
  note: string;
}

class ApiError extends Error {
  constructor(readonly status: number, code: string) {
    super(code);
  }
}

export interface ApiState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
}

/** GET with the owner token in the Authorization header; a 401 signs the user out. */
export function useApi<T>(path: string): ApiState<T> {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error("useApi needs AuthContext");
  const { token, signOut } = auth;
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    setState((s) => ({ ...s, loading: true, error: null }));
    fetch(path, { headers: { authorization: `Bearer ${token}` }, signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new ApiError(res.status, body.error ?? `http_${res.status}`);
        }
        return (await res.json()) as T;
      })
      .then((data) => setState({ data, error: null, loading: false }))
      .catch((e: unknown) => {
        if (controller.signal.aborted) return;
        if (e instanceof ApiError && e.status === 401) return signOut();
        setState({ data: null, error: e instanceof Error ? e.message : "request_failed", loading: false });
      });
    return () => controller.abort();
  }, [path, token, signOut, nonce]);

  return { ...state, reload };
}
