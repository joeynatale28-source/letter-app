-- Contacts: favorites, VIPs, groups and removal from the list.
alter table public.mail_contacts add column if not exists favorite boolean not null default false;
alter table public.mail_contacts add column if not exists vip boolean not null default false;
alter table public.mail_contacts add column if not exists groups text[] not null default '{}';
alter table public.mail_contacts add column if not exists hidden boolean not null default false;
