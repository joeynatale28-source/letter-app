-- Ship date and the delivery town, read from the order mail with the rest.
alter table public.mail_orders add column if not exists shipped_at timestamptz;
alter table public.mail_orders add column if not exists ship_to text not null default '';
