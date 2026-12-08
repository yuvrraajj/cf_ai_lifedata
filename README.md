# lifedata-api

A personal life-data app on Cloudflare. It pulls my Spotify listening on a schedule and receives Apple Health data pushed from my iPhone. Everything is stored as one event format in D1, then explored through a dashboard and an AI chat agent.

The rule throughout: **tools compute, the LLM narrates.** Every number the app shows or says comes from SQL or code, never from the model.

**Live:** https://lifedata-api.yuvraj-bais29.workers.dev. It is single-user: the page loads for anyone, but all data and chat need the owner token, so to try it yourself, run it locally (below).

## Assignment requirements

| Requirement | How it is met |
|---|---|
| **LLM** | Llama 3.3 70B (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) on Workers AI, called with typed, read-only tools ([src/server.ts](src/server.ts), [src/ai/tools.ts](src/ai/tools.ts)) |
| **Workflow / coordination** | A Cron Trigger every 30 minutes starts a Cloudflare **Workflow** per source. It syncs Spotify with retries, a lock, and a cursor saved only after data is stored ([src/sync/](src/sync/)). The chat agent is a **Durable Object** (Agents SDK). |
| **User input (chat)** | A chat tab in the web app streams over a WebSocket to the agent. It answers questions such as "how much did I listen last week?" or "how did my steps trend this month?" by calling tools. |
| **Memory / state** | Conversation history persists in the agent's Durable Object SQLite. Life data, sync state, encrypted tokens and the upload log live in D1. |

## What it does

- **Dashboard:** Overview, Health, Music, Insights and Status tabs, with custom SVG charts. Days are in India time (IST). Chat is its own tab and loads only when opened.
- **Spotify:** OAuth (PKCE) connect, tokens encrypted with AES-GCM, recently-played polled every 30 minutes, deduplicated.
- **Apple Health:** an iOS Shortcut posts batches of samples. Steps, active energy, distance, heart rate, resting heart rate, weight, sleep stages and workouts are each converted to one standard unit.
- **Insights:** same-day correlations (listening vs steps or sleep), computed in code and labelled as correlation, not causation.
- **Chat tools:** `summarize_range`, `daily_metric`, `top_artists`, `latest_events`, `sync_status`. All are read-only, and the server fixes the user ID.

## Architecture

```mermaid
flowchart LR
  SC[iOS Shortcut] -->|POST /v1/ingest/apple_health<br/>device token| W[Worker API]
  CRON[Cron 30 min] --> WF[Sync Workflow]
  WF <-->|OAuth| SP[Spotify API]
  WF --> DB[(D1)]
  W --> DB
  UI[Dashboard] -->|owner token| W
  UI -->|WebSocket| AG[Chat Agent<br/>Durable Object]
  AG -->|typed tools, SQL| DB
  AG --> AI[Workers AI<br/>Llama 3.3]
```

**Key design decisions** (details in [docs/PLAN.md](docs/PLAN.md) and [docs/adr/](docs/adr/)):

- **No duplicates:** each event has a unique key (user, source, external ID), and every write is an upsert. Retries, re-syncs and duplicate pushes never create extra rows.
- **Sync safety:** the sync cursor is saved only after its events are stored. Retries back off with randomized exponential delays, honour `Retry-After`, and never retry permanent errors.
- **Stable paging:** event lists use a signed cursor rather than page offsets.
- **Two kinds of credentials:** an owner token for reading, and per-device tokens, valid for one source only, for uploads. Device tokens are stored as hashes and can be revoked. Every endpoint requires authentication.
- **Free tier only:** Apple Health writes directly to D1. The planned Queue and R2 archive were dropped to stay on the free tier; the tradeoffs are recorded in ADR 0002 and ADR 0006.
- **Privacy:** only synthetic data is in the repository, and tokens, uploaded data and prompts are never logged.

## Run it locally

Requires Node.js 24 and a free Cloudflare account. The chat calls Workers AI remotely, so it also needs `npx wrangler login`.

```sh
npm ci
cp .dev.vars.example .dev.vars        # set API_TOKEN to any long random string
npm run db:migrate:local
npm run dev                           # prints the local URL, e.g. http://localhost:5173
```

1. Open the printed URL and enter your `API_TOKEN` to see the dashboard and chat. A fresh local database starts empty.
2. Load synthetic Apple Health data:

   ```sh
   BASE_URL=http://localhost:5173        # use the URL npm run dev printed
   # Create an Apple Health device token (shown once):
   curl -s -X POST "$BASE_URL/v1/ingest-tokens" -H "Authorization: Bearer $API_TOKEN" \
     -H 'Content-Type: application/json' -d '{"source":"apple_health","label":"local test"}'
   # Upload a synthetic sample with the returned token:
   curl -s -X POST "$BASE_URL/v1/ingest/apple_health" -H "Authorization: Bearer $DEVICE_TOKEN" \
     -H 'Content-Type: application/json' \
     -d '{"samples":[{"type":"Steps","startDate":"2026-12-01T09:00:00+05:30","endDate":"2026-12-01T09:10:00+05:30","value":1200,"unit":"count"}]}'
   ```

3. Optional Spotify connection: set the Spotify values in `.dev.vars` (see `.dev.vars.example`), register the redirect URI with Spotify, then `POST /v1/connect/spotify/start` with the owner token and open the returned URL.

**Checks:** `npm run check` runs typecheck, lint and tests (Vitest against a real local D1). `npm run build` builds for production. GitHub Actions runs the checks on every push.

## Deploy your own

```sh
npx wrangler d1 create lifedata               # put the returned database_id in wrangler.jsonc
npm run db:migrate:remote
npx wrangler secret put API_TOKEN
npx wrangler secret put TOKEN_ENC_KEY          # 32 random bytes, base64: openssl rand -base64 32
npx wrangler secret put SPOTIFY_CLIENT_ID      # optional
npx wrangler secret put SPOTIFY_REDIRECT_URI   # optional: https://<worker>/v1/connect/spotify/callback
npm run deploy
```

Apple Health setup on the iPhone is covered in [docs/APPLE_HEALTH_SHORTCUT.md](docs/APPLE_HEALTH_SHORTCUT.md).

## Repository guide

| Path | Contents |
|---|---|
| `src/server.ts` | Worker entry, chat agent, cron handler |
| `src/api/` | REST routes, authentication, Apple Health upload, dashboard endpoints |
| `src/connectors/` | Spotify and Apple Health conversion (pure functions) |
| `src/sync/` | Workflow, schedule and sync runner |
| `src/db/` | D1 data-access layer (every query requires a user ID) |
| `src/core/` | Event model, Health metric list, India-time days, correlation, backoff, crypto |
| `src/ui/` | Dashboard shell, views and SVG charts; `src/app.tsx` is the chat UI |
| `test/` | Unit and integration tests |
| `docs/` | Plan, roadmap, ADRs, Shortcut guide, agent handoff |
| [PROMPTS.md](PROMPTS.md) | AI prompts used to build the project |

## Known limitations

- Spotify listening hours are estimated from track lengths. Spotify's developer policy restricts this kind of use; this is a personal-use decision I accepted, and Spotify data can be purged separately.
- The Shortcuts app exposes no sample IDs, so overlapping iPhone and Watch samples can inflate health totals.
- The chat WebSocket carries the owner token as a URL query parameter.
- Export, delete-all, stored daily summaries and a weekly digest are planned (Layer 4 in [docs/ROADMAP.md](docs/ROADMAP.md)).

## Credits

The chat UI shell started from [cloudflare/agents-starter](https://github.com/cloudflare/agents-starter) (MIT; see [LICENSE.agents-starter](LICENSE.agents-starter)). Everything else, including the backend, data model, sync, ingest, dashboard and tests, was written for this project with AI assistance as documented in [PROMPTS.md](PROMPTS.md).