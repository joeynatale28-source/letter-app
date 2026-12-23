-- One small row per order or parcel, filled by the sync from the order mail itself.
create table if not exists public.mail_orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  order_no text not null default '',
  tracking text not null default '',
  carrier text not null default '',
  track_url text not null default '',
  status text not null default '',
  delayed boolean not null default false,
  eta date,
  eta_note text not null default '',
  product text not null default '',
  items int not null default 0,
  image_url text not null default '',
  merchant text not null default '',
  merchant_email text not null default '',
  platform text not null default '',
  message_ids uuid[] not null default '{}',
  source_id uuid,
  last_at timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists mail_orders_user on public.mail_orders (user_id, last_at desc);
alter table public.mail_orders enable row level security;
revoke all on public.mail_orders from anon, authenticated;
grant select on public.mail_orders to authenticated;
create policy mail_orders_own on public.mail_orders for select to authenticated using (user_id = (select auth.uid()));
alter table public.mail_messages add column if not exists order_checked boolean not null default false;
create policy mail_orders_no_oauth on public.mail_orders as restrictive for all to authenticated using ((select auth.jwt() ->> 'client_id') is null);
