-- A connection can be limited to some accounts, and can end by itself.
alter table public.mail_mcp_grants add column if not exists accounts uuid[];        -- null: every connected account
alter table public.mail_mcp_grants add column if not exists expires_at timestamptz; -- null: until revoked
