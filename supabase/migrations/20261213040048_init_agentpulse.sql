-- AgentPulse schema.
-- Agent run metadata and final results live in public.agent_runs.
-- Execution events are NOT stored in any application table: they exist only as
-- Realtime Broadcast messages, persisted by Realtime itself in realtime.messages
-- when the publisher sets `persist`.

create table public.agent_runs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  task text not null check (char_length(task) between 3 and 500),
  mode text not null default 'simulated' check (mode in ('simulated', 'openai')),
  status text not null default 'queued'
    check (status in ('queued', 'running', 'completed', 'failed', 'cancelled')),
  step_interval_ms integer not null default 2000 check (step_interval_ms between 250 and 15000),
  persist boolean not null default true,
  ttl_seconds integer check (ttl_seconds between 1 and 259200),
  stop_requested boolean not null default false,
  total_steps integer,
  events_published integer not null default 0,
  events_persisted integer not null default 0,
  persist_failures integer not null default 0,
  final_report text,
  sources jsonb not null default '[]'::jsonb,
  error text,
  worker_id text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  heartbeat_at timestamptz
);

comment on table public.agent_runs is
  'Agent run metadata and final results. Execution events are never stored here.';

create index agent_runs_owner_created_idx on public.agent_runs (owner_id, created_at desc);
create index agent_runs_queue_idx on public.agent_runs (created_at) where status = 'queued';

alter table public.agent_runs enable row level security;

-- Column-level privileges: a signed-in user can create a run and tune the demo
-- knobs, but only the worker (service role) can write status, counters and results.
revoke all on public.agent_runs from anon, authenticated;
grant select, delete on public.agent_runs to authenticated;
grant insert (task, mode, step_interval_ms, persist, ttl_seconds) on public.agent_runs to authenticated;
grant update (step_interval_ms, persist, ttl_seconds, stop_requested) on public.agent_runs to authenticated;
grant all on public.agent_runs to service_role;

create policy "owners read their runs"
on public.agent_runs for select to authenticated
using ((select auth.uid()) = owner_id);

create policy "owners create their runs"
on public.agent_runs for insert to authenticated
with check ((select auth.uid()) = owner_id);

create policy "owners tune their runs"
on public.agent_runs for update to authenticated
using ((select auth.uid()) = owner_id)
with check ((select auth.uid()) = owner_id);

create policy "owners delete their runs"
on public.agent_runs for delete to authenticated
using ((select auth.uid()) = owner_id);

-- Cap concurrent runs per user so one account cannot flood the worker.
create function public.enforce_active_run_limit()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  active_runs integer;
begin
  select count(*) into active_runs
  from public.agent_runs
  where owner_id = new.owner_id and status in ('queued', 'running');

  if active_runs >= 3 then
    raise exception 'active run limit reached' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

revoke execute on function public.enforce_active_run_limit() from public, anon, authenticated;

create trigger agent_runs_active_limit
before insert on public.agent_runs
for each row execute function public.enforce_active_run_limit();

-- Realtime Authorization -----------------------------------------------------
-- Topics: agent-run:<run id>            execution events (persisted by the worker)
--         agent-run:<run id>:telemetry  publisher counters (never persisted)
-- The function is SECURITY INVOKER, so the lookup is itself filtered by the
-- agent_runs RLS policies of the user joining the channel.
create function public.owns_agent_run_topic(topic text)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists (
    select 1
    from public.agent_runs r
    where r.owner_id = (select auth.uid())
      and topic in ('agent-run:' || r.id::text, 'agent-run:' || r.id::text || ':telemetry')
  );
$$;

revoke execute on function public.owns_agent_run_topic(text) from public, anon;
grant execute on function public.owns_agent_run_topic(text) to authenticated;

-- Join + receive (live and replayed) Broadcast on a run the user owns.
create policy "run owners can join and replay their run channels"
on realtime.messages for select to authenticated
using (
  realtime.messages.extension = 'broadcast'
  and public.owns_agent_run_topic((select realtime.topic()))
);

-- Broadcast authorization: owners may SEND on their run's event topic.
-- Persistence authorization: deliberately NOT granted. The `persistence`
-- extension is absent from this policy, so a browser cannot write rows into
-- realtime.messages; only the worker (service role, bypasses RLS) can persist.
create policy "run owners can broadcast but not persist"
on realtime.messages for insert to authenticated
with check (
  realtime.messages.extension = 'broadcast'
  and (select realtime.topic()) not like '%:telemetry'
  and public.owns_agent_run_topic((select realtime.topic()))
);
