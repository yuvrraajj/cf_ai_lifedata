// Synthetic load test: posts N events, replays a batch, pages everything back, and checks invariants.
// Usage: API_TOKEN=... npm run load   (env: BASE_URL, EVENTS, BATCH, P95_INGEST_MS, P95_PAGE_MS)
export {};

const BASE = process.env["BASE_URL"] ?? "http://localhost:5199";
const TOKEN = process.env["API_TOKEN"] ?? "";
const EVENTS = Number(process.env["EVENTS"] ?? 5000);
const BATCH = Math.min(Number(process.env["BATCH"] ?? 500), 500);
const P95_INGEST_MS = Number(process.env["P95_INGEST_MS"] ?? 2000);
const P95_PAGE_MS = Number(process.env["P95_PAGE_MS"] ?? 1000);

if (!TOKEN) throw new Error("API_TOKEN is required");
if (!Number.isInteger(EVENTS) || EVENTS < 1) throw new Error("EVENTS must be a positive integer");

const runId = Date.now().toString(36);
const type = `load_${runId}`;
const T0 = 1_700_000_000_000;

interface Ev {
  source: "mock";
  type: string;
  externalId: string;
  startAt: number;
  endAt: null;
  value: number;
  unit: string;
  payload: Record<string, unknown>;
  schemaVer: number;
}

// Every 10 events share a timestamp so ties exercise the cursor tiebreak.
const events: Ev[] = Array.from({ length: EVENTS }, (_, i) => ({
  source: "mock",
  type,
  externalId: `load-${runId}-${String(i).padStart(8, "0")}`,
  startAt: T0 + Math.floor(i / 10) * 60_000,
  endAt: null,
  value: i,
  unit: "count",
  payload: { synthetic: true },
  schemaVer: 1,
}));

const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
const p95 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.max(0, Math.ceil(xs.length * 0.95) - 1)] ?? 0;
const failures: string[] = [];
const check = (ok: boolean, message: string) => {
  if (!ok) failures.push(message);
};

async function post(batch: Ev[]): Promise<{ ms: number; body: { received: number; changed: number } }> {
  const start = performance.now();
  const res = await fetch(`${BASE}/v1/ingest/mock`, { method: "POST", headers, body: JSON.stringify({ events: batch }) });
  const ms = performance.now() - start;
  if (!res.ok) throw new Error(`ingest failed with status ${res.status}`);
  return { ms, body: (await res.json()) as { received: number; changed: number } };
}

const ingestMs: number[] = [];
let changedTotal = 0;
for (let i = 0; i < events.length; i += BATCH) {
  const { ms, body } = await post(events.slice(i, i + BATCH));
  ingestMs.push(ms);
  changedTotal += body.changed;
}
check(changedTotal === EVENTS, `first pass changed ${changedTotal}, expected ${EVENTS}`);

// Replaying everything must not create rows or report changes.
let replayChanged = 0;
for (let i = 0; i < events.length; i += BATCH) replayChanged += (await post(events.slice(i, i + BATCH))).body.changed;
check(replayChanged === 0, `replay changed ${replayChanged} rows, expected 0`);

const seen: { externalId: string; startAt: number }[] = [];
const pageMs: number[] = [];
let cursor: string | null = null;
do {
  const url = `${BASE}/v1/events?type=${type}&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
  const start = performance.now();
  const res = await fetch(url, { headers });
  pageMs.push(performance.now() - start);
  if (!res.ok) throw new Error(`list failed with status ${res.status}`);
  const page = (await res.json()) as { items: { externalId: string; startAt: number }[]; nextCursor: string | null };
  seen.push(...page.items);
  cursor = page.nextCursor;
} while (cursor);

check(seen.length === EVENTS, `read back ${seen.length} events, expected ${EVENTS}`);
check(new Set(seen.map((e) => e.externalId)).size === seen.length, "duplicate externalIds returned");
check(seen.every((e, i) => i === 0 || (seen[i - 1] as { startAt: number }).startAt <= e.startAt), "not ordered by startAt");

const ingestP95 = p95(ingestMs);
const pageP95 = p95(pageMs);
check(ingestP95 <= P95_INGEST_MS, `ingest p95 ${ingestP95.toFixed(0)}ms exceeds ${P95_INGEST_MS}ms`);
check(pageP95 <= P95_PAGE_MS, `page p95 ${pageP95.toFixed(0)}ms exceeds ${P95_PAGE_MS}ms`);

console.log(
  `events=${EVENTS} batch=${BATCH} ingest_batches=${ingestMs.length} ingest_p95=${ingestP95.toFixed(0)}ms ` +
    `pages=${pageMs.length} page_p95=${pageP95.toFixed(0)}ms duplicates=${seen.length - new Set(seen.map((e) => e.externalId)).size}`,
);
if (failures.length > 0) {
  console.error(`FAILED:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log("OK");
