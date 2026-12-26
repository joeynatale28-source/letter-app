// Sender verification. For each message: what the receiving provider (Gmail or Microsoft) found for SPF, DKIM and
// DMARC, read from the Authentication-Results header that provider added. For each sender domain whose mail passes
// DMARC: its DMARC policy and BIMI logo from DNS, or its site icon, fetched here so the browser never contacts senders.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import * as P from './providers.ts'
import { accessToken, type Account } from './sync.ts'
import { imapHeaders, withImap } from './imap-mail.ts'
import { OFFICIAL, SHOP_SENDERS, orgDomain, lookalike, FREEMAIL_DOMAIN } from './brands.ts'

export type Auth = { dmarc: string; spf: string; dkim: string; domain: string; v?: number; bulk?: boolean; hint?: string | null }
export const VERSION = 4   // bump to read every message's headers again

// What else the same headers say: is this list / bulk mail, and can it be unsubscribed from.
export function parseBulk(headers: { name: string; value: string }[]) {
  const get = (n: string) => (headers.find((h) => h.name.toLowerCase() === n) || {}).value || ''
  const list_unsub = get('list-unsubscribe').slice(0, 2000) || null
  const bulk = !!(list_unsub || get('list-id') || /bulk|list/i.test(get('precedence')) || get('x-campaign') || get('x-campaignid') || get('x-mc-user'))
  return { bulk, list_unsub, list_unsub_post: /one-click/i.test(get('list-unsubscribe-post')) }
}

// Only the first Authentication-Results header counts: the receiving provider adds it above anything the sender wrote.
export function parseAuth(headers: { name: string; value: string }[], provider: 'gmail' | 'outlook' | 'imap', fromEmail: string, trust: string[] = []): Auth {
  const all = (headers || []).filter((h) => h.name.toLowerCase() === 'authentication-results').map((h) => h.value)
  // On other servers a result counts only when the server that wrote it belongs to whoever runs the mailbox. Some
  // write one header per check, so those are read together.
  const byOwn = (v: string) => { const who = (v.match(/^\s*([a-z0-9.-]+)/i) || [])[1]?.toLowerCase() || ''; return who.includes('.') && trust.includes(orgDomain(who)) }
  const top = provider === 'imap' ? all.filter(byOwn).join('; ') : (provider === 'gmail' ? all.find((v) => /^\s*mx\.google\.com\s*;/i.test(v)) : all[0]) || ''
  const get = (k: string) => (top.match(new RegExp('\\b' + k + '=([a-z]+)', 'i')) || [])[1]?.toLowerCase() || ''
  const domain = String(fromEmail || '').toLowerCase().split('@')[1] || ''
  let dmarc = get('dmarc')
  // The result must be about the domain shown in From.
  const hf = (top.match(/header\.from=([^\s;]+)/i) || [])[1]?.toLowerCase().replace(/^.*@/, '')
  if (dmarc === 'pass' && hf && domain !== hf && !domain.endsWith('.' + hf)) dmarc = 'none'
  return { dmarc, spf: get('spf'), dkim: get('dkim'), domain }
}

async function dnsTxt(name: string): Promise<string[]> {
  const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=TXT`, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(5000) })
  if (!r.ok) throw new Error('dns ' + r.status)
  const j = await r.json()
  return (j.Answer || []).filter((a: any) => a.type === 16).map((a: any) => String(a.data).replace(/"\s*"/g, '').replace(/^"|"$/g, ''))
}
// Domains anyone can send from: passing their check says which service carried it, not who wrote it.
export const PLATFORM = /(^|\.)(icloud\.com|privaterelay\.appleid\.com|txt\.voice\.google\.com|shopifyemail\.com|gappssmtp\.com|onmicrosoft\.com)$/i
const safeHost = (h: string) => /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(h) && !/\.(local|internal|localhost)$/i.test(h)
const MAX_LOGO = 90_000
// `bimi`: the record promises an SVG, so one served under a generic type is still read, and it may be a little larger.
async function image(url: string, bimi = false): Promise<string | null> {
  // A published BIMI logo that can't be used is noted in the function's log, with the reason.
  const no = (why: string) => { if (bimi) console.warn('bimi', url, why); return null }
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:' || u.port || !safeHost(u.hostname)) return no('not a plain https address')
    const r = await fetch(u, { redirect: 'follow', signal: AbortSignal.timeout(bimi ? 10_000 : 6000), headers: { 'user-agent': 'Mozilla/5.0 (compatible; LetterMail/1.0)', accept: 'image/svg+xml,image/*;q=0.9,*/*;q=0.5' } })
    if (!r.ok) return no('http ' + r.status)
    if (!safeHost(new URL(r.url).hostname)) return no('redirected away')
    const max = bimi ? 400_000 : MAX_LOGO
    let type = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
    if (Number(r.headers.get('content-length') || 0) > max) return no('too large')
    let bytes = new Uint8Array(await r.arrayBuffer())
    // Some logos are published compressed (.svgz) without saying so.
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
    if (bytes.length < 70 || bytes.length > max) return no('size ' + bytes.length)
    if (bimi && /<svg[\s>]/i.test(new TextDecoder().decode(bytes))) type = 'image/svg+xml'
    const mime = /^image\/(png|jpeg|gif|webp|svg\+xml|x-icon|vnd\.microsoft\.icon)$/.test(type) ? type : null
    if (!mime) return no('type ' + type)
    let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return `data:${mime};base64,${btoa(s)}`
  } catch (e) { return no((e as Error).message) }
}

const isOfficial = (domain: string) => OFFICIAL.has(orgDomain(domain)) && !FREEMAIL_DOMAIN.test(domain) && !PLATFORM.test(domain)
// Every domain without its official (BIMI) logo that was looked up before this moment is looked up again.
const RECHECK_BEFORE = Date.parse('2026-12-23T02:58:00Z')
// Their home-screen icon is their name written out, unreadable in a circle: the small site icon is used instead.
const SMALL_ICON_FIRST = new Set(['shutterfly.com'])

// The icons a company's own front page names, for sites that don't keep them at the usual addresses.
async function pageIcons(org: string): Promise<string[]> {
  try {
    if (!safeHost(org)) return []
    const r = await fetch(`https://www.${org}/`, { redirect: 'follow', signal: AbortSignal.timeout(6000), headers: { accept: 'text/html' } })
    if (!r.ok || !safeHost(new URL(r.url).hostname)) return []
    const links = (await r.text()).slice(0, 200_000).match(/<link\b[^>]*>/gi) || []
    const icons = links.filter((t) => /rel=["'][^"']*\b(apple-touch-icon|icon)\b/i.test(t)).sort((a, b) => Number(/apple-touch/i.test(b)) - Number(/apple-touch/i.test(a)))
    return icons.map((t) => (t.match(/href=["']([^"']+)/i) || [])[1]).filter(Boolean).slice(0, 3).map((h) => new URL(h!.replace(/&amp;/g, '&'), r.url).href)
  } catch { return [] }
}
// A shop's own domain, when it has no icon, wears its organization's.
const PARENT: Record<string, string> = { 'shop-worldaquatics.com': 'worldaquatics.com', 'umusic-online.com': 'universalmusic.com' }

// `keep`: this domain's logo is already saved, so only its policy is read and no picture is fetched.
export async function lookupDomain(domain: string, keep = false) {
  const org = orgDomain(domain)
  const out = { domain, dmarc: null as string | null, bimi: false, official: isOfficial(domain), logo: null as string | null, logo_source: null as string | null }
  if (!safeHost(domain) || FREEMAIL_DOMAIN.test(domain)) return out      // a person at gmail.com is not Google
  const rec = async (d: string) => (await dnsTxt('_dmarc.' + d)).find((t) => /^v=DMARC1/i.test(t))
  let dm = await rec(domain), sub = false
  if (!dm && org !== domain) { dm = await rec(org); sub = true }
  if (dm) out.dmarc = ((sub && dm.match(/;\s*sp=(\w+)/i)) || dm.match(/;\s*p=(\w+)/i) || [])[1]?.toLowerCase() || null
  if (lookalike(domain) || keep) return out                                // e.g. amazon-support.example: never a logo
  // The sender's official logo (BIMI) comes first, for every domain. It is only ever shown on mail that passes DMARC.
  {
    let b = (await dnsTxt('default._bimi.' + domain)).find((t) => /^v=BIMI1/i.test(t))
    if (!b && org !== domain) b = (await dnsTxt('default._bimi.' + org)).find((t) => /^v=BIMI1/i.test(t))
    const l = b && (b.match(/;\s*l=\s*(https:\/\/[^;\s]+)/i) || [])[1]
    if (l) { const img = await image(l, true); if (img) { out.bimi = true; out.logo = img; out.logo_source = 'bimi' } }
  }
  if (!out.logo) {
    const small = `https://www.google.com/s2/favicons?domain=${org}&sz=128`
    const own = [`https://${org}/apple-touch-icon.png`, `https://www.${org}/apple-touch-icon.png`, `https://www.${org}/favicon.ico`, `https://${org}/favicon.ico`]
    for (const url of [...(SMALL_ICON_FIRST.has(org) ? [small, ...own] : [...own, small]), `https://icons.duckduckgo.com/ip3/${org}.ico`]) {
      const img = await image(url)
      if (img) { out.logo = img; out.logo_source = 'icon'; break }
    }
  }
  if (!out.logo) {
    for (const site of [org, PARENT[org]].filter(Boolean) as string[]) {
      const more = [...await pageIcons(site), ...(site !== org ? [`https://www.${site}/apple-touch-icon.png`, `https://www.google.com/s2/favicons?domain=${site}&sz=128`] : [])]
      for (const url of more) { const img = await image(url); if (img) { out.logo = img; out.logo_source = 'icon'; break } }
      if (out.logo) break
    }
  }
  return out
}

async function headersOf(token: string, a: Account, providerId: string): Promise<{ headers: { name: string; value: string }[]; hint: string | null }> {
  if (a.provider === 'gmail') {
    const m = await P.gmailAuthMeta(token, providerId)
    const l: string[] = m.labelIds || []
    // Gmail's Primary tab is what carries none of its other category labels.
    return { headers: m.payload?.headers || [], hint: l.includes('CATEGORY_PROMOTIONS') ? 'promotions' : l.includes('CATEGORY_UPDATES') ? 'updates' : l.includes('CATEGORY_SOCIAL') ? 'social' : l.includes('CATEGORY_FORUMS') ? 'forums' : 'primary' }
  }
  if (a.provider === 'imap') return { headers: await imapHeaders(a, token, providerId), hint: null }
  const m = await P.graphGet(token, `/me/messages/${providerId}?$select=internetMessageHeaders,inferenceClassification`)
  return { headers: m.internetMessageHeaders || [], hint: m.inferenceClassification === 'focused' ? 'focused' : null }
}

// Checks messages that haven't been looked at yet, then any sender domain not looked up in the last week.
export async function verify(db: SupabaseClient, onlyUser?: string, budgetMs = 30_000, limit = 200) {
  const stop = Date.now() + budgetMs
  let q = db.from('mail_messages').select('id,user_id,account_id,provider_id,folder,from_email,auth').or(`auth.is.null,auth->>v.is.null,auth->>v.neq.${VERSION}`).order('received_at', { ascending: false }).limit(limit)
  if (onlyUser) q = q.eq('user_id', onlyUser)
  const { data: rows, error } = await q
  if (error) throw error
  let checked = 0
  const accts = new Map<string, { a: Account; token: string } | null>()
  const list = rows || []
  for (let i = 0; i < list.length && Date.now() < stop; i += 8) {
    for (const m of list.slice(i, i + 8)) {
      if (accts.has(m.account_id)) continue
      const { data: a } = await db.from('mail_accounts').select('id,user_id,provider,email,status,sync_state,scopes,server').eq('id', m.account_id).single()
      try { accts.set(m.account_id, a && a.status !== 'reauth' ? { a: a as Account, token: await accessToken(db, a as Account) } : null) } catch { accts.set(m.account_id, null) }
    }
    // Mail servers get one connection for the whole batch.
    const own = [...new Set(list.slice(i, i + 8).map((m) => m.account_id))].map((id) => accts.get(id)).filter((c) => c?.a.provider === 'imap' && !c.a.server?.bridge)
    const around = own.reduce((run, c) => () => withImap(c!.a, c!.token, run), () => batch())
    const batch = () => Promise.all(list.slice(i, i + 8).map(async (m) => {
      const c = accts.get(m.account_id); if (!c) return
      let auth: Auth
      const upd: Record<string, unknown> = {}
      const none = { dmarc: '', spf: '', dkim: '', domain: '', v: VERSION }
      // Mail you wrote has nothing to verify.
      if (m.folder === 'sent' || m.folder === 'drafts') auth = none
      // A Proton Bridge account was checked when the Mac handed the message over; its headers can't be asked for again.
      else if (c.a.server?.bridge) auth = { ...none, ...(m.auth || {}), v: VERSION }
      else {
        try {
          const h = await headersOf(c.token, c.a, m.provider_id)
          const b = parseBulk(h.headers)
          auth = { ...parseAuth(h.headers, c.a.provider, m.from_email, c.a.server?.trust), v: VERSION, bulk: b.bulk, hint: h.hint }
          Object.assign(upd, { list_unsub: b.list_unsub, list_unsub_post: b.list_unsub_post })
        } catch (e) { if ((e as { status?: number }).status !== 404) return; auth = none }
      }
      // Triage looks at it again with what the headers say (category and warnings).
      Object.assign(upd, { auth, triaged: false })
      const { error } = await db.from('mail_messages').update(upd).eq('id', m.id)
      if (!error) checked++
    }))
    try { await around() } catch (e) { if (!own.length) throw e; own.forEach((c) => accts.set(c!.a.id, null)); i -= 8 }
  }
  // Domains: only those with mail that passed DMARC.
  let looked = 0
  const want = new Map<string, Set<string>>()
  // Every sender domain, not only the latest thousand messages: page through them all.
  for (let from = 0; from < 20_000; from += 1000) {
    let uq = db.from('mail_messages').select('user_id,from_email,auth').eq('auth->>dmarc', 'pass').order('received_at', { ascending: false }).range(from, from + 999)
    if (onlyUser) uq = uq.eq('user_id', onlyUser)
    const { data: passed } = await uq
    for (const m of passed || []) {
      const set = want.get(m.user_id) || want.set(m.user_id, new Set()).get(m.user_id)!
      const d = (m.auth as Auth)?.domain; if (d) set.add(d)
      const shop = SHOP_SENDERS[String(m.from_email || '').toLowerCase()]; if (shop) set.add(shop)
    }
    if (!passed || passed.length < 1000) break
  }
  for (const [uid, set] of want) {
    const { data: have } = await db.from('mail_domains').select('domain,checked_at,official,logo_source').eq('user_id', uid).limit(5000)
    // The list of known companies can grow between lookups: saved rows follow it at once.
    const known = (have || []).filter((d) => !d.official && isOfficial(d.domain) && !lookalike(d.domain)).map((d) => d.domain)
    if (known.length) await db.from('mail_domains').update({ official: true }).eq('user_id', uid).in('domain', known)
    const fresh = new Set((have || []).filter((d) => { const at = new Date(d.checked_at).getTime(); return Date.now() - at < 7 * 864e5 && (d.logo_source === 'bimi' || at > RECHECK_BEFORE) }).map((d) => d.domain))
    const todo = [...set].filter((d) => !fresh.has(d))
    // A logo is fetched once, the first time a sender is seen. After that only a new RECHECK_BEFORE fetches it again.
    const saved = new Set((have || []).filter((d) => d.logo_source && (d.logo_source === 'bimi' || new Date(d.checked_at).getTime() > RECHECK_BEFORE)).map((d) => d.domain))
    for (let i = 0; i < todo.length && Date.now() < stop; i += 6) {
      await Promise.all(todo.slice(i, i + 6).map(async (d) => {
        try { const r = await lookupDomain(d, saved.has(d))
          // A logo that could not be fetched this time never erases the one already saved (a look-alike domain loses it).
          const row: Record<string, unknown> = { user_id: uid, ...r, checked_at: new Date().toISOString() }
          if (!r.logo && !lookalike(d)) { delete row.logo; delete row.logo_source; if (saved.has(d)) delete row.bimi }
          await db.from('mail_domains').upsert(row, { onConflict: 'user_id,domain' }); looked++ }
        catch (e) { console.warn('domain', d, (e as Error).message) }
      }))
    }
  }
  return { checked, looked }
}
