-- Mail older than Letter's 60-day copy arrives only through "Search older mail". It is marked so the mailboxes never show it.
alter table public.mail_messages add column if not exists older boolean not null default false;
