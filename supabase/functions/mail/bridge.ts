// Proton, through Proton Mail Bridge. Bridge only listens on the owner's own computer (127.0.0.1), so Letter's server
// can't reach it: a small program there (connector/bridge.ts) reads the mailbox and hands Letter the changes, and asks
// every few seconds whether Letter wants anything done (read, move, send, open an attachment).
// Letter's server never sees the Bridge password. The program proves who it is with a pairing code; only its hash is kept.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { HttpError, clip } from './util.ts'
import { parseAuth, parseBulk, VERSION } from './verify.ts'
import { scanOrders } from './order-sync.ts'
import { PALETTE } from './oauth.ts'
import type { Account } from './sync.ts'

const SEEN_EVERY = 60_000, ONLINE_WITHIN = 150_000
const FOLDERS = ['inbox', 'sent', 'drafts', 'archive', 'trash', 'spam']
export const isBridge = (a: { server?: any } | null | undefined) => !!a?.server?.bridge
export const online = (a: { server?: any }) => a.server?.bridge?.state === 'ok' && Date.now() - Date.parse(a.server.bridge.seen_at || 0) < ONLINE_WITHIN
export const OFFLINE = 'Letter Bridge on your Mac isn’t connected, so this can’t be done right now. Check that the Mac is awake and that Proton Mail Bridge and the Letter connector are running.'

const hash = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('')

// Settings → "Set up Bridge": makes the account (or gives an existing one a new code). The code is shown once.
export async function pair(db: SupabaseClient, uid: string, b: any) {
  const email = String(b.email || '').trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) throw new HttpError(400, 'bad_email', 'Enter your Proton address, like name@proton.me.')
  const { data: same } = await db.from('mail_accounts').select('id,provider,server').eq('user_id', uid).eq('email', email)
  const other = (same || []).find((x) => !isBridge(x))
  if (other) throw new HttpError(409, 'already', `${email} is already connected another way. Remove it first.`)
  let id = same?.[0]?.id as string | undefined
  if (!id) {
    const { count } = await db.from('mail_accounts').select('id', { count: 'exact', head: true }).eq('user_id', uid)
    const { data, error } = await db.from('mail_accounts').insert({ user_id: uid, provider: 'imap', email, display_name: clip(b.name, 200).trim() || null, account_kind: 'imap', provider_user_id: 'bridge:' + email,
      color: PALETTE[(count || 0) % PALETTE.length], position: count || 0, scopes: ['imap', 'smtp'], status: 'active', server: { bridge: { state: 'offline', seen_at: null, detail: null } } }).select('id').single()
    if (error) throw error
    id = data.id
  }
  const code = 'lb_' + [...crypto.getRandomValues(new Uint8Array(24))].map((x) => x.toString(16).padStart(2, '0')).join('')
  const { error } = await db.from('mail_bridge').upsert({ account_id: id, user_id: uid, token_hash: await hash(code) }, { onConflict: 'account_id' })
  if (error) throw error
  return { account_id: id, code }
}

// ---------- Things Letter asks the Mac to do ----------
export async function ask(db: SupabaseClient, a: Account, kind: 'modify' | 'send' | 'attachment', payload: unknown): Promise<string> {
  const { data, error } = await db.from('mail_bridge_commands').insert({ account_id: a.id, user_id: a.user_id, kind, payload }).select('id').single()
  if (error) throw error
  return data.id
}
// Waits for the Mac to finish one. A command it never picked up is withdrawn, so nothing happens later by surprise.
export async function answer(db: SupabaseClient, id: string, what: string, ms = 60_000): Promise<any> {
  const stop = Date.now() + ms
  while (Date.now() < stop) {
    await new Promise((r) => setTimeout(r, 2000))
    const { data } = await db.from('mail_bridge_commands').select('status,result').eq('id', id).maybeSingle()
    if (!data) break
    if (data.status === 'done' || data.status === 'failed') {
      await db.from('mail_bridge_commands').delete().eq('id', id)
      if (data.status === 'failed') throw new HttpError(502, 'bridge_failed', clip(data.result?.error || `${what} didn’t work.`, 300))
      return data.result || {}
    }
  }
  const { data: gone } = await db.from('mail_bridge_commands').delete().eq('id', id).eq('status', 'queued').select('id')
  if (gone?.length) throw new HttpError(409, 'bridge_offline', OFFLINE)
  throw new HttpError(504, 'bridge_slow', what === 'Sending' ? 'Your Mac took the message but hasn’t said it was sent. Look in Sent before trying again.' : `${what} is taking too long. Try again.`)
}

// ---------- What the program on the Mac calls ----------
const addrs = (v: unknown) => (Array.isArray(v) ? v : []).slice(0, 100).map((x: any) => ({ name: clip(x?.name, 300), email: clip(x?.email, 320) }))
const str = (v: unknown, n: number) => (v == null ? null : clip(String(v).replace(/\0/g, ''), n))
// Only these fields, in these shapes, are ever taken from the connector.
function place(r: any) {
  return { folder: FOLDERS.includes(r.folder) ? r.folder : 'archive', labels: (Array.isArray(r.labels) ? r.labels : []).slice(0, 5).map((x: unknown) => clip(String(x), 300)) }
}
function row(r: any) {
  const headers = (Array.isArray(r.headers) ? r.headers : []).slice(0, 200).map((h: any) => ({ name: String(h?.name || ''), value: clip(String(h?.value || ''), 4000) }))
  const where = place(r), bulk = parseBulk(headers)
  const own = where.folder === 'sent' || where.folder === 'drafts'
  const auth = own ? { dmarc: '', spf: '', dkim: '', domain: '', v: VERSION } : { ...parseAuth(headers, 'imap', String(r.from_email || ''), ['protonmail.ch', 'proton.me']), v: VERSION, bulk: bulk.bulk, hint: null }
  return { provider_id: String(r.provider_id), ...where, thread_key: str(r.thread_key, 500), internet_id: str(r.internet_id, 500), in_reply_to: str(r.in_reply_to, 500), refs: str(r.refs, 4000),
    subject: str(r.subject, 1000), from_name: str(r.from_name, 300), from_email: str(r.from_email, 320), to_addrs: addrs(r.to_addrs), cc_addrs: addrs(r.cc_addrs), reply_to: addrs(r.reply_to),
    snippet: str(r.snippet, 300), received_at: new Date(r.received_at || Date.now()).toISOString(), is_read: !!r.is_read, is_starred: !!r.is_starred, is_important: false,
    has_attachments: !!r.has_attachments, is_invite: !!r.is_invite, attachments: (Array.isArray(r.attachments) ? r.attachments : []).slice(0, 100),
    list_unsub: bulk.list_unsub, list_unsub_post: bulk.list_unsub_post, auth }
}
const chunks = <T>(l: T[], n: number) => Array.from({ length: Math.ceil(l.length / n) }, (_, i) => l.slice(i * n, i * n + n))

export async function bridgeApi(db: SupabaseClient, req: Request, after: (p: Promise<unknown>) => void, checkSenders: (uid: string) => Promise<unknown>) {
  const code = req.headers.get('x-letter-bridge') || ''
  if (!/^lb_[0-9a-f]{48}$/.test(code)) throw new HttpError(401, 'unpaired', 'Pair this connector again in Letter: Settings, Accounts.')
  const { data: link } = await db.from('mail_bridge').select('account_id').eq('token_hash', await hash(code)).maybeSingle()
  if (!link) throw new HttpError(401, 'unpaired', 'Pair this connector again in Letter: Settings, Accounts.')
  const { data: a } = await db.from('mail_accounts').select('id,user_id,provider,email,status,sync_state,scopes,created_at,server').eq('id', link.account_id).single()
  if (!a || !isBridge(a)) throw new HttpError(401, 'unpaired', 'That account was removed from Letter.')
  const acct = a as Account
  const b = await req.json().catch(() => ({}))

  if (b.op === 'hello') {
    const state = b.state === 'ok' ? 'ok' : 'offline', detail = state === 'ok' ? null : str(b.detail, 300) || 'Proton Mail Bridge isn’t answering'
    const was = (a.server as any).bridge
    if (was.state !== state || was.detail !== detail || !was.seen_at || Date.now() - Date.parse(was.seen_at) > SEEN_EVERY) {
      const now = new Date().toISOString()
      await db.from('mail_accounts').update({ server: { ...(a.server as object), bridge: { state, detail, seen_at: now } }, ...(state === 'ok' ? { last_sync_at: now, last_sync_ok_at: now, last_error: null, status: 'active' } : {}) }).eq('id', a.id)
    }
    if (state !== 'ok') return { commands: [] }
    const { data: cmds } = await db.from('mail_bridge_commands').update({ status: 'taken' }).eq('account_id', a.id).eq('status', 'queued').select('id,kind,payload,created_at')
    return { commands: (cmds || []).sort((x, y) => x.created_at < y.created_at ? -1 : 1) }
  }

  if (b.op === 'result') {
    await db.from('mail_bridge_commands').update({ status: b.ok ? 'done' : 'failed', payload: null, result: b.ok ? b.result || {} : { error: str(b.error, 300) } }).eq('id', String(b.id)).eq('account_id', a.id)
    // Nobody waits for a change of read, star or folder.
    await db.from('mail_bridge_commands').delete().eq('id', String(b.id)).eq('account_id', a.id).eq('kind', 'modify')
    return { ok: true }
  }

  if (b.op === 'push') {
    const list = (v: unknown, n: number) => (Array.isArray(v) ? v : []).slice(0, n) as any[]
    for (const m of list(b.move, 500)) { const { error } = await db.from('mail_messages').update({ ...place(m), provider_id: String(m.to), is_read: !!m.is_read, is_starred: !!m.is_starred }).eq('account_id', a.id).eq('provider_id', String(m.from)); if (error && error.code !== '23505') throw error }
    for (const m of list(b.update, 2000)) { const { error } = await db.from('mail_messages').update({ is_read: !!m.is_read, is_starred: !!m.is_starred, ...place(m) }).eq('account_id', a.id).eq('provider_id', String(m.provider_id)); if (error) throw error }
    for (const part of chunks(list(b.remove, 5000).map(String), 60)) { const { error } = await db.from('mail_messages').delete().eq('account_id', a.id).in('provider_id', part); if (error) throw error }
    const add = list(b.add, 100).map((r) => ({ ...row(r), user_id: a.user_id, account_id: a.id, synced_at: new Date().toISOString() }))
    if (add.length) { const { error } = await db.from('mail_messages').upsert(add, { onConflict: 'account_id,provider_id' }); if (error) throw error }
    const bodies = list(b.bodies, 100)
    if (bodies.length) {
      const { data: ids } = await db.from('mail_messages').select('id,provider_id').eq('account_id', a.id).in('provider_id', bodies.map((x) => String(x.provider_id)))
      const by = new Map((ids || []).map((x) => [x.provider_id, x.id]))
      const put = bodies.filter((x) => by.has(x.provider_id)).map((x) => ({ message_id: by.get(x.provider_id), user_id: a.user_id, html: str(x.html, 2_000_000), text: str(x.text, 500_000) }))
      if (put.length) { const { error } = await db.from('mail_bodies').upsert(put, { onConflict: 'message_id' }); if (error) throw error }
    }
    if (Array.isArray(b.folders)) {
      const want = list(b.folders, 100).map((f) => ({ user_id: a.user_id, account_id: a.id, provider_id: clip(String(f.provider_id), 300), name: clip(String(f.name), 200), color: null, kind: 'user' }))
      if (want.length) await db.from('mail_labels').upsert(want, { onConflict: 'account_id,provider_id' })
      const { data: have } = await db.from('mail_labels').select('id,provider_id').eq('account_id', a.id).eq('kind', 'user')
      const gone = (have || []).filter((l) => !want.some((w) => w.provider_id === l.provider_id)).map((l) => l.id)
      if (gone.length) await db.from('mail_labels').delete().in('id', gone)
    }
    // Orders are read from the text just sent; sender checks and logos follow in the background.
    if (add.length) after(scanOrders(db, acct, '', Date.now() + 30_000).then(() => checkSenders(a.user_id)).catch((e) => console.error('bridge after', (e as Error).message)))
    return { ok: true }
  }
  throw new HttpError(400, 'bad_op', 'Unknown request')
}
