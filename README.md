# Letter

Every inbox in one place. Letter is a unified mail client for Gmail, Outlook and any other (IMAP) accounts, part of the same family as Daylight (calendar), Shelf (drive) and Recall. It uses the shared Supabase "main" project, the shared `account_profiles` profile, and `mail_*` tables with row-level security.

Static site, no build step. Deployed on Cloudflare Pages (build command: none, output directory: `/`).

## Layout

- `index.html`, `config.js` (public Supabase URL and publishable key only), `css/`, `js/`, `assets/`, `vendor/`
- `privacy/`, `terms/`: pages linked from the Google OAuth consent screen
- `supabase/migrations/`: `mail_*` schema
- `supabase/functions/mail/`: the one Edge Function: `/oauth/start`, `/oauth/callback`, `/api`, `/cron`

## Server secrets (Supabase Edge Function secrets, never in this repo)

| Name | What |
| --- | --- |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google Cloud OAuth client (Web application) |
| `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` | Entra app registration, multitenant + personal accounts |
| `MAIL_TOKEN_KEY` | 32 random bytes, base64 or base64url (any other random string of 32+ characters is hashed into a key). Encrypts provider tokens at rest (AES-256-GCM) |
| `LASTSCANNED_API_KEY` | Optional. LastScanned API key for live delivery status (3 lookups a day on the free plan). Without it order cards follow the emails alone |
| `LETTER_APP_ORIGINS` | Optional, comma-separated extra app origins allowed as OAuth return targets |

OAuth redirect URI for both providers: `https://pqnhcxtbaadzchtfufit.supabase.co/functions/v1/mail/oauth/callback`

The scheduled sync (pg_cron, every 2 minutes) authenticates with a secret generated inside the database and kept in Vault (`mail_cron_secret`), so it needs no setup.

The Google consent screen must be External and **In production**. A Testing app gets refresh tokens that expire after 7 days, and the callback refuses them.

## Local preview

`npx http-server -p 8123 -s -c-1 .` then open `http://localhost:8123/?demo` for fixture data (no network, `.example` addresses).

Release: `node release.mjs` stamps cache-busting versions in `index.html`.
