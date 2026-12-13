# Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[Dashboard]
    V1[Standard viewer<br/>own WebSocket]
    V2[Replay viewer<br/>own WebSocket]
    C[Control socket<br/>publisher counters]
  end
  subgraph Next["Next.js server (Vercel)"]
    API["/api/runs, /api/config"]
  end
  subgraph Supabase
    AUTH[Auth]
    PG[(Postgres<br/>agent_runs + RLS)]
    RT[Realtime<br/>Broadcast + Replay]
    MSG[(realtime.messages<br/>managed by Realtime)]
  end
  subgraph Worker["Agent worker (Railway)"]
    RUN[Runner]
    AG[Simulated / OpenAI agent]
    PUB[Publisher]
  end
  OAI[OpenAI Responses API]

  UI -->|create / stop / tune run| API
  API -->|user session, RLS| PG
  UI --> AUTH
  RUN -->|claim queued run, service role| PG
  RUN --> AG
  AG -.->|OpenAI mode| OAI
  AG --> PUB
  PUB -->|"send(persist, ack)"| RT
  RT --> MSG
  RT -->|live| V1
  RT -->|live + replayed| V2
  PUB -->|counters, not persisted| RT
  RT --> C
```

## Processes

| Process | Runs | Credentials |
|---|---|---|
| Browser | dashboard, one WebSocket per viewer | publishable key + the user's session |
| Next.js server | run API, public config | publishable key + the user's cookie session (RLS applies) |
| Worker | agents and publishing | service-role key, OpenAI key |

The worker is the only writer of agent events. It does not know whether anyone is watching: it claims a `queued` row,
runs the agent, and broadcasts each step. That is why closing the viewers' sockets cannot affect the run.

## Data

**Postgres** holds one table, `agent_runs`: the task, settings (step interval, persist, TTL), status, counters, the
final report and its sources. It never holds execution events.

**Realtime** carries the events. When the worker sends with `persist`, Realtime stores the message in its own
`realtime.messages` table and can replay it to private-channel subscribers that ask. AgentPulse neither reads nor
writes that table directly.

### Channels

| Topic | Content | Persisted | Who can send |
|---|---|---|---|
| `agent-run:<id>` | `agent_step` events | by the worker, per run settings | worker; the owner may broadcast (never persist) |
| `agent-run:<id>:telemetry` | publisher counters and a manifest of sequence numbers (no event content) | never | worker only |

### Event

```ts
{
  id: string          // application id — deduplication key
  runId: string
  seq: number         // 1-based, gapless — gap detection
  type: 'agent.initialized' | 'task.received' | 'search.started' | 'sources.retrieved'
      | 'tool.completed' | 'data.analyzed' | 'report.generated' | 'task.completed' | ...
  title: string
  detail?: string
  ts: number          // publisher clock, ms — replay cursor
  totalSteps: number | null
  final: boolean
  persist: { requested: boolean, ttl: number | null }
}
```

## Viewers (`src/lib/realtime/viewer.ts`)

Each viewer owns a `RealtimeClient`, so each has its own WebSocket. The transport is wrapped
(`instrumented-socket.ts`) only to observe it and to break it on demand:

- **Disconnect** calls `client.disconnect()` — the socket closes (visible in the browser's Network tab).
- **Simulate network failure** closes the socket uncleanly and refuses new sockets for a few seconds; the SDK's own
  backoff reconnects.

Both viewers join with `private: true`. The Replay viewer adds:

```ts
broadcast: { replay: { since, limit } }
```

`since` is the publisher timestamp of the newest event the viewer holds, minus a 1.5 s overlap (clocks and in-flight
messages); on first join it is the run's creation time. The overlap means a few already-seen events are replayed
again — they are dropped by `id` and counted as "duplicates discarded".

A message is classified as replayed **only** when Realtime delivers it with `meta.replayed === true`.

### Counting (`src/lib/shared/stats.ts`)

| Metric | Source |
|---|---|
| Received live / Replayed | this viewer's socket, split by `meta.replayed` |
| Duplicates discarded | deliveries whose `id` was already seen |
| Missed | sequence numbers `1..published` this viewer does not hold |
| Recovery % | replayed ÷ (replayed + missed) |
| Published | the publisher, via the telemetry channel |

Publisher numbers and viewer numbers come from different connections on purpose; neither is derived from the other.

## Worker (`worker/`)

- `worker.ts` — polls for queued runs, claims one with a conditional update (`status = 'queued'`), runs up to
  `WORKER_MAX_CONCURRENT_RUNS` at once, serves `/health`.
- `runner.ts` — drives an agent, paces steps, re-reads run settings (speed, persist, TTL, stop) between steps.
- `publisher.ts` — `channel.send({ type: 'broadcast', event, payload, persist })` with `ack: true`; records each acknowledgement.
- `agents/simulated.ts` — 14 fixed steps and a canned report.
- `agents/openai.ts` — streams a Responses API call with the `web_search` tool and maps stream events to steps.
- `mock/` — mock mode only: an in-memory Realtime-protocol server and run API.

## Security model

See `supabase/migrations/`. In short:

1. `agent_runs`: RLS owner policies; column-level grants so users can set only task and demo settings.
2. `realtime.messages` SELECT policy: join/receive (live and replayed) only on topics of runs you own.
3. `realtime.messages` INSERT policy: broadcast only, only on your run's event topic. The `persistence`
   extension is not granted to any user role.
4. The worker uses the service role and bypasses RLS; the key never leaves the worker.

## Mock mode

Selected automatically when Supabase credentials are absent. The browser connects to the worker's mock server using
the same SDK and the same viewer code. It mirrors private-channel authorization, `persist`/TTL, `replay`, `meta`,
and persistence rejection closely enough to develop the UI — but it is our code, so it is not evidence of how
Supabase behaves. The UI, logs and test names all say "mock".
