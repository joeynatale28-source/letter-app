// Letter's server side. One Edge Function, four doors:
//   GET  /mail/oauth/callback   Google / Microsoft send the browser back here after sign-in (no JWT: checked by state)
//   POST /mail/oauth/start      the signed-in app asks for a provider sign-in URL
//   POST /mail/api              the signed-in app: config, sync now, open a message, read/star/archive/trash, remove account
//   POST /mail/cron             the scheduled job (pg_cron, every 2 minutes), authenticated by a secret kept in Vault
// Provider tokens never leave this function. OAuth (MCP) tokens are refused here: Muse goes through mail-mcp, which
// has no send tool.
import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { admin, json, CORS, HttpError, ConfigError, ProviderError, env, missing, need, REDIRECT_URI, clip, open } from './util.ts'
import * as OAuth from './oauth.ts'
import { syncAccount, accessToken, pruneRuns, type Account } from './sync.ts'
import * as P from './providers.ts'

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void }
const waitUntil = (p: Promise<unknown>) => { try { EdgeRuntime.waitUntil(p) } catch { /* local */ } }
const ACCT_COLS = 'id,user_id,provider,email,status,sync_state,scopes'

async function userOf(req: Request, db: ReturnType<typeof admin>) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim()
  if (!token) throw new HttpError(401, 'no_session', 'Sign in to Letter first')
  try { const c = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); if (c.client_id) throw new HttpError(403, 'oauth_client', 'Connected assistants can’t use this endpoint') } catch (e) { if (e instanceof HttpError) throw e }
  const { data, error } = await db.auth.getUser(token)
  if (error || !data?.user) throw new HttpError(401, 'bad_session', 'Your session expired. Sign in again.')
  return data.user.id
}

async function ownMessage(db: ReturnType<typeof admin>, uid: string, id: string) {
  const { data: m } = await db.from('mail_messages').select('*').eq('id', id).eq('user_id', uid).maybeSingle()
  if (!m) throw new HttpError(404, 'no_message', 'That message is no longer here. It may have been moved or deleted.')
  const { data: a } = await db.from('mail_accounts').select(ACCT_COLS).eq('id', m.account_id).single()
  if (!a) throw new HttpError(404, 'no_account', 'That account was removed')
  if (a.status === 'reauth') throw new HttpError(409, 'reauth', `${a.email} needs you to sign in again before Letter can open its mail.`)
  return { m, a: a as Account }
}

// ---------- Opening a message: body, attachments, inline images ----------
const INLINE_BUDGET = 3 * 1024 * 1024
async function body(db: ReturnType<typeof admin>, uid: string, id: string) {
  const { data: cached } = await db.from('mail_bodies').select('html,text').eq('message_id', id).eq('user_id', uid).maybeSingle()
  const { m, a } = await ownMessage(db, uid, id)
  if (cached) return { html: cached.html, text: cached.text, attachments: m.attachments }
  const token = await accessToken(db, a)
  let html = '', text = '', atts: any[] = [], invite = false
  if (a.provider === 'gmail') {
    const full = await P.gmailFull(token, m.provider_id)
    const w = P.gmailWalk(full.payload || {})
    html = w.html; text = w.text
    for (const part of w.atts.filter((x: any) => x.bodyPart)) {
      const d = await P.gmailAttachment(token, m.provider_id, part.id); const s = new TextDecoder().decode(fromB64url(d.data || ''))
      if (part.mime === 'text/html' && !html) html = s; else if (!text) text = s
    }
    let used = 0
    for (const x of w.atts.filter((x: any) => x.inline && x.cid)) {
      if (x.size > INLINE_BUDGET - used) continue
      const data = x.data || (x.id ? (await P.gmailAttachment(token, m.provider_id, x.id)).data : '')
      if (!data) continue
      used += x.size
      html = html.split('cid:' + x.cid).join(`data:${x.mime};base64,${data.replace(/-/g, '+').replace(/_/g, '/')}`)
    }
    atts = w.atts.filter((x: any) => !x.bodyPart && !(x.inline && x.cid && html.includes('data:' + x.mime))).map((x: any) => ({ id: x.id, name: x.name, mime: x.mime, size: x.size, calendar: !!x.calendar }))
    invite = !!w.ics || atts.some((x) => x.calendar)
  } else {
    const msg = await P.graphGet(token, `/me/messages/${m.provider_id}?$select=body,hasAttachments`)
    if (/html/i.test(msg.body?.contentType || '')) html = msg.body?.content || ''; else text = msg.body?.content || ''
    if (msg.hasAttachments || /cid:/i.test(html)) {
      const list = await P.graphGet(token, `/me/messages/${m.provider_id}/attachments?$select=id,name,contentType,size,isInline`)
      let used = 0
      for (const x of list.value || []) {
        if (x.isInline && x.size < INLINE_BUDGET - used && /cid:/i.test(html)) {
          const full = await P.graphGet(token, `/me/messages/${m.provider_id}/attachments/${x.id}`)
          if (full.contentId && full.contentBytes) { used += x.size; html = html.split('cid:' + full.contentId).join(`data:${x.contentType};base64,${full.contentBytes}`); continue }
        }
        atts.push({ id: x.id, name: x.name, mime: String(x.contentType || '').toLowerCase(), size: x.size, calendar: /calendar|\.ics$/i.test(x.contentType + ' ' + x.name) })
      }
    }
    invite = m.is_invite || atts.some((x) => x.calendar)
  }
  html = clip(html, 2_000_000); text = clip(text, 500_000)
  await db.from('mail_bodies').upsert({ message_id: id, user_id: uid, html, text }, { onConflict: 'message_id' })
  await db.from('mail_messages').update({ attachments: atts, has_attachments: atts.length > 0, is_invite: invite }).eq('id', id)
  return { html, text, attachments: atts }
}
const fromB64url = (s: string) => { const t = s.replace(/-/g, '+').replace(/_/g, '/'); return Uint8Array.from(atob(t + '='.repeat((4 - (t.length % 4)) % 4)), (c) => c.charCodeAt(0)) }

async function attachment(db: ReturnType<typeof admin>, uid: string, id: string, attId: string) {
  const { m, a } = await ownMessage(db, uid, id)
  const meta = (m.attachments || []).find((x: any) => x.id === attId)
  if (!meta) throw new HttpError(404, 'no_attachment', 'That attachment isn’t on this message')
  if (meta.size > 25 * 1024 * 1024) throw new HttpError(413, 'too_big', 'Attachments over 25 MB open in Gmail or Outlook for now')
  const token = await accessToken(db, a)
  if (a.provider === 'gmail') { const d = await P.gmailAttachment(token, m.provider_id, attId); return { name: meta.name, mime: meta.mime, data: String(d.data || '').replace(/-/g, '+').replace(/_/g, '/') } }
  const d = await P.graphGet(token, `/me/messages/${m.provider_id}/attachments/${attId}`)
  return { name: meta.name, mime: meta.mime, data: d.contentBytes || '' }
}

// ---------- Read / star / move: the provider first, then Letter's copy ----------
const MOVES = ['inbox', 'archive', 'trash', 'spam'] as const
async function modify(db: ReturnType<typeof admin>, uid: string, b: any) {
  const ids: string[] = Array.isArray(b.ids) ? b.ids.slice(0, 200) : []
  if (!ids.length) throw new HttpError(400, 'no_ids', 'ids is required')
  if (b.move && !MOVES.includes(b.move)) throw new HttpError(400, 'bad_move', 'move must be inbox, archive, trash or spam')
  const { data: rows } = await db.from('mail_messages').select('id,account_id,provider_id,folder,is_read,is_starred').eq('user_id', uid).in('id', ids)
  const byAcct = new Map<string, any[]>(); for (const r of rows || []) byAcct.set(r.account_id, [...(byAcct.get(r.account_id) || []), r])
  const done: string[] = [], failed: { id: string; error: string }[] = []
  for (const [aid, list] of byAcct) {
    const { data: a } = await db.from('mail_accounts').select(ACCT_COLS).eq('id', aid).single()
    if (!a) continue
    let token: string
    try { token = await accessToken(db, a as Account) } catch (e) { list.forEach((r) => failed.push({ id: r.id, error: a.status === 'reauth' ? 'reauth' : String((e as Error).message) })); continue }
    for (const r of list) {
      try {
        const patch: Record<string, unknown> = {}
        if (a.provider === 'gmail') {
          const add: string[] = [], rem: string[] = []
          if (typeof b.read === 'boolean') { (b.read ? rem : add).push('UNREAD'); patch.is_read = b.read }
          if (typeof b.starred === 'boolean') { (b.starred ? add : rem).push('STARRED'); patch.is_starred = b.starred }
          if (b.move && b.move !== r.folder) {
            if (r.folder === 'trash') await P.gmailUntrash(token, r.provider_id)
            if (b.move === 'trash') await P.gmailTrash(token, r.provider_id)
            else if (b.move === 'archive') rem.push('INBOX', 'SPAM')
            else if (b.move === 'inbox') { add.push('INBOX'); rem.push('SPAM') }
            else if (b.move === 'spam') { add.push('SPAM'); rem.push('INBOX') }
            patch.folder = b.move
          }
          if (add.length || rem.length) await P.gmailModify(token, r.provider_id, add, rem)
        } else {
          const p: Record<string, unknown> = {}
          if (typeof b.read === 'boolean') { p.isRead = b.read; patch.is_read = b.read }
          if (typeof b.starred === 'boolean') { p.flag = { flagStatus: b.starred ? 'flagged' : 'notFlagged' }; patch.is_starred = b.starred }
          if (Object.keys(p).length) await P.graphSend(token, 'PATCH', `/me/messages/${r.provider_id}`, p)
          if (b.move && b.move !== r.folder) {
            const dest = { inbox: 'inbox', archive: 'archive', trash: 'deleteditems', spam: 'junkemail' }[b.move as string]
            const moved = await P.graphSend(token, 'POST', `/me/messages/${r.provider_id}/move`, { destinationId: dest })
            if (moved?.id) patch.provider_id = moved.id
            patch.folder = b.move
          }
        }
        if (b.move === 'inbox' || b.move === 'archive' || b.move === 'trash') patch.snoozed_until = null
        if (Object.keys(patch).length) await db.from('mail_messages').update(patch).eq('id', r.id)
        done.push(r.id)
      } catch (e) {
        if (e instanceof ProviderError && e.status === 404) { await db.from('mail_messages').delete().eq('id', r.id); failed.push({ id: r.id, error: 'gone' }); continue }
        failed.push({ id: r.id, error: clip((e as Error).message, 200) })
      }
    }
  }
  return { done, failed }
}

async function removeAccount(db: ReturnType<typeof admin>, uid: string, id: string) {
  const { data: a } = await db.from('mail_accounts').select('id,provider,email').eq('id', id).eq('user_id', uid).maybeSingle()
  if (!a) throw new HttpError(404, 'no_account', 'No such account')
  if (a.provider === 'gmail') {
    const { data: t } = await db.from('mail_account_tokens').select('refresh_enc').eq('account_id', id).maybeSingle()
    if (t) { try { await P.googleRevoke(await open(t.refresh_enc)) } catch { /* already revoked */ } }
  }
  const { error } = await db.from('mail_accounts').delete().eq('id', id)   // tokens, messages, bodies, labels cascade
  if (error) throw error
  return { removed: a.email }
}

function config() {
  return {
    redirect_uri: REDIRECT_URI,
    gmail: { ready: !missing('core').length && !missing('gmail').length, missing: [...missing('core'), ...missing('gmail')] },
    outlook: { ready: !missing('core').length && !missing('outlook').length, missing: [...missing('core'), ...missing('outlook')] },
    scheduled_sync: { ready: true, missing: [] },
  }
}

async function cron(db: ReturnType<typeof admin>) {
  const stop = Date.now() + 110_000
  const { data: accts } = await db.from('mail_accounts').select(ACCT_COLS).neq('status', 'reauth').order('last_sync_at', { ascending: true, nullsFirst: true }).limit(50)
  const out: any[] = []
  for (const a of accts || []) {
    if (Date.now() > stop - 5_000) break
    out.push({ id: a.id, ...(await syncAccount(db, a as Account, 'cron', Math.min(40_000, stop - Date.now()))) })
  }
  if (Math.random() < 0.05) await pruneRuns(db)
  return { synced: out.length, results: out.map((r) => ({ id: r.id, ok: r.ok, added: r.added, changed: r.changed, removed: r.removed, error: r.error })) }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  const url = new URL(req.url)
  const path = url.pathname.replace(/^.*?\/mail(?=\/|$)/, '') || '/'
  const db = admin()
  try {
    if (path === '/oauth/callback' && req.method === 'GET') return await OAuth.callback(db, url, waitUntil)
    if (path === '/cron' && req.method === 'POST') {
      // The scheduled job's secret lives in Vault (generated in the database, never seen by anyone). MAIL_CRON_SECRET,
      // if set, is accepted too, for calling the job by hand.
      const sent = req.headers.get('x-letter-cron') || ''
      const { data: vaultSecret } = await db.rpc('mail_cron_secret')
      const ok = !!sent && ((typeof vaultSecret === 'string' && vaultSecret.length >= 32 && sent === vaultSecret) || (!!env('MAIL_CRON_SECRET') && sent === env('MAIL_CRON_SECRET')))
      if (!ok) return json({ error: 'forbidden' }, 403)
      need('core')
      return json(await cron(db))
    }
    if (req.method !== 'POST') return json({ error: 'not_found' }, 404)
    const uid = await userOf(req, db)
    const b = await req.json().catch(() => ({}))
    if (path === '/oauth/start') return json(await OAuth.start(db, uid, b))
    if (path !== '/api') return json({ error: 'not_found' }, 404)
    switch (b.action) {
      case 'config': return json(config())
      case 'sync': {
        need('core')
        let q = db.from('mail_accounts').select(ACCT_COLS).eq('user_id', uid).neq('status', 'reauth')
        if (b.account_id) q = q.eq('id', b.account_id)
        const { data } = await q
        const res = await Promise.all((data || []).map((a) => syncAccount(db, a as Account, 'manual', 40_000)))
        return json({ ok: res.every((r) => r.ok), results: res.map((r) => ({ ok: r.ok, error: r.error, added: r.added, changed: r.changed, removed: r.removed })) })
      }
      case 'body': need('core'); return json(await body(db, uid, String(b.id || '')))
      case 'attachment': need('core'); return json(await attachment(db, uid, String(b.id || ''), String(b.att || '')))
      case 'modify': need('core'); return json(await modify(db, uid, b))
      case 'remove_account': return json(await removeAccount(db, uid, String(b.account_id || '')))
      default: return json({ error: 'bad_action', message: 'Unknown action' }, 400)
    }
  } catch (e) {
    if (e instanceof ConfigError) return json({ error: 'missing_config', missing: e.missing, message: e.message }, 503)
    if (e instanceof HttpError) return json({ error: e.code, message: e.message }, e.status)
    if (e instanceof ProviderError) return json({ error: e.auth ? 'reauth' : 'provider', message: e.auth ? 'The provider asked for a new sign-in for this account.' : clip(e.message, 300) }, e.auth ? 409 : 502)
    console.error(e)
    return json({ error: 'server', message: clip((e as Error)?.message || String(e), 300) }, 500)
  }
})
