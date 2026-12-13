# Live demo guide

About five minutes. Use a real Supabase project or the local stack so the badge reads
**Connected to Supabase Realtime** — in mock mode you are demonstrating a stand-in.

## Before you start

- `npm run dev` (or the deployed app + worker). Sign in as guest.
- Open the browser DevTools → Network → WS filter if you want to show the sockets themselves.
- Agent: **Simulated**. Speed: about 1.5 s/step. Persist on, TTL max, Replay limit 25.

## One-click version

Press **Guided demo**. It runs the steps below with captions, using the same controls you would click.

## Manual version

1. **Start agent.** Both panels show "WebSocket open · joined" and events arrive as LIVE on both sides.
   *Say:* same private channel, same publisher. The only difference is that the right viewer asked for replay when it joined.

2. **Disconnect both** after 3–4 events. Both panels show "WebSocket closed"; in DevTools both sockets are closed.
   The Publisher panel keeps counting.
   *Say:* the agent runs in a separate worker. It is still publishing; nobody is listening.

3. Wait for 5 or more events, then **Reconnect both.**
   - Left: red MISSED rows for the gap, then live events resume. The gap never fills.
   - Right: the gap fills at once with green REPLAYED rows, then live events resume.
   *Say:* those rows came from Supabase, not from this app. There is no events table and no history endpoint.

4. **Open the inspector.** Expand a REPLAYED entry: the raw message has `"meta": { "replayed": true, "id": … }`.
   Expand the Replay viewer's JOINING entry: the join carried `replay: { since, limit }`.
   Expand a publisher SENT entry: `persist: true`, followed by its acknowledgement.

5. **Recovery comparison.** One row per viewer, one cell per sequence number: blue live, green replayed, red missed.

## Further demonstrations

| Show | How | Expected |
|---|---|---|
| Late joiner | After the run finishes: **Join late with Replay**, then **Join late without Replay** | With: whole run arrives as replayed. Without: nothing. |
| Page reload | Reload mid-run | Both viewers start empty; only Replay rebuilds the run |
| TTL expiry | TTL **5s**, start, disconnect both for 10+ s, reconnect | Events published more than 5 s before the rejoin stay missed on both sides (rows say "expired"); newer ones still replay. Expiry is per message, not per outage |
| No persist | Switch **Persist** off while disconnected, wait, switch on, reconnect | Events sent without persist are missed by both; rows say "sent without persist" |
| Replay limit | Limit **3**, disconnect for 6+ events, reconnect | Only the newest 3 are replayed |
| Persistence authorization | **Send broadcast**, then **Send with persist: true** | First acknowledges `ok`; second is rejected — users may broadcast but not persist |
| Network failure | **Simulate network failure** | Sockets drop without a clean close; the SDK reconnects itself; Replay fills the gap |
| Real agent | Agent: **OpenAI** (needs `OPENAI_API_KEY`) | Steps follow the model's actual web searches |

## If something looks wrong

- **Run stays "queued"** — the worker is not running, or is in a different mode than the web app.
- **"Channel error"** then joined — a retry; the inspector shows the reason.
- **Guest sign-in fails** — enable Anonymous sign-ins in the project's Auth settings, or use email + password.
- **Replay viewer still has gaps** — check TTL, limit, and whether Persist was on when those events were sent. Each missed row states the reason.
