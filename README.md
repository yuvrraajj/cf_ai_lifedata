# lifedata-api

Single-user life-data backend and chat app on Cloudflare Workers. D1 stores canonical events; Spotify sync runs in a Workflow; read-only chat tools compute facts in SQL/code before the model narrates them.

## Local development

Use Node.js 24 (matching CI), run `npm ci`, and configure the gitignored `.dev.vars` from `.dev.vars.example`. Never commit credentials or personal data.

```sh
npm run db:migrate:local
npm run dev
```

Validation: `npm run check` (typecheck, lint, tests), then `npm run build`.

## Continue the build

- [Apple Health Shortcut setup](docs/APPLE_HEALTH_SHORTCUT.md): one-sample test, device tokens, verification and automation caveats.
- [Compact agent handoff](docs/AGENT_CONTEXT.md): current state, latest verification and next step; maintained at session end.
- [Roadmap](docs/ROADMAP.md) and [architecture plan](docs/PLAN.md): detailed delivery stages and design decisions.

Layers 0-2 are implemented. Apple Health's D1-only ingest is deployed; the owner reports that an iPhone batch works and confirmed a sample in events. Unattended automation and reliable retries remain unverified. Richer chat, rollups, digest and export/delete remain Layer 4 work. See the handoff for current status.