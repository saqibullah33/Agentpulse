# AgentPulse

A monitoring dashboard for an AI agent that keeps working while you are disconnected — built to show what
**Supabase Realtime Replay** (GA, Launch Week 16) changes.

Two viewers watch the same agent on the same private Broadcast channel. Close both WebSockets, let the agent keep
publishing, reconnect:

| | Standard Broadcast | Broadcast + Replay |
|---|---|---|
| While connected | receives events live | receives events live |
| While the socket is closed | misses everything | misses everything |
| After reconnecting | **permanent gap** | **Supabase replays the gap**, flagged `meta.replayed: true` |

There is no event-history table, no polling and no local cache behind the recovery. The only copy of the missed
events is the one Realtime persisted because the publisher sent them with `persist`.

- [Architecture](docs/ARCHITECTURE.md)
- [Live demo guide](docs/DEMO_GUIDE.md)
- [How Replay works, and what GA changed](docs/REPLAY.md)

## What is in the box

- **Web app** — Next.js (App Router), TypeScript, Tailwind, shadcn/ui, Motion. Dashboard, WebSocket inspector, guided demo.
- **Agent worker** — a separate Node.js process. Claims queued runs and publishes agent steps with the service-role key. Two agents: a deterministic **simulated** one (no API cost) and an **OpenAI** one (Responses API with web search).
- **Database** — one table, `agent_runs` (metadata + final report), with RLS. Realtime Authorization policies on `realtime.messages`.
- **Mock mode** — with no Supabase credentials, the worker serves a local stand-in for Realtime so the whole app runs. It is labelled as a mock everywhere and proves nothing about Supabase.
- **Tests** — unit, mock and real-Supabase integration (Vitest), and end-to-end through the UI (Playwright).

## Quick start

Requires Node.js 22+.

### 1. Mock mode (no credentials)

```bash
npm install
npm run dev          # web on :3000, worker + mock Realtime on :54400
```

Open http://localhost:3000 and press **Guided demo**. The amber banner says you are in mock mode.

### 2. Local Supabase (real Realtime, no account needed)

Requires Docker.

```bash
npm run db:start     # starts the local stack and applies supabase/migrations
npx supabase status  # prints the URL and keys
cp .env.example .env.local
```

Fill `.env.local` from `supabase status`:

```bash
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=<Publishable key>
SUPABASE_SERVICE_ROLE_KEY=<Secret key>
```

```bash
npm run dev
```

The header badge now reads **Connected to Supabase Realtime**. Choose **Continue as guest** (anonymous sign-in is
enabled in `supabase/config.jsonc`).

### 3. Hosted Supabase project

1. Create a project. Replay needs a recent Realtime version — new projects have it.
2. Apply the schema: `npx supabase db push --db-url "$DATABASE_URL"` (or `supabase link` then `supabase db push`).
3. Authentication → Sign In / Providers: enable **Anonymous sign-ins** for the guest button (email + password works without it).
4. Put the project URL, publishable key and secret (service-role) key in `.env.local`, then `npm run dev`.

### OpenAI agent (optional)

Set `OPENAI_API_KEY` (and optionally `OPENAI_MODEL`) for both the web app and the worker. The **OpenAI** option in the
dashboard is disabled until the key is present. The simulated agent never calls any model.

## Environment variables

| Variable | Used by | Exposed to browser | Purpose |
|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | web, worker | yes | Project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | web | yes | Publishable / anon key |
| `SUPABASE_SERVICE_ROLE_KEY` | worker only | **no** | Claim runs, persist Broadcast messages |
| `DATABASE_URL` | Supabase CLI only | **no** | Applying migrations |
| `OPENAI_API_KEY` | worker (web checks presence only) | **no** | OpenAI agent |
| `OPENAI_MODEL` | worker | no | Defaults to `gpt-4.1-mini` |
| `AGENTPULSE_MODE=mock` | web, worker | no | Force mock mode |

The web app never reads the service-role key or the database URL. All values are read at request time, so one build
runs in any environment. If the Supabase URL and publishable key are both missing, the web app runs in mock mode; the
worker does the same when the URL or the service-role key is missing. Run both in the same mode.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Web + worker with reload |
| `npm run build` / `npm start` | Production web build |
| `npm run build:worker` / `npm run start:worker` | Bundle and run the worker |
| `npm run lint` / `npm run typecheck` | Static checks |
| `npm test` | Unit + mock tests (no services needed) |
| `npm run test:integration` | Same delivery scenarios against the Supabase project in `.env.local` |
| `npm run test:e2e` | Playwright against mock mode |
| `npm run test:e2e:supabase` | Playwright against the Supabase project in `.env.local` |

## Tests

Mock and real results are never mixed: each suite names its target.

| Suite | Target | Needs |
|---|---|---|
| `tests/unit` | pure logic: stats/dedup/gap detection, frame codec, validation, config | nothing |
| `tests/mock` | worker + viewers against the mock Realtime server | nothing |
| `tests/integration` | the **same scenarios** against real Supabase Realtime | `.env.local` → a Supabase project |
| `tests/e2e` | the UI, in mock mode or against real Supabase | Chromium (`npx playwright install chromium`) |

The shared scenarios (`tests/helpers/scenarios.ts`) cover live delivery, a real WebSocket close, the agent continuing
with no viewers, reconnection, Replay recovery, the standard viewer's permanent gap, deduplication, TTL expiry, late
joining, replay limits, non-persistent broadcasts, unauthorized channel access, persistence failures and network
drops. Only the integration and `e2e:supabase` runs say anything about Supabase itself.

## Deployment

**Database** — apply `supabase/migrations` to the project (see above).

**Web → Vercel** — import the repo; `vercel.json` is included. Set `NEXT_PUBLIC_SUPABASE_URL`,
`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` and, to enable the OpenAI option, `OPENAI_API_KEY`. Do not set the service-role key here.

**Worker → Railway** — create a service from the repo; `railway.json` builds `Dockerfile.worker` and health-checks
`/health`. Set `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and optionally `OPENAI_API_KEY` / `OPENAI_MODEL`.
The worker needs no inbound traffic in Supabase mode; it listens on `PORT` only for the health check.

**Docker** — `docker compose up --build` runs both images (`Dockerfile` for web, `Dockerfile.worker` for the worker),
in mock mode unless the Supabase variables are set in the environment or a `.env` file.

Mock mode is for local development: it needs the browser to reach the worker's port, and it has no real
authentication. Do not deploy it publicly.

## Security

- Sign-in through Supabase Auth (guest or email + password). Sessions are cookies managed by `@supabase/ssr`.
- `agent_runs` has RLS: owners only. Column grants stop a user from writing status, counters or results.
- Channels are private. A user can join and broadcast only on topics of runs they own.
- **Persistence is not granted to users.** No policy allows the `persistence` extension, so a browser cannot write
  to `realtime.messages`; the dashboard's "Send with persist: true" button shows the rejection.
- The service-role key and OpenAI key exist only in the worker. API input is validated with Zod; unknown fields are rejected.
- At most 3 active runs per user (database trigger).

## Known limits

- A run whose worker dies mid-way stays `running`; there is no automatic takeover. Reset the demo and start again.
- Replay is documented to return at most 100 messages per join and nothing past its TTL (72 hours at most); the app never asks for more than 100. Longer history needs a table.
- The publisher counters panel uses a separate, non-persisted channel; if that connection drops, counters catch up on the next update.
