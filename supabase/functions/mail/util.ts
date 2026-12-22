// Shared helpers for the `mail` Edge Function: configuration, token encryption, HTTP, address parsing.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'

// ---------- Configuration ----------
// Every secret lives in Supabase → Edge Functions → Secrets. Nothing here is ever sent to the browser except the
// *names* of missing variables, so the app can say exactly which one to add.
export const REQUIRED = {
  core: ['MAIL_TOKEN_KEY'],
  gmail: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
  outlook: ['MICROSOFT_CLIENT_ID', 'MICROSOFT_CLIENT_SECRET'],
  cron: ['MAIL_CRON_SECRET'],
} as const
export const env = (k: string) => (Deno.env.get(k) || '').trim()
export const missing = (group: keyof typeof REQUIRED) => REQUIRED[group].filter((k) => !env(k))
export class ConfigError extends Error {
  missing: string[]
  constructor(missing: string[]) { super('Missing server configuration: ' + missing.join(', ')); this.missing = missing }
}
export function need(...groups: (keyof typeof REQUIRED)[]) {
  const m = groups.flatMap((g) => missing(g))
  if (m.length) throw new ConfigError(m)
}

export const SB_URL = env('SUPABASE_URL')
export const FN_URL = SB_URL + '/functions/v1/mail'
export const REDIRECT_URI = FN_URL + '/oauth/callback'
export function admin(): SupabaseClient {
  return createClient(SB_URL, env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false, autoRefreshToken: false } })
}

// ---------- Token encryption (AES-256-GCM) ----------
// MAIL_TOKEN_KEY: 32 random bytes as base64 or base64url (openssl rand -base64 32). Any other long random string
// (hex, a password manager's 64-character value) is accepted too and turned into a 256-bit key with SHA-256.
// Stored values look like v1:<iv b64>:<ciphertext b64>.
let keyP: Promise<CryptoKey> | null = null
function keyBytes(v: string): Uint8Array<ArrayBuffer> | null {
  try { const t = v.replace(/-/g, '+').replace(/_/g, '/'); const b = Uint8Array.from(atob(t + '='.repeat((4 - (t.length % 4)) % 4)), (c) => c.charCodeAt(0)); return b.length === 32 ? b : null } catch { return null }
}
function key() {
  if (!keyP) {
    const v = env('MAIL_TOKEN_KEY')
    if (v.length < 32) throw new Error('MAIL_TOKEN_KEY is too short: use 32 random bytes, base64 (openssl rand -base64 32)')
    const direct = keyBytes(v)
    keyP = (direct ? Promise.resolve(direct) : crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)).then((d) => new Uint8Array(d)))
      .then((raw: Uint8Array<ArrayBuffer>) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']))
  }
  return keyP
}
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u))
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
export async function seal(plain: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(), new TextEncoder().encode(plain)))
  return `v1:${b64(iv)}:${b64(ct)}`
}
export async function open(sealed: string) {
  const [v, iv, ct] = String(sealed || '').split(':')
  if (v !== 'v1' || !iv || !ct) throw new Error('Unreadable stored token')
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await key(), unb64(ct))
  return new TextDecoder().decode(pt)
}

// ---------- Random, PKCE ----------
export const randomToken = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)))
export function b64url(u: Uint8Array) { return b64(u).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') }
export async function pkceChallenge(verifier: string) {
  return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
}
export function fromB64url(s: string) {
  const t = s.replace(/-/g, '+').replace(/_/g, '/'); return unb64(t + '='.repeat((4 - (t.length % 4)) % 4))
}

// ---------- HTTP ----------
export const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-max-age': '86400',
}
export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })
export class HttpError extends Error {
  status: number; code: string; detail: unknown
  constructor(status: number, code: string, message: string, detail?: unknown) { super(message); this.status = status; this.code = code; this.detail = detail }
}
// A provider call that failed. `auth` means the provider refused our token: the account needs Joey to sign in again.
export class ProviderError extends Error {
  status: number; auth: boolean; body: string
  constructor(status: number, body: string, auth = false) { super(`Provider error ${status}: ${body.slice(0, 300)}`); this.status = status; this.body = body; this.auth = auth }
}
export async function fetchJson(url: string, init: RequestInit = {}, tries = 3): Promise<any> {
  const read = !init.method || init.method === 'GET'
  const wait = (s: number) => new Promise((res) => setTimeout(res, Math.min(s, 8) * 1000))
  for (let i = 0; ; i++) {
    let r: Response, text: string
    // A read that hangs or drops is tried again. Writes are not: they may already have happened.
    try { r = await fetch(url, read ? { ...init, signal: AbortSignal.timeout(20_000) } : init); if (r.status === 204) return null; text = await r.text() }
    catch (e) { if (read && i < tries - 1) { await wait((i + 1) * 1.5); continue } throw e }
    if (r.ok) return text ? JSON.parse(text) : null
    // Throttled (Gmail also says this with 403) or a provider hiccup: wait and retry (Retry-After when given).
    const throttled = r.status === 429 || (r.status === 403 && /rateLimitExceeded|userRateLimitExceeded|Quota exceeded/i.test(text))
    if ((throttled || r.status >= 500) && i < tries - 1) { await wait(Number(r.headers.get('retry-after')) || (i + 1) * (throttled ? 4 : 1.5)); continue }
    throw new ProviderError(r.status, text, r.status === 401)
  }
}

// ---------- Where the browser may be sent back to ----------
// Letter's own addresses: the custom domain, the Cloudflare Pages address (and its preview builds), and localhost.
// LETTER_APP_ORIGINS (optional, comma separated) adds more, e.g. another pages.dev name.
export function allowedReturn(u: string) {
  let url: URL; try { url = new URL(u) } catch { return false }
  const extra = env('LETTER_APP_ORIGINS').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean)
  if (extra.includes(url.origin)) return true
  if (url.origin === 'https://mail.joeynatale.com') return true
  if (url.protocol === 'https:' && /^([a-z0-9-]+\.)?letter(-app)?\.pages\.dev$/i.test(url.hostname)) return true
  if (url.protocol === 'http:' && /^(localhost|127\.0\.0\.1)$/.test(url.hostname)) return true
  return false
}

// ---------- Addresses ----------
export type Addr = { name: string; email: string }
// Splits an RFC 5322 address list ("A <a@x>, \"B, Jr\" <b@y>, c@z") into {name, email}.
export function parseAddrs(v: string | null | undefined): Addr[] {
  if (!v) return []
  const out: Addr[] = []; let cur = '', q = false, ang = 0
  const push = () => { const s = cur.trim(); cur = ''; if (!s) return; const m = s.match(/^(.*?)<([^>]+)>\s*$/); if (m) out.push({ name: m[1].trim().replace(/^"|"$/g, '').replace(/\\"/g, '"'), email: m[2].trim().toLowerCase() }); else if (s.includes('@')) out.push({ name: '', email: s.replace(/^"|"$/g, '').toLowerCase() }) }
  for (const ch of v) {
    if (ch === '"') q = !q
    if (!q && ch === '<') ang++
    if (!q && ch === '>') ang = Math.max(0, ang - 1)
    if (ch === ',' && !q && !ang) { push(); continue }
    cur += ch
  }
  push(); return out
}
const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
export const decodeEntities = (s: string) => String(s || '').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : m }
  return ENT[e.toLowerCase()] ?? m
})
export const clip = (s: unknown, n: number) => String(s ?? '').slice(0, n)
