# Realtime Replay, explained

## The problem

Broadcast is fire-and-forget: Realtime delivers a message to whoever is subscribed at that instant. A client whose
WebSocket is closed — tunnel, laptop lid, page reload, deploy — never sees it. For anything that streams progress
(agents, jobs, collaborative cursors) the usual fix was to also write every event to a table and fetch history on
reconnect, then merge and deduplicate both sources.

## What Replay does

Realtime can keep Broadcast messages and hand them to a subscriber when it joins.

**Publish** — opt in per message:

```ts
await channel.send({
  type: 'broadcast',
  event: 'agent_step',
  payload,
  persist: true,          // keep for the maximum, 72 hours
  // persist: { ttl: 60 } // or keep for 60 seconds (1 – 259200)
})
```

**Subscribe** — ask for what you missed when joining a private channel:

```ts
const channel = supabase.channel(`agent-run:${id}`, {
  config: {
    private: true,
    broadcast: { replay: { since: lastSeenMs, limit: 25 } },
  },
})

channel.on('broadcast', { event: 'agent_step' }, (message) => {
  if (message.meta?.replayed) {
    // recovered by Realtime
  }
})
```

Realtime sends the stored messages newer than `since`, oldest first, then continues with live delivery on the same
subscription. Replayed messages carry `meta.replayed: true` and the stored message id in `meta.id`.

## Rules that matter

| Rule | Detail |
|---|---|
| Private channels only | Replay requires `private: true` and Realtime Authorization policies |
| `since` | Unix time in **milliseconds** |
| `limit` | Documented as 1–100, default 25. When more match, the newest are returned. AgentPulse clamps to 100 itself: the local Realtime image (v2.190.3) accepted `limit: 101` and replayed 101 messages, so do not rely on the server to enforce the maximum |
| TTL | `persist: true` = 72 h; `persist: { ttl }` in **seconds**, 1–259200. Past its TTL a message is no longer replayed |
| Opt-in per message | A message sent without `persist` is never stored |
| Authorization | Persisting needs an RLS policy that allows the `persistence` extension on `realtime.messages`; a broadcast-only policy is not enough |
| Acknowledgement | With `ack: true`, `send()` resolves after Realtime accepted (and, with `persist`, stored) the message, or returns the error |
| Client version | `@supabase/supabase-js` 2.119 or newer |

## What GA means here

Replay shipped as a public alpha; at Launch Week 16 it became generally available. For this app the relevant parts
are the client API above (`persist` on send, `replay` on join, `meta.replayed` on delivery), per-message TTL, and
persistence as its own authorization extension. Check the
[Broadcast guide](https://supabase.com/docs/guides/realtime/broadcast) for current limits before relying on a number in this file.

## How AgentPulse uses it

- The worker publishes every agent step with `persist` (or `{ ttl }`) and `ack: true`, using the service role.
- Users are allowed to read and broadcast on their run's channel, but not to persist.
- The Replay viewer keeps the publisher timestamp of its newest event. On every (re)join it sends
  `replay: { since: thatTimestamp − 1.5 s, limit }`.
- Because of the overlap, and because a message can arrive both replayed and live around the moment of joining,
  every event has an application `id` and viewers drop repeats.
- Every event has a gapless `seq`, so a viewer can tell exactly which events it does not have — which is how the
  dashboard shows the standard viewer's gap, and any gap Replay could not fill (expired, over the limit, or never persisted).

## When Replay is not enough

Replay covers reconnects and late joins inside a bounded window: at most 100 messages per join and 72 hours. For an
audit trail, search, or history older than that, store events in your own table as well. AgentPulse deliberately
does not, to show how far Replay alone goes.
