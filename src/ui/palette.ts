export const METRIC_COLORS: Record<string, string> = {
  step_count: "#3b82f6",
  active_energy: "#f97316",
  walking_running_distance: "#10b981",
  heart_rate: "#ef4444",
  resting_heart_rate: "#ec4899",
  body_mass: "#8b5cf6",
  sleep_analysis: "#6366f1",
  workout: "#14b8a6",
  music: "#22c55e",
};

export const SLEEP_STAGE_STYLES = [
  { key: "asleep_deep", label: "Deep", color: "#312e81" },
  { key: "asleep_core", label: "Core", color: "#4f46e5" },
  { key: "asleep_rem", label: "REM", color: "#38bdf8" },
  { key: "asleep_unspecified", label: "Asleep", color: "#818cf8" },
  { key: "awake", label: "Awake", color: "#f59e0b" },
] as const;
