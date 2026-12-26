// Adding an account on any mail server: finding its servers from the address, checking the sign-in, saving it.
// Letter only ever talks to public servers over an encrypted connection, and the password is sealed before it is stored.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { HttpError, ProviderError, seal, clip } from './util.ts'
import { Imap, type Host } from './imap.ts'
import { listBoxes, type Secret } from './imap-mail.ts'
import { smtpCheck, smtpReach } from './smtp.ts'
import { orgDomain } from './brands.ts'
import { PALETTE } from './oauth.ts'

type Known = { imap: string; smtp: string; smtpPorts?: number[]; help?: string; note?: string }
// Services many people use. `help` is where that service makes an app password.
const APP = (n: string) => `${n} needs an app password here, not your usual one.`
const YAHOO: Known = { imap: 'imap.mail.yahoo.com', smtp: 'smtp.mail.yahoo.com', help: 'https://login.yahoo.com/account/security', note: APP('Yahoo') }
const ICLOUD: Known = { imap: 'imap.mail.me.com', smtp: 'smtp.mail.me.com', smtpPorts: [587], help: 'https://appleid.apple.com', note: APP('iCloud') }
const FAST: Known = { imap: 'imap.fastmail.com', smtp: 'smtp.fastmail.com', help: 'https://app.fastmail.com/settings/security/apps', note: APP('Fastmail') }
const GMX: Known = { imap: 'imap.gmx.com', smtp: 'mail.gmx.com', note: 'Turn on “POP3 & IMAP” in GMX’s settings first.' }
const KNOWN: Record<string, Known> = {
  'yahoo.com': YAHOO, 'ymail.com': YAHOO, 'rocketmail.com': YAHOO, 'myyahoo.com': YAHOO,
  'aol.com': { imap: 'imap.aol.com', smtp: 'smtp.aol.com', help: 'https://login.aol.com/account/security', note: APP('AOL') },
  'icloud.com': ICLOUD, 'me.com': ICLOUD, 'mac.com': ICLOUD,
  'fastmail.com': FAST, 'fastmail.fm': FAST,
  'zoho.com': { imap: 'imap.zoho.com', smtp: 'smtp.zoho.com', help: 'https://accounts.zoho.com/home#security/app_password', note: 'Turn on IMAP in Zoho Mail’s settings first. With two-step sign-in, use an app password.' },
  'gmx.com': GMX, 'gmx.us': GMX, 'gmx.net': { imap: 'imap.gmx.net', smtp: 'mail.gmx.net', note: GMX.note }, 'gmx.de': { imap: 'imap.gmx.net', smtp: 'mail.gmx.net', note: GMX.note },
  'mail.com': { imap: 'imap.mail.com', smtp: 'smtp.mail.com', note: 'Mail.com allows this only on some plans.' },
  'web.de': { imap: 'imap.web.de', smtp: 'smtp.web.de' }, 't-online.de': { imap: 'secureimap.t-online.de', smtp: 'securesmtp.t-online.de' },
  'yandex.com': { imap: 'imap.yandex.com', smtp: 'smtp.yandex.com', help: 'https://id.yandex.com/security/app-passwords', note: APP('Yandex') },
}
// Who runs the mail, by the server that receives it.
const BY_MX: [RegExp, Known | 'gmail' | 'outlook'][] = [
  [/(^|\.)(google|googlemail)\.com$/, 'gmail'], [/(^|\.)outlook\.com$/, 'outlook'],
  [/(^|\.)messagingengine\.com$/, FAST], [/(^|\.)zoho\.com$/, { ...KNOWN['zoho.com'], imap: 'imappro.zoho.com', smtp: 'smtppro.zoho.com' }],
  [/(^|\.)icloud\.com$/, ICLOUD], [/(^|\.)yahoodns\.net$/, YAHOO],
  [/(^|\.)secureserver\.net$/, { imap: 'imap.secureserver.net', smtp: 'smtpout.secureserver.net' }],
  [/(^|\.)privateemail\.com$/, { imap: 'mail.privateemail.com', smtp: 'mail.privateemail.com' }],
  [/(^|\.)hostinger\.com$/, { imap: 'imap.hostinger.com', smtp: 'smtp.hostinger.com' }],
  [/(^|\.)titan\.email$/, { imap: 'imap.titan.email', smtp: 'smtp.titan.email' }],
  [/(^|\.)emailsrvr\.com$/, { imap: 'secure.emailsrvr.com', smtp: 'secure.emailsrvr.com' }],
  [/(^|\.)migadu\.com$/, { imap: 'imap.migadu.com', smtp: 'smtp.migadu.com' }],
  [/(^|\.)ionos\.(com|co\.uk|de)$|(^|\.)perfora\.net$/, { imap: 'imap.ionos.com', smtp: 'smtp.ionos.com' }],
]
const OAUTH: [RegExp, 'gmail' | 'outlook'][] = [[/^(gmail|googlemail)\.com$/, 'gmail'], [/^(outlook|hotmail|live|msn)\.[a-z.]+$|^passport\.com$/, 'outlook']]

// ---------- Only public servers ----------
const NAME = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/i
async function dns(name: string, type: string): Promise<string[]> {
  const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(5000) })
  if (!r.ok) return []
  const want = ({ A: 1, MX: 15, AAAA: 28, SRV: 33 } as Record<string, number>)[type]
  return ((await r.json()).Answer || []).filter((a: any) => a.type === want).map((a: any) => String(a.data))
}
export function privateIp(ip: string) {
  if (ip.includes(':')) return /^(::1?$|::ffff:|64:ff9b:|f[cd]|fe[89ab]|ff)/i.test(ip)
  const [a, b] = ip.split('.').map(Number)
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && (b === 168 || b === 0)) || (a === 198 && (b === 18 || b === 19))
}
async function isPublic(host: string) {
  if (!NAME.test(host) || /\.(local|internal|localhost|lan|home|corp|arpa)$/i.test(host)) return false
  const ips = (await Promise.all([dns(host, 'A').catch(() => []), dns(host, 'AAAA').catch(() => [])])).flat()
  return ips.length > 0 && !ips.some(privateIp)
}
const PORTS = { imap: [993, 143], smtp: [465, 587, 2525] }
export async function cleanHost(h: any, kind: 'imap' | 'smtp'): Promise<Host> {
  const host = String(h?.host || '').trim().toLowerCase().replace(/\.$/, ''), port = Number(h?.port) || PORTS[kind][0], what = kind === 'imap' ? 'incoming' : 'outgoing'
  if (!PORTS[kind].includes(port)) throw new HttpError(400, 'bad_port', `The ${what} port must be ${PORTS[kind].join(' or ').replace(' or ', kind === 'smtp' ? ', ' : ' or ')}.`)
  if (!(await isPublic(host))) throw new HttpError(400, 'no_host', `There is no mail server at “${clip(host, 100)}”. Check the ${what} server’s address.`)
  return { host, port, security: port === 993 || port === 465 ? 'ssl' : 'starttls' }
}

// ---------- Finding the servers ----------
const xml = (s: string, tag: string) => (s.match(new RegExp(`<${tag}>\\s*([^<]+?)\\s*</${tag}>`, 'i')) || [])[1] || ''
async function autoconfig(url: string) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: 'follow' }); if (!r.ok) return null
    const t = (await r.text()).slice(0, 60_000), pick = (dir: string, type: string, ports: number[]) => {
      const l = [...t.matchAll(new RegExp(`<${dir}Server[^>]*type="${type}"[^>]*>([\\s\\S]*?)</${dir}Server>`, 'gi'))].map((m) => ({ host: xml(m[1], 'hostname').toLowerCase(), port: Number(xml(m[1], 'port')), user: xml(m[1], 'username') })).filter((x) => NAME.test(x.host) && ports.includes(x.port))
      return l.sort((a, b) => ports.indexOf(a.port) - ports.indexOf(b.port))[0] || null
    }
    const i = pick('incoming', 'imap', PORTS.imap); return i ? { imap: i, smtp: pick('outgoing', 'smtp', PORTS.smtp) } : null
  } catch { return null }
}
const tls = (port: number) => (port === 993 || port === 465 ? 'ssl' : 'starttls') as Host['security']
export type Found = { oauth?: 'gmail' | 'outlook'; found: boolean; imap?: Host; smtp?: Host | null; note?: string; help?: string; user: string; trust: string[] }
export async function detect(email: string): Promise<Found> {
  const at = email.trim().toLowerCase(), m = at.match(/^([^\s@]+)@([^\s@]+\.[^\s@]+)$/)
  if (!m || !NAME.test(m[2])) throw new HttpError(400, 'bad_email', 'Enter the full email address, like name@example.com.')
  const domain = m[2], base = { user: at, trust: [orgDomain(domain)] }
  for (const [re, p] of OAUTH) if (re.test(domain)) return { ...base, oauth: p, found: false }
  if (/^(proton\.me|protonmail\.com|pm\.me)$/.test(domain)) return { ...base, found: false, note: 'Proton encrypts its mail so that only Proton’s own apps can read it. Letter can’t connect to it.' }
  const mx = (await dns(domain, 'MX').catch(() => [])).map((x) => x.split(/\s+/)[1]?.replace(/\.$/, '').toLowerCase()).filter(Boolean)
  base.trust = [...new Set([orgDomain(domain), ...mx.map(orgDomain)])].slice(0, 6)
  let k: Known | undefined = KNOWN[domain]
  if (!k) for (const [re, v] of BY_MX) if (mx.some((x) => re.test(x))) { if (typeof v === 'string') return { ...base, oauth: v, found: false }; k = v; break }
  const made = (k: Known): Found => ({ ...base, found: true, imap: { host: k.imap, port: 993, security: 'ssl' }, smtp: { host: k.smtp, port: (k.smtpPorts || [465])[0], security: tls((k.smtpPorts || [465])[0]) }, note: k.note, help: k.help })
  if (k) return made(k)
  const from = (a: { imap: { host: string; port: number; user: string }; smtp: { host: string; port: number } | null }): Found => ({ ...base, user: a.imap.user === '%EMAILLOCALPART%' ? m[1] : at, found: true, imap: { host: a.imap.host, port: a.imap.port, security: tls(a.imap.port) }, smtp: a.smtp ? { host: a.smtp.host, port: a.smtp.port, security: tls(a.smtp.port) } : null })
  // Mozilla's public list, then what the domain itself publishes. Only the domain is asked about, never the address.
  const mxOrg = mx[0] ? orgDomain(mx[0]) : ''
  const [pub, own, srvI, srvS] = await Promise.all([
    autoconfig(`https://autoconfig.thunderbird.net/v1.1/${domain}`),
    isPublic('autoconfig.' + domain).then((ok) => ok ? autoconfig(`https://autoconfig.${domain}/mail/config-v1.1.xml`) : null).catch(() => null),
    dns('_imaps._tcp.' + domain, 'SRV').catch(() => []), dns('_submissions._tcp.' + domain, 'SRV').catch(() => []),
  ])
  if (pub || own) return from((pub || own)!)
  const srv = (l: string[], port: number) => l.map((x) => x.split(/\s+/)).filter((x) => Number(x[2]) === port && NAME.test((x[3] || '').replace(/\.$/, ''))).map((x) => x[3].replace(/\.$/, '').toLowerCase())[0]
  const si = srv(srvI, 993); if (si) return { ...base, found: true, imap: { host: si, port: 993, security: 'ssl' }, smtp: { host: srv(srvS, 465) || si, port: 465, security: 'ssl' } }
  if (mxOrg && mxOrg !== orgDomain(domain)) { const via = await autoconfig(`https://autoconfig.thunderbird.net/v1.1/${mxOrg}`); if (via) return from(via) }
  // Nothing published: try the usual names.
  const names = [...new Set([`imap.${domain}`, `mail.${domain}`, ...(mx[0] ? [mx[0]] : []), domain])]
  const hits = await Promise.all(names.map(async (h) => { try { if (!(await isPublic(h))) return null; const c = await Imap.connect({ host: h, port: 993, security: 'ssl' }, 5000); c.close(); return h } catch { return null } }))
  const h = hits.find(Boolean)
  if (h) { const s = `smtp.${domain}`; return { ...base, found: true, imap: { host: h, port: 993, security: 'ssl' }, smtp: { host: (await isPublic(s).catch(() => false)) ? s : h, port: 465, security: 'ssl' } } }
  return { ...base, found: false, note: 'Letter couldn’t find this address’s mail servers. Your mail provider’s help pages list them as “IMAP settings”.' }
}

// ---------- Checking and saving ----------
function plain(e: unknown, host: string): HttpError {
  if (e instanceof HttpError) return e
  const p = e as ProviderError
  if (p instanceof ProviderError && (p.auth || p.status === 401) && host === 'imap.mail.me.com') return new HttpError(401, 'bad_login', 'Apple didn’t accept this. Use an app-specific password from appleid.apple.com, not your Apple ID password, and your iCloud Mail address rather than an alias.')
  if (p instanceof ProviderError && (p.auth || p.status === 401)) return new HttpError(401, 'bad_login', `${host} didn’t accept this email and password.${p.body ? ` It said: “${clip(p.body.replace(/\s+/g, ' '), 160)}”` : ''}`)
  return new HttpError(502, 'no_connection', `Letter couldn’t connect to ${host}. ${clip(p instanceof ProviderError ? p.body : 'It didn’t answer.', 200)}`)
}
// Which way of sending works from Letter's server. The usual ports 465, 587 and 2525 on the same server are tried too.
async function findSmtp(want: Host, tries: [string, string][]): Promise<{ smtp: Host; user: string; pass: string } | { why: string; login?: boolean }> {
  const hosts = [want, ...[465, 587, 2525].filter((p) => p !== want.port).map((port) => ({ host: want.host, port, security: tls(port) }))]
  type Miss = { why: string; login?: boolean }
  const missed: Miss[] = []
  const one = async (h: Host) => {
    let err: unknown
    for (const [user, pass] of tries) { try { await smtpCheck(h, user, pass, 7000); return { smtp: h, user, pass } } catch (e) { err = e; if (!(e instanceof ProviderError && e.auth)) break } }
    const m = { why: err instanceof ProviderError ? err.body : String(err), login: err instanceof ProviderError && err.auth }
    if (h === want) missed.unshift(m); else missed.push(m)
    throw err
  }
  // The first that works is enough.
  try { return await Promise.any(hosts.map(one)) } catch { return missed.find((m) => m.login) || missed[0] }
}
export async function connect(db: SupabaseClient, uid: string, b: any, save: boolean) {
  const email = String(b.email || '').trim().toLowerCase(), pass = String(b.password || '')
  if (!pass || pass.length > 500 || /[\r\n\0]/.test(pass)) throw new HttpError(400, 'no_password', 'Enter the password for this account.')
  let old: any = null
  if (b.account_id) { const { data } = await db.from('mail_accounts').select('id,email,provider,server').eq('id', String(b.account_id)).eq('user_id', uid).maybeSingle(); if (!data || data.provider !== 'imap') throw new HttpError(404, 'no_account', 'No such account'); old = data }
  if (old && old.email !== email) throw new HttpError(400, 'other_account', `This signs in to ${old.email}. To add another address, use Add an account.`)
  const auto = b.imap ? null : old?.server?.imap ? { found: true, imap: old.server.imap, smtp: old.server.smtp || old.server.smtp_wanted, user: old.server.user, trust: old.server.trust } as Found : await detect(email)
  if (auto?.oauth) throw new HttpError(409, 'use_oauth', auto.oauth === 'gmail' ? 'This is a Google account. Add it with the Gmail button instead.' : 'This is a Microsoft account. Add it with the Outlook button instead.')
  if (auto && !auto.imap) throw new HttpError(404, 'not_found', auto.note || 'Letter couldn’t find this address’s mail servers. Enter them yourself.')
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'bad_email', 'Enter the full email address, like name@example.com.')
  const imap = await cleanHost(b.imap || auto!.imap, 'imap'), named = clip(b.imap?.user || auto?.user || '', 300)
  // Most servers want the whole address, some only the part before the @.
  const users = [...new Set(b.imap?.user ? [named] : [named || email, email, email.split('@')[0]])]
  let c: Imap | null = null, user = '', err: unknown
  for (const u of users) { try { c = await Imap.connect(imap); await c.login(u, pass); user = u; break } catch (e) { c?.close(); c = null; err = err && !(e instanceof ProviderError && e.auth) ? err : (err || e); if (!(e instanceof ProviderError && e.auth)) break } }
  if (!c) throw plain(err, imap.host)
  let folders = 0
  try { folders = (await listBoxes(c)).list.length } catch (e) { throw plain(e, imap.host) } finally { c.close() }
  const wantSmtp = b.smtp?.host ? b.smtp : auto?.smtp || (b.imap && !b.smtp ? { host: imap.host.replace(/^imap\./, 'smtp.'), port: 465 } : null)
  let out: Awaited<ReturnType<typeof findSmtp>> = { why: 'No outgoing server was given.' }, wanted: Host | null = null
  if (wantSmtp) { try { wanted = await cleanHost(wantSmtp, 'smtp'); const su = clip(b.smtp?.user || '', 300), sp = String(b.smtp?.password || '') || pass; out = await findSmtp(wanted, su ? [[su, sp]] : [[user, sp], ...(user !== email ? [[email, sp] as [string, string]] : [])]) } catch (e) { out = { why: (e as Error).message } } }
  // Sending that worked before stays set up when the outgoing server only failed to answer this once.
  if (old?.server?.smtp && !b.smtp && !('smtp' in out) && !out.login) out = { smtp: old.server.smtp, user, pass }
  const sends = 'smtp' in out
  const note = sends ? null : (out as any).login ? `Sending didn’t work: ${wanted?.host} didn’t accept the password.`
    : `Mail comes in, but sending from this address didn’t work: ${clip((out as any).why, 160)}`
  if (!save) return { ok: true, email, folders, imap, smtp: 'smtp' in out ? out.smtp : null, can_send: sends, note }

  const secret: Secret = { user, pass, ...('smtp' in out && (out.user !== user || out.pass !== pass) ? { smtp_user: out.user, smtp_pass: out.pass } : {}) }
  const trust = [...new Set([orgDomain(imap.host), ...(auto?.trust || [orgDomain(email.split('@')[1])])])]
  const row: Record<string, unknown> = { server: { imap, smtp: 'smtp' in out ? out.smtp : null, smtp_wanted: wanted, user, trust, send_note: note }, scopes: sends ? ['imap', 'smtp'] : ['imap'], status: 'active', status_detail: null, last_error: null }
  const { data: same } = await db.from('mail_accounts').select('id,provider,server').eq('user_id', uid).eq('email', email)
  const taken = (same || []).find((x) => x.provider !== 'imap'); if (taken) throw new HttpError(409, 'already', `${email} is already connected.`)
  let id = old?.id || (same || [])[0]?.id
  // Aliases are typed by hand, so signing in again keeps them.
  const aliases = (old || (same || [])[0])?.server?.aliases
  if (aliases?.length) (row.server as Record<string, unknown>).aliases = aliases
  if (id) { const { error } = await db.from('mail_accounts').update(row).eq('id', id); if (error) throw error }
  else {
    const { count } = await db.from('mail_accounts').select('id', { count: 'exact', head: true }).eq('user_id', uid)
    const { data, error } = await db.from('mail_accounts').insert({ ...row, user_id: uid, provider: 'imap', email, display_name: clip(b.name, 200).trim() || null, account_kind: 'imap', provider_user_id: `${user}@${imap.host}`, color: PALETTE[(count || 0) % PALETTE.length], position: count || 0 }).select('id').single()
    if (error) throw error
    id = data.id
  }
  const { error } = await db.from('mail_account_tokens').upsert({ account_id: id, user_id: uid, refresh_enc: await seal(JSON.stringify(secret)), access_enc: null, access_expires_at: null, updated_at: new Date().toISOString() }, { onConflict: 'account_id' })
  if (error) { if (!old && !(same || []).length) await db.from('mail_accounts').delete().eq('id', id); throw error }
  return { ok: true, account_id: id as string, email, folders, can_send: sends, note }
}


// Can Letter's server reach this one at all? Only the greeting, no sign-in: for finding out why an account won't connect.
export async function reach(b: any) {
  const kind = b.kind === 'smtp' ? 'smtp' : 'imap', h = await cleanHost(b, kind), t = Date.now()
  try { if (kind === 'imap') (await Imap.connect(h, 8000)).close(); else await smtpReach(h, 8000); return { ok: true, ms: Date.now() - t } } catch (e) { return { ok: false, ms: Date.now() - t, why: e instanceof ProviderError ? e.body : String(e) } }
}
