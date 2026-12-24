-- A short fingerprint of each sender's logo, so the browser can tell that one changed without downloading the picture.
-- Additive only: nothing existing is changed or removed.
alter table public.mail_domains add column if not exists logo_key text generated always as (md5(logo)) stored;
