-- Letter phase 3+: sending, drafts (yours and Muse's), scheduled send, rules, sender lists (block / allow / unsubscribed),
-- contacts, banner dismissals, triage fields, Muse (MCP) grants + audit, and adding events to Daylight.
-- Every table: RLS on, your rows only, and connected assistants (OAuth tokens) never read these directly.

alter table public.mail_messages
  add column if not exists list_unsub text,
  add column if not exists list_unsub_post boolean not null default false,
  add column if not exists category text,
  add column if not exists risk jsonb,
  add column if not exists triaged boolean not null default false;
create index if not exists mail_messages_untriaged on public.mail_messages (user_id) where not triaged;
create index if not exists mail_messages_from on public.mail_messages (user_id, lower(from_email));

-- Drafts: autosaved while you write, Muse's drafts (source = 'muse') wait for you, scheduled sends wait for send_at.
create table if not exists public.mail_drafts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  account_id uuid references public.mail_accounts(id) on delete set null,
  mode text not null default 'new' check (mode in ('new','reply','reply_all','forward')),
  ref_message_id uuid references public.mail_messages(id) on delete set null,
  to_addrs jsonb not null default '[]', cc_addrs jsonb not null default '[]', bcc_addrs jsonb not null default '[]',
  subject text not null default '', html text not null default '', text text not null default '',
  attachments jsonb not null default '[]',
  source text not null default 'you' check (source in ('you','muse')),
  source_name text,
  status text not null default 'draft' check (status in ('draft','scheduled','sending','sent','failed')),
  send_at timestamptz, sent_at timestamptz, error text, sent_provider_id text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists mail_drafts_user on public.mail_drafts (user_id, updated_at desc);
create index if not exists mail_drafts_due on public.mail_drafts (send_at) where status = 'scheduled';

create table if not exists public.mail_rules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null default '',
  match jsonb not null default '{}',     -- { from, subject, to } (contains, case-insensitive); from may be @domain
  actions jsonb not null default '{}',   -- { label, archive, read, spam, star }
  enabled boolean not null default true,
  created_by text not null default 'you',
  hits integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists mail_rules_user on public.mail_rules (user_id);

create table if not exists public.mail_senders (
  user_id uuid not null references auth.users(id) on delete cascade,
  address text not null,                 -- lower-case email, or @domain
  kind text not null check (kind in ('block','allow','unsubscribed')),
  name text, note text, rule_id uuid references public.mail_rules(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (user_id, address, kind)
);

create table if not exists public.mail_contacts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  email text not null,
  name text,                             -- the display name the provider sent
  custom_name text,                      -- your edit, wins over name
  merged_into uuid references public.mail_contacts(id) on delete set null,
  messages integer not null default 0,
  last_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, email)
);

create table if not exists public.mail_dismissals (
  user_id uuid not null references auth.users(id) on delete cascade,
  message_id uuid not null references public.mail_messages(id) on delete cascade,
  kind text not null,
  answer text not null default 'no',
  created_at timestamptz not null default now(),
  primary key (user_id, message_id, kind)
);

create table if not exists public.mail_mcp_grants (
  user_id uuid not null references auth.users(id) on delete cascade,
  client_id text not null,
  client_name text,
  can_read boolean not null default true,
  can_write boolean not null default false,
  can_delete boolean not null default false,
  can_triage boolean, can_draft boolean, can_organize boolean,   -- null = follow can_write
  granted_at timestamptz not null default now(),
  revoked_at timestamptz, last_used_at timestamptz,
  primary key (user_id, client_id)
);

create table if not exists public.mail_mcp_audit (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  client_id text, client_name text,
  tool text not null, target text, result text,
  undo jsonb, undone_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists mail_mcp_audit_user on public.mail_mcp_audit (user_id, created_at desc);

do $$ declare t text; begin
  foreach t in array array['mail_drafts','mail_rules','mail_senders','mail_contacts','mail_dismissals','mail_mcp_grants','mail_mcp_audit'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_no_oauth', t);
    execute format('create policy %I on public.%I as restrictive for all to authenticated using ((select auth.jwt() ->> ''client_id'') is null) with check ((select auth.jwt() ->> ''client_id'') is null)', t || '_no_oauth', t);
    execute format('drop policy if exists %I on public.%I', t || '_own', t);
    execute format('create policy %I on public.%I for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', t || '_own', t);
  end loop;
end $$;
-- The audit log is written by the server only; you can read it and mark an entry undone.
drop policy if exists mail_mcp_audit_own on public.mail_mcp_audit;
create policy mail_mcp_audit_own_select on public.mail_mcp_audit for select to authenticated using (user_id = (select auth.uid()));
create policy mail_mcp_audit_own_update on public.mail_mcp_audit for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Add an event to Daylight from an email: the same event builder and the same revision bump as Daylight's own MCP
-- create_event, written into your own workspace. Runs as you (auth.uid()), from Letter or from Letter's MCP server.
create or replace function public.mail_add_daylight_event(p_args jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  actor uuid := (select auth.uid());
  ws jsonb; rev bigint; cals jsonb; evs jsonb; cal text; tz text; next_id bigint; item jsonb;
begin
  if actor is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  select w.payload, w.revision into ws, rev from public.workspace_snapshots w where w.user_id = actor for update;
  if not found then raise exception 'Open Daylight once first, then try again' using errcode = '22023'; end if;
  cals := coalesce(ws->'calendars', '[]'); evs := coalesce(ws->'events', '[]');
  tz := coalesce(nullif(btrim(p_args->>'timezone'), ''), nullif(ws->'settings'->>'mcpTimezone', ''), 'America/New_York');
  if not public.mcp_valid_tz(tz) then tz := 'America/New_York'; end if;
  cal := nullif(p_args->>'calendar_id', '');
  if cal is null then cal := nullif(ws->'settings'->>'defaultCalendarId', ''); end if;
  if cal is null or not exists (select 1 from jsonb_array_elements(cals) c where c->>'id' = cal and not coalesce((c->>'subscribed')::boolean, false) and not coalesce((c->>'builtin')::boolean, false)) then
    select c->>'id' into cal from jsonb_array_elements(cals) c where not coalesce((c->>'subscribed')::boolean, false) and not coalesce((c->>'builtin')::boolean, false) and not coalesce((c->>'hidden')::boolean, false) limit 1;
  end if;
  if cal is null then raise exception 'Daylight has no calendar you can add to' using errcode = '22023'; end if;
  select greatest(100, coalesce(max((e->>'id')::bigint), 0)) + 1 into next_id from jsonb_array_elements(evs) e where (e->>'id') ~ '^[0-9]{1,14}$';
  item := public.mcp_build_event(p_args - 'calendar_id' - 'timezone', next_id, cal, tz);
  update public.workspace_snapshots set payload = jsonb_set(ws, '{events}', evs || jsonb_build_array(item)), revision = rev + 1, updated_at = now() where user_id = actor;
  return item || jsonb_build_object('calendar_name', (select c->>'name' from jsonb_array_elements(cals) c where c->>'id' = cal limit 1));
end $$;
revoke all on function public.mail_add_daylight_event(jsonb) from public, anon;
grant execute on function public.mail_add_daylight_event(jsonb) to authenticated;

-- Daylight calendars you can add to (for the event preview's calendar picker).
create or replace function public.mail_daylight_calendars()
returns jsonb language sql security definer set search_path to '' stable as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', c->>'id', 'name', c->>'name', 'color', c->>'color', 'default', (c->>'id') = (w.payload->'settings'->>'defaultCalendarId'))), '[]')
  from public.workspace_snapshots w, jsonb_array_elements(coalesce(w.payload->'calendars', '[]')) c
  where w.user_id = (select auth.uid()) and not coalesce((c->>'subscribed')::boolean, false) and not coalesce((c->>'builtin')::boolean, false)
$$;
revoke all on function public.mail_daylight_calendars() from public, anon;
grant execute on function public.mail_daylight_calendars() to authenticated;
