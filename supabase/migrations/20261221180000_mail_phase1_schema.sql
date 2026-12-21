-- Letter, phase 1: mail accounts, synced messages, bodies, labels, settings, sync log.
-- Every object is named mail_*. RLS is on for every table. A signed-in user sees only their own rows.
-- OAuth (MCP) tokens can't read or write these tables directly (restrictive *_no_oauth policies); the MCP goes through
-- mail_mcp_tool(), added in phase 4, which re-checks the grant.
-- Provider tokens live in mail_account_tokens, encrypted by the `mail` Edge Function (AES-256-GCM, key MAIL_TOKEN_KEY),
-- and no browser role can read that table at all.

create table public.mail_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  provider text not null check (provider in ('gmail', 'outlook')),
  email text not null,
  display_name text,
  label text,
  color text not null default '#4C8DFF' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  position int not null default 0,
  -- active: syncing. reauth: the provider refused our token, Joey has to sign in again. error: sync failing for another reason.
  status text not null default 'active' check (status in ('active', 'reauth', 'error')),
  status_detail text,
  account_kind text,                         -- outlook: personal | work ; gmail: consumer | workspace
  provider_user_id text,
  scopes text[] not null default '{}',
  sync_state jsonb not null default '{}'::jsonb,  -- gmail: {historyId, backfill}, outlook: {folders: {inbox: {link}}}
  last_sync_at timestamptz,
  last_sync_ok_at timestamptz,
  last_error text,
  signature_html text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, provider, email)
);

create table public.mail_account_tokens (
  account_id uuid primary key references public.mail_accounts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  refresh_enc text not null,
  access_enc text,
  access_expires_at timestamptz,
  refresh_expires_at timestamptz,            -- set only when the provider says the refresh token is time-limited
  updated_at timestamptz not null default now()
);

create table public.mail_oauth_states (
  state text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null check (provider in ('gmail', 'outlook')),
  verifier text not null,
  return_to text not null,
  account_id uuid,                           -- reconnecting this account
  login_hint text,
  created_at timestamptz not null default now()
);

create table public.mail_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  account_id uuid not null references public.mail_accounts(id) on delete cascade,
  provider_id text not null,
  thread_key text not null,
  internet_id text,
  in_reply_to text,
  refs text,
  folder text not null default 'inbox' check (folder in ('inbox', 'sent', 'drafts', 'archive', 'trash', 'spam')),
  labels text[] not null default '{}',
  subject text not null default '',
  from_name text not null default '',
  from_email text not null default '',
  to_addrs jsonb not null default '[]'::jsonb,
  cc_addrs jsonb not null default '[]'::jsonb,
  reply_to jsonb not null default '[]'::jsonb,
  snippet text not null default '',
  received_at timestamptz not null default now(),
  is_read boolean not null default false,
  is_starred boolean not null default false,
  is_important boolean not null default false,
  has_attachments boolean not null default false,
  attachments jsonb not null default '[]'::jsonb,
  is_invite boolean not null default false,
  snoozed_until timestamptz,
  synced_at timestamptz not null default now(),
  search tsvector generated always as (
    setweight(to_tsvector('simple', coalesce(subject, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(from_name, '') || ' ' || coalesce(from_email, '')), 'B') ||
    setweight(to_tsvector('simple', coalesce(snippet, '')), 'C')) stored,
  unique (account_id, provider_id)
);
create index mail_messages_list_idx on public.mail_messages (user_id, folder, received_at desc);
create index mail_messages_thread_idx on public.mail_messages (account_id, thread_key, received_at);
create index mail_messages_search_idx on public.mail_messages using gin (search);
create index mail_messages_snooze_idx on public.mail_messages (snoozed_until) where snoozed_until is not null;

create table public.mail_bodies (
  message_id uuid primary key references public.mail_messages(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  html text,
  text text,
  fetched_at timestamptz not null default now()
);

create table public.mail_labels (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  account_id uuid not null references public.mail_accounts(id) on delete cascade,
  provider_id text not null,
  name text not null,
  color text,
  kind text not null default 'user' check (kind in ('user', 'system')),
  unique (account_id, provider_id)
);

create table public.mail_settings (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  prefs jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table public.mail_sync_runs (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  account_id uuid not null references public.mail_accounts(id) on delete cascade,
  trigger text not null default 'cron',
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  ok boolean,
  added int not null default 0,
  changed int not null default 0,
  removed int not null default 0,
  error text
);
create index mail_sync_runs_account_idx on public.mail_sync_runs (account_id, started_at desc);

-- ---------- RLS ----------
alter table public.mail_accounts enable row level security;
alter table public.mail_account_tokens enable row level security;
alter table public.mail_oauth_states enable row level security;
alter table public.mail_messages enable row level security;
alter table public.mail_bodies enable row level security;
alter table public.mail_labels enable row level security;
alter table public.mail_settings enable row level security;
alter table public.mail_sync_runs enable row level security;

-- Tokens and OAuth states: no policy at all, and no grants. Only the Edge Function (service role) touches them.
revoke all on public.mail_account_tokens, public.mail_oauth_states from anon, authenticated;

create policy mail_accounts_own_select on public.mail_accounts for select to authenticated using (user_id = (select auth.uid()));
create policy mail_accounts_own_update on public.mail_accounts for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy mail_messages_own_select on public.mail_messages for select to authenticated using (user_id = (select auth.uid()));
create policy mail_messages_own_update on public.mail_messages for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy mail_bodies_own_select on public.mail_bodies for select to authenticated using (user_id = (select auth.uid()));
create policy mail_labels_own_select on public.mail_labels for select to authenticated using (user_id = (select auth.uid()));
create policy mail_settings_own on public.mail_settings for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy mail_sync_runs_own_select on public.mail_sync_runs for select to authenticated using (user_id = (select auth.uid()));

-- OAuth (MCP) access tokens never reach the tables directly.
create policy mail_accounts_no_oauth on public.mail_accounts as restrictive for all to authenticated using ((select auth.jwt() ->> 'client_id') is null) with check ((select auth.jwt() ->> 'client_id') is null);
create policy mail_messages_no_oauth on public.mail_messages as restrictive for all to authenticated using ((select auth.jwt() ->> 'client_id') is null) with check ((select auth.jwt() ->> 'client_id') is null);
create policy mail_bodies_no_oauth on public.mail_bodies as restrictive for all to authenticated using ((select auth.jwt() ->> 'client_id') is null);
create policy mail_labels_no_oauth on public.mail_labels as restrictive for all to authenticated using ((select auth.jwt() ->> 'client_id') is null);
create policy mail_settings_no_oauth on public.mail_settings as restrictive for all to authenticated using ((select auth.jwt() ->> 'client_id') is null) with check ((select auth.jwt() ->> 'client_id') is null);
create policy mail_sync_runs_no_oauth on public.mail_sync_runs as restrictive for all to authenticated using ((select auth.jwt() ->> 'client_id') is null);

revoke all on public.mail_accounts, public.mail_messages, public.mail_bodies, public.mail_labels, public.mail_settings, public.mail_sync_runs from anon;
revoke all on public.mail_accounts, public.mail_messages, public.mail_bodies, public.mail_labels, public.mail_settings, public.mail_sync_runs from authenticated;
grant select on public.mail_accounts, public.mail_messages, public.mail_bodies, public.mail_labels, public.mail_sync_runs to authenticated;
grant select, insert, update on public.mail_settings to authenticated;
-- The browser may change only how an account looks and its signature, and snooze a message (Letter-side only).
-- Everything that must reach Gmail or Outlook (read, star, archive, trash, labels, send) goes through the Edge Function.
grant update (label, color, position, signature_html) on public.mail_accounts to authenticated;
grant update (snoozed_until) on public.mail_messages to authenticated;

-- ---------- Housekeeping ----------
create or replace function public.mail_touch_updated_at() returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;
create trigger mail_accounts_touch before update on public.mail_accounts for each row execute function public.mail_touch_updated_at();
create trigger mail_settings_touch before update on public.mail_settings for each row execute function public.mail_touch_updated_at();

-- Live updates in the open app (new mail, read state, account status).
alter publication supabase_realtime add table public.mail_messages, public.mail_accounts;
