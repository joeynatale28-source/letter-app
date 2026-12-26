// Letter's server side. One Edge Function, four doors:
//   GET  /mail/oauth/callback   Google / Microsoft send the browser back here after sign-in (no JWT: checked by state)
//   POST /mail/oauth/start      the signed-in app asks for a provider sign-in URL
//   POST /mail/api              the signed-in app: config, sync now, open a message, read/star/archive/trash, remove account
//   POST /mail/cron             the scheduled job (pg_cron, every 2 minutes), authenticated by a secret kept in Vault
// Provider tokens never leave this function. OAuth (MCP) tokens are refused here: Muse goes through mail-mcp, which
// has no send tool.
import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { vacationReplies } from './vacation.ts'
import { letterAi } from './ai.ts'
import { htmlToText } from './send.ts'
import { admin, json, CORS, HttpError, ConfigError, ProviderError, env, missing, need, REDIRECT_URI, clip, open } from './util.ts'
import * as OAuth from './oauth.ts'
import { syncAccount, syncMany, accessToken, pruneRuns, type Account } from './sync.ts'
import * as P from './providers.ts'
import { sendMail, oneClick, parseListUnsub, type Outgoing } from './send.ts'
import { triage } from './triage.ts'
import { verify, VERSION as CHECK_VERSION } from './verify.ts'
import * as M from './imap-mail.ts'
import { connect as imapConnect, detect as imapDetect, reach } from './imap-setup.ts'
import { toB64 } from './imap.ts'
import { bridgeApi, pair, isBridge, ask, answer, online, OFFLINE } from './bridge.ts'
import { assistantSend } from './assistant.ts'

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void }
const waitUntil = (p: Promise<unknown>) => { try { EdgeRuntime.waitUntil(p) } catch { /* local */ } }
const ACCT_COLS = 'id,user_id,provider,email,status,sync_state,scopes,created_at,server'

async function userOf(req: Request, db: ReturnType<typeof admin>) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim()
  if (!token) throw new HttpError(401, 'no_session', 'Sign in to Letter first')
  try { const c = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); if (c.client_id) throw new HttpError(403, 'oauth_client', 'Connected assistants can’t use this endpoint') } catch (e) { if (e instanceof HttpError) throw e }
  // Checked with Supabase once a minute per session, not on every request.
  const seen = sessions.get(token)
  if (seen && seen.until > Date.now()) return seen.uid
  const { data, error } = await db.auth.getUser(token)
  if (error || !data?.user) { sessions.delete(token); throw new HttpError(401, 'bad_session', 'Your session expired. Sign in again.') }
  if (sessions.size > 200) sessions.clear()
  sessions.set(token, { uid: data.user.id, until: Date.now() + 60_000 })
  return data.user.id
}
const sessions = new Map<string, { uid: string; until: number }>()
// The scheduler's secret lives in Vault. It is read once per running copy, and again only when it doesn't match.
let vault = '', vaultAt = 0
async function fromScheduler(req: Request, db: ReturnType<typeof admin>) {
  const sent = req.headers.get('x-letter-cron') || ''
  if (!sent) return false
  if (sent !== vault && Date.now() - vaultAt > 5_000) { const { data } = await db.rpc('mail_cron_secret'); vault = typeof data === 'string' ? data : ''; vaultAt = Date.now() }
  return vault.length >= 32 && sent === vault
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
// A copy saved with the wrong character set is fetched again.
const garbled = (c: any) => /Â[\s\u00a0©®·»«]|â€|Ã[©¨¢¼¶±]/.test((c.html || '') + (c.text || ''))
async function body(db: ReturnType<typeof admin>, uid: string, id: string) {
  const [{ data: cached }, { m, a }] = await Promise.all([db.from('mail_bodies').select('html,text').eq('message_id', id).eq('user_id', uid).maybeSingle(), ownMessage(db, uid, id)])
  if (cached && (!garbled(cached) || isBridge(a))) return { html: cached.html, text: cached.text, attachments: m.attachments }
  if (isBridge(a)) throw new HttpError(409, 'bridge_offline', 'Letter Bridge on your Mac hasn’t sent this message’s text yet. It will once it is connected.')
  return fetchBody(db, uid, m, a, await accessToken(db, a))
}
// Several messages at once, for the ones likely to be opened next: two reads for all the saved copies, and only
// messages never opened before go to the provider. What can't be read is left out and opens the ordinary way.
async function bodies(db: ReturnType<typeof admin>, uid: string, list: unknown) {
  const ids = [...new Set((Array.isArray(list) ? list : []).map(String).filter((x) => /^[0-9a-f-]{36}$/i.test(x)))].slice(0, 20)
  if (!ids.length) return { bodies: {} }
  const [{ data: rows }, { data: kept }] = await Promise.all([
    db.from('mail_messages').select('id,account_id,provider_id,attachments,has_attachments,is_invite').eq('user_id', uid).in('id', ids),
    db.from('mail_bodies').select('message_id,html,text').eq('user_id', uid).in('message_id', ids),
  ])
  const have = new Map((kept || []).filter((k) => !garbled(k)).map((k) => [k.message_id, k]))
  const out: Record<string, unknown> = {}, left: any[] = []
  for (const m of rows || []) { const k = have.get(m.id); if (k) out[m.id] = { html: k.html, text: k.text, attachments: m.attachments }; else left.push(m) }
  if (left.length) {
    const { data: accts } = await db.from('mail_accounts').select(ACCT_COLS).eq('user_id', uid).neq('status', 'reauth').in('id', [...new Set(left.map((m) => m.account_id))])
    await Promise.all((accts || []).map(async (a: any) => {
      try {
        const token = await accessToken(db, a as Account), mine = left.filter((m) => m.account_id === a.id)
        let i = 0
        const all = () => Promise.all([one(), one(), one(), one()])
        const one = async () => { while (i < mine.length) { const m = mine[i++]; try { out[m.id] = await fetchBody(db, uid, m, a as Account, token) } catch { /* opens the ordinary way */ } } }
        await (a.provider === 'imap' ? M.withImap(a as Account, token, all) : all())
      } catch { /* this account can't be read now */ }
    }))
  }
  return { bodies: out }
}
async function fetchBody(db: ReturnType<typeof admin>, uid: string, m: any, a: Account, token: string) {
  const id = m.id
  let html = '', text = '', atts: any[] = [], invite = false
  if (a.provider === 'gmail') {
    const full = await P.gmailFull(token, m.provider_id)
    const w = P.gmailWalk(full.payload || {})
    html = w.html; text = w.text
    for (const part of w.atts.filter((x: any) => x.bodyPart)) {
      const d = await P.gmailAttachment(token, m.provider_id, part.id); const s = P.decodeBytes(fromB64url(d.data || ''), 'utf-8')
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
  } else if (a.provider === 'imap') {
    ({ html, text, atts, invite } = await M.imapBody(a, token, m.provider_id, INLINE_BUDGET))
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
  if (JSON.stringify(atts) !== JSON.stringify(m.attachments || []) || !!m.has_attachments !== atts.length > 0 || !!m.is_invite !== !!invite) await db.from('mail_messages').update({ attachments: atts, has_attachments: atts.length > 0, is_invite: !!invite }).eq('id', id)
  return { html, text, attachments: atts }
}
const fromB64url = (s: string) => { const t = s.replace(/-/g, '+').replace(/_/g, '/'); return Uint8Array.from(atob(t + '='.repeat((4 - (t.length % 4)) % 4)), (c) => c.charCodeAt(0)) }

async function attachment(db: ReturnType<typeof admin>, uid: string, id: string, attId: string) {
  const { m, a } = await ownMessage(db, uid, id)
  const meta = (m.attachments || []).find((x: any) => x.id === attId)
  if (!meta) throw new HttpError(404, 'no_attachment', 'That attachment isn’t on this message')
  if (meta.size > 25 * 1024 * 1024) throw new HttpError(413, 'too_big', 'Attachments over 25 MB open in Gmail or Outlook for now')
  const token = await accessToken(db, a)
  if (isBridge(a)) {
    if (!online(a)) throw new HttpError(409, 'bridge_offline', OFFLINE)
    const r = await answer(db, await ask(db, a, 'attachment', { provider_id: m.provider_id, num: attId }), 'Opening the attachment')
    return { name: meta.name, mime: meta.mime, data: String(r.data || '') }
  }
  if (a.provider === 'gmail') { const d = await P.gmailAttachment(token, m.provider_id, attId); return { name: meta.name, mime: meta.mime, data: String(d.data || '').replace(/-/g, '+').replace(/_/g, '/') } }
  if (a.provider === 'imap') return { name: meta.name, mime: meta.mime, data: toB64(await M.imapAttachment(a, token, m.provider_id, attId)) }
  const d = await P.graphGet(token, `/me/messages/${m.provider_id}/attachments/${attId}`)
  return { name: meta.name, mime: meta.mime, data: d.contentBytes || '' }
}

// ---------- Read / star / move: the provider first, then Letter's copy ----------
const MOVES = ['inbox', 'archive', 'trash', 'spam'] as const
async function modify(db: ReturnType<typeof admin>, uid: string, b: any) {
  const ids: string[] = Array.isArray(b.ids) ? b.ids.slice(0, 200) : []
  if (!ids.length) throw new HttpError(400, 'no_ids', 'ids is required')
  if (b.move && !MOVES.includes(b.move)) throw new HttpError(400, 'bad_move', 'move must be inbox, archive, trash or spam')
  const addL: string[] = Array.isArray(b.add_labels) ? b.add_labels.map(String).slice(0, 20) : []
  const remL: string[] = Array.isArray(b.remove_labels) ? b.remove_labels.map(String).slice(0, 20) : []
  const { data: rows } = await db.from('mail_messages').select('id,account_id,provider_id,folder,is_read,is_starred,labels,internet_id,from_email').eq('user_id', uid).in('id', ids)
  const byAcct = new Map<string, any[]>(); for (const r of rows || []) byAcct.set(r.account_id, [...(byAcct.get(r.account_id) || []), r])
  const done: string[] = [], failed: { id: string; error: string }[] = []
  for (const [aid, list] of byAcct) {
    const { data: a } = await db.from('mail_accounts').select(ACCT_COLS).eq('id', aid).single()
    if (!a) continue
    let token: string
    try { token = await accessToken(db, a as Account) } catch (e) { list.forEach((r) => failed.push({ id: r.id, error: a.status === 'reauth' ? 'reauth' : String((e as Error).message) })); continue }
    if (isBridge(a)) {
      // Letter's copy changes now; the Mac does the same in Proton when it next asks (within seconds if it is on).
      for (const r of list) {
        const patch: Record<string, unknown> = {}
        if (typeof b.read === 'boolean') patch.is_read = b.read
        if (typeof b.starred === 'boolean') patch.is_starred = b.starred
        if (b.move) { patch.folder = b.move; if (b.move !== 'archive') patch.labels = [] }
        if (addL.length) { patch.folder = 'archive'; patch.labels = [addL[addL.length - 1]] } else if (remL.length) patch.labels = (r.labels || []).filter((l: string) => !remL.includes(l))
        if (['inbox', 'archive', 'trash'].includes(b.move)) patch.snoozed_until = null
        if (b.move === 'inbox') patch.older = false
        if (Object.keys(patch).length) await db.from('mail_messages').update(patch).eq('id', r.id)
        done.push(r.id)
      }
      await ask(db, a as Account, 'modify', { ids: list.map((r) => r.provider_id), read: b.read, starred: b.starred, move: b.move, add_labels: addL, remove_labels: remL })
      continue
    }
    if (a.provider === 'imap') { try { await M.imapModify(db, a as Account, token, list, b, done, failed) } catch (e) { if (e instanceof ProviderError && e.auth) await needsSignIn(db, a as Account); list.forEach((r) => { if (!done.includes(r.id) && !failed.some((f) => f.id === r.id)) failed.push({ id: r.id, error: e instanceof ProviderError && e.auth ? 'reauth' : clip((e as Error).message, 200) }) }) } continue }
    // Six at a time: a large selection finishes quickly without crowding the provider.
    let next = 0
    const one = async () => { while (next < list.length) { const r = list[next++]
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
            if (b.move === 'inbox') patch.older = false   // brought back on purpose: it belongs in the Inbox
          }
          if (addL.length || remL.length) {
            add.push(...addL.filter((l) => /^Label_/.test(l))); rem.push(...remL.filter((l) => /^Label_/.test(l)))
            patch.labels = [...new Set([...(r.labels || []).filter((l: string) => !remL.includes(l)), ...addL])]
          }
          if (add.length || rem.length) await P.gmailModify(token, r.provider_id, add, rem)
        } else {
          const p: Record<string, unknown> = {}
          if (typeof b.read === 'boolean') { p.isRead = b.read; patch.is_read = b.read }
          if (typeof b.starred === 'boolean') { p.flag = { flagStatus: b.starred ? 'flagged' : 'notFlagged' }; patch.is_starred = b.starred }
          if (addL.length || remL.length) { const cats = [...new Set([...(r.labels || []).filter((l: string) => !remL.includes(l)), ...addL])].slice(0, 25); p.categories = cats; patch.labels = cats }
          if (Object.keys(p).length) await P.graphSend(token, 'PATCH', `/me/messages/${r.provider_id}`, p)
          if (b.move && b.move !== r.folder) {
            const dest = { inbox: 'inbox', archive: 'archive', trash: 'deleteditems', spam: 'junkemail' }[b.move as string]
            let moved: any
            try { moved = await P.graphSend(token, 'POST', `/me/messages/${r.provider_id}/move`, { destinationId: dest }) } catch (e) {
              // Some older Outlook.com mailboxes have no Archive folder. Make one (as Outlook itself does) instead of failing.
              if (!(b.move === 'archive' && e instanceof ProviderError && e.status === 404)) throw e
              await P.graphGet(token, `/me/messages/${r.provider_id}?$select=id`) // still 404 here = the message itself is gone
              const f = await P.graphSend(token, 'POST', '/me/mailFolders', { displayName: 'Archive' }).catch(async () => (await P.graphGet(token, `/me/mailFolders?$filter=displayName eq 'Archive'&$select=id`)).value?.[0])
              if (!f?.id) throw e
              moved = await P.graphSend(token, 'POST', `/me/messages/${r.provider_id}/move`, { destinationId: f.id })
            }
            if (moved?.id) patch.provider_id = moved.id
            patch.folder = b.move
            if (b.move === 'inbox') patch.older = false   // brought back on purpose: it belongs in the Inbox
          }
        }
        if (b.move === 'inbox' || b.move === 'archive' || b.move === 'trash') patch.snoozed_until = null
        if (Object.keys(patch).length) await db.from('mail_messages').update(patch).eq('id', r.id)
        done.push(r.id)
      } catch (e) {
        if (e instanceof ProviderError && e.status === 404) { await db.from('mail_messages').delete().eq('id', r.id); failed.push({ id: r.id, error: 'gone' }); continue }
        failed.push({ id: r.id, error: clip((e as Error).message, 200) })
      }
    } }
    await Promise.all(Array.from({ length: Math.min(6, list.length) }, one))
  }
  return { done, failed }
}

// ---------- Search beyond Letter's 60-day copy: ask Gmail / Outlook, keep what they find ----------
async function searchRemote(db: ReturnType<typeof admin>, uid: string, query: string, accountId: string | null) {
  const qtext = query.trim().slice(0, 300)
  if (!qtext) throw new HttpError(400, 'no_query', 'Type something to search for')
  let qa = db.from('mail_accounts').select(ACCT_COLS).eq('user_id', uid).neq('status', 'reauth')
  if (accountId) qa = qa.eq('id', accountId)
  const { data: accts } = await qa
  const out: { account_id: string; found: number; error?: string }[] = []
  await Promise.all((accts || []).filter((a: any) => !isBridge(a)).map(async (a: any) => {
    try {
      const token = await accessToken(db, a as Account)
      // "Older" means before what the first sync copied: 60 days before the account was connected.
      const since = new Date(Date.parse(a.created_at) - 60 * 864e5)
      const rows = a.provider === 'imap' ? await M.imapSearch(a as Account, token, qtext, since) : a.provider === 'gmail' ? await searchGmail(token, qtext, since) : await searchOutlook(db, a, token, qtext, since)
      // Only messages Letter doesn't have yet are added, marked older so the mailboxes themselves stay current.
      const have = new Set<string>()
      for (let i = 0; i < rows.length; i += 100) {
        const { data, error } = await db.from('mail_messages').select('provider_id').eq('account_id', a.id).in('provider_id', rows.slice(i, i + 100).map((r: any) => r.provider_id))
        if (error) throw error
        for (const r of data || []) have.add(r.provider_id)
      }
      const fresh = rows.filter((r: any) => !have.has(r.provider_id))
      if (fresh.length) {
        const now = new Date().toISOString()
        const { error } = await db.from('mail_messages').upsert(fresh.map(({ category: _hint, ...r }: any) => ({ ...r, user_id: a.user_id, account_id: a.id, synced_at: now, older: true, triaged: true })), { onConflict: 'account_id,provider_id', ignoreDuplicates: true })
        if (error) throw error
      }
      out.push({ account_id: a.id, found: fresh.length })
    } catch (e) { out.push({ account_id: a.id, found: 0, error: clip((e as Error).message, 200) }) }
  }))
  return { results: out, found: out.reduce((n, r) => n + r.found, 0) }
}
async function searchGmail(token: string, q: string, since: Date) {
  const words = q.replace(/\bin:(anywhere|any)\b/gi, 'in:anywhere')
  const list = await P.gmailList(token, /\b(before|older_than):/i.test(words) ? words : `${words} before:${Math.floor(+since / 1000)}`)
  const ids = (list.messages || []).slice(0, 50).map((m: any) => m.id)
  const rows: any[] = []
  for (let i = 0; i < ids.length; i += 10) rows.push(...(await Promise.all(ids.slice(i, i + 10).map(async (id: string) => { try { return P.gmailRow(await P.gmailMeta(token, id)) } catch { return null } }))).filter(Boolean))
  return rows
}
// Outlook's $search takes plain words; Letter's operators are turned into KQL (from:, to:, subject:, hasattachments:).
// It can't be limited by date together with words, so pages are followed until enough older matches are found.
async function searchOutlook(db: ReturnType<typeof admin>, a: any, token: string, q: string, since: Date) {
  const kql = q.replace(/\bhas:attachment\b/gi, 'hasattachments:true').replace(/\b(is|in|label|account|before|after|newer_than|older_than):\S+/gi, '').replace(/"/g, '').trim()
  if (!kql) return []
  const ids = await P.outlookFolderIds(token, a.sync_state)
  if (ids.changed) await db.from('mail_accounts').update({ sync_state: { ...(a.sync_state || {}), folderIds: ids.map } }).eq('id', a.id)
  const byId = Object.fromEntries(Object.entries(ids.map).map(([k, v]) => [v, k]))
  const found: any[] = []
  let url: string | null = `/me/messages?$search=${encodeURIComponent('"' + kql + '"')}&$top=50&$select=${P.GSELECT}`
  for (let page = 0; url && page < 8 && found.length < 50; page++) {
    const res: any = await P.graphGet(token, url)
    found.push(...(res.value || []).filter((m: any) => new Date(m.receivedDateTime || m.sentDateTime) < since))
    url = res['@odata.nextLink'] || null
  }
  return found.slice(0, 50).map((m: any) => P.graphRow(m, P.OUTLOOK_FOLDER_OF[byId[m.parentFolderId] as string] || 'archive'))
}

// Delete forever: Outlook only (Gmail needs full mailbox access, which Letter does not ask for). Only mail that the
// provider itself still has in Deleted Items or Junk is removed, so something restored elsewhere is never destroyed.
async function outlookGone(db: ReturnType<typeof admin>, uid: string, accountId: string) {
  const { data: a } = await db.from('mail_accounts').select(ACCT_COLS).eq('id', accountId).eq('user_id', uid).maybeSingle()
  if (!a || a.provider !== 'outlook') throw new HttpError(400, 'not_outlook', 'Letter can only delete Outlook mail forever')
  const token = await accessToken(db, a as Account)
  const ids = await P.outlookFolderIds(token, a.sync_state)
  if (ids.changed) await db.from('mail_accounts').update({ sync_state: { ...(a.sync_state || {}), folderIds: ids.map } }).eq('id', a.id)
  return { token, folders: ids.map as Record<string, string> }
}
async function purge(token: string, id: string) {
  try { await P.graphSend(token, 'POST', `/me/messages/${id}/permanentDelete`) } catch (e) {
    if (!(e instanceof ProviderError && [400, 404, 405, 501].includes(e.status))) throw e
    await P.graphSend(token, 'DELETE', `/me/messages/${id}`)
  }
}
// A token that may delete forever, for a Gmail account that was given that permission; null for Outlook.
async function gmailGone(db: ReturnType<typeof admin>, uid: string, accountId: string) {
  const { data: a } = await db.from('mail_accounts').select(ACCT_COLS).eq('id', accountId).eq('user_id', uid).maybeSingle()
  if (!a || a.provider !== 'gmail') return null
  if (!(a.scopes || []).includes(P.GOOGLE_FULL)) throw new HttpError(403, 'need_full_scope', `${a.email} hasn’t given Letter permission to delete mail forever.`)
  return await accessToken(db, a as Account)
}
async function imapAccount(db: ReturnType<typeof admin>, uid: string, accountId: string) {
  const { data: a } = await db.from('mail_accounts').select(ACCT_COLS).eq('id', accountId).eq('user_id', uid).eq('provider', 'imap').maybeSingle()
  return a ? { a: a as Account, token: await accessToken(db, a as Account) } : null
}
const needsSignIn = (db: ReturnType<typeof admin>, a: Account) => { const why = `${a.server?.imap?.host || 'The mail server'} no longer accepts the saved password. Sign in again to resume.`; return db.from('mail_accounts').update({ status: 'reauth', status_detail: why, last_error: why }).eq('id', a.id) }
async function deleteForever(db: ReturnType<typeof admin>, uid: string, b: any) {
  const ids: string[] = Array.isArray(b.ids) ? b.ids.slice(0, 200) : []
  if (!ids.length) throw new HttpError(400, 'no_ids', 'ids is required')
  const { data: rows } = await db.from('mail_messages').select('id,account_id,provider_id,folder').eq('user_id', uid).in('folder', ['trash', 'spam']).in('id', ids)
  const by = new Map<string, any[]>(); for (const r of rows || []) by.set(r.account_id, [...(by.get(r.account_id) || []), r])
  let deleted = 0, failed = 0
  for (const [aid, list] of by) {
    try {
      const im = await imapAccount(db, uid, aid)
      if (im) {
        const { gone } = await M.imapErase(im.a, im.token, list)
        if (gone.length) await db.from('mail_messages').delete().eq('user_id', uid).in('id', gone)
        deleted += gone.length; failed += list.length - gone.length
        continue
      }
      const g = await gmailGone(db, uid, aid)
      if (g) {
        const gone: any[] = []
        for (const r of list) {
          try {
            const m: any = await P.gmailWhere(g, r.provider_id)
            if (!(m.labelIds || []).some((l: string) => l === 'TRASH' || l === 'SPAM')) { failed++; continue }
            gone.push(r)
          } catch (e) { if (e instanceof ProviderError && e.status === 404) gone.push(r); else failed++ }
        }
        if (gone.length) {
          await P.gmailPurge(g, gone.map((r) => r.provider_id))
          await db.from('mail_messages').delete().eq('user_id', uid).in('id', gone.map((r) => r.id))
          deleted += gone.length
        }
        continue
      }
      const { token, folders } = await outlookGone(db, uid, aid)
      for (const r of list) {
        try {
          const m: any = await P.graphGet(token, `/me/messages/${r.provider_id}?$select=parentFolderId`)
          if (m.parentFolderId !== folders.deleteditems && m.parentFolderId !== folders.junkemail) { failed++; continue }
          await purge(token, r.provider_id)
        } catch (e) { if (!(e instanceof ProviderError && e.status === 404)) { failed++; continue } }
        await db.from('mail_messages').delete().eq('user_id', uid).eq('id', r.id)
        deleted++
      }
    } catch { failed += list.length }
  }
  return { deleted, failed }
}
async function emptyTrash(db: ReturnType<typeof admin>, uid: string, accountId: string) {
  const im = await imapAccount(db, uid, accountId)
  if (im) {
    const { n, more } = await M.imapErase(im.a, im.token)
    if (!more) await db.from('mail_messages').delete().eq('user_id', uid).eq('account_id', accountId).eq('folder', 'trash')
    return { deleted: n, more }
  }
  const g = await gmailGone(db, uid, accountId)
  if (g) {
    const res: any = await P.gmailTrashPage(g)
    const ids: string[] = (res.messages || []).map((m: any) => m.id)
    if (ids.length) await P.gmailPurge(g, ids)
    const more = !!res.nextPageToken
    if (!more) await db.from('mail_messages').delete().eq('user_id', uid).eq('account_id', accountId).eq('folder', 'trash')
    return { deleted: ids.length, more }
  }
  const { token } = await outlookGone(db, uid, accountId)
  const res: any = await P.graphGet(token, '/me/mailFolders/deleteditems/messages?$top=100&$select=id')
  let deleted = 0
  for (const m of res.value || []) {
    try { await purge(token, m.id); deleted++ } catch (e) { if (e instanceof ProviderError && e.status === 404) deleted++; else continue }
    await db.from('mail_messages').delete().eq('user_id', uid).eq('account_id', accountId).eq('provider_id', m.id)
  }
  const more = !!res['@odata.nextLink']
  if (!more && deleted === (res.value || []).length) await db.from('mail_messages').delete().eq('user_id', uid).eq('account_id', accountId).eq('folder', 'trash')
  return { deleted, more }
}

async function createLabel(db: ReturnType<typeof admin>, uid: string, accountId: string, name: string) {
  const nm = name.trim().slice(0, 100)
  if (!nm) throw new HttpError(400, 'no_name', 'Give the label a name')
  const { data: a } = await db.from('mail_accounts').select(ACCT_COLS).eq('id', accountId).eq('user_id', uid).maybeSingle()
  if (!a) throw new HttpError(404, 'no_account', 'No such account')
  let providerId = nm, color: string | null = null
  if (a.provider === 'gmail') {
    const token = await accessToken(db, a as Account)
    const l = await P.gmailCreateLabel(token, nm)
    providerId = l.id; color = l.color?.backgroundColor || null
  }
  if (a.provider === 'imap') {
    const r = await M.imapCreate(a as Account, await accessToken(db, a as Account), nm)
    await M.saveList(db, a as Account, r.st); providerId = r.box.name
  }
  const { data, error } = await db.from('mail_labels').upsert({ user_id: uid, account_id: a.id, provider_id: providerId, name: nm, color, kind: 'user' }, { onConflict: 'account_id,provider_id' }).select('id,account_id,provider_id,name,color,kind').single()
  if (error) throw error
  return data
}

// Rename or delete a label. Gmail changes the label itself. Outlook categories are names on messages, so the messages
// Letter has are updated.
async function editLabel(db: ReturnType<typeof admin>, uid: string, b: any) {
  const { data: l } = await db.from('mail_labels').select('id,account_id,provider_id,name,kind').eq('user_id', uid).eq('id', String(b.label_id || '')).maybeSingle()
  if (!l || l.kind !== 'user') throw new HttpError(404, 'no_label', 'No such label')
  const name = b.delete ? '' : String(b.name || '').trim().slice(0, 100)
  if (!b.delete && !name) throw new HttpError(400, 'no_name', 'Give the label a name')
  const { data: a } = await db.from('mail_accounts').select(ACCT_COLS).eq('id', l.account_id).eq('user_id', uid).single()
  const token = await accessToken(db, a as Account)
  if (a!.provider === 'imap') { await M.saveList(db, a as Account, await M.imapEditFolder(db, a as Account, token, l.provider_id, b.delete ? null : name)); return { ok: true } }
  const gmail = a!.provider === 'gmail'
  if (gmail) await P.gmailLabelEdit(token, l.provider_id, b.delete ? null : { name })
  const next = gmail ? l.provider_id : name
  if (!gmail || b.delete) {
    const { data: rows } = await db.from('mail_messages').select('id,provider_id,labels').eq('user_id', uid).eq('account_id', l.account_id).contains('labels', [l.provider_id]).limit(500)
    for (const m of rows || []) {
      const labels = [...new Set((m.labels || []).map((x: string) => (x === l.provider_id ? (b.delete ? '' : next) : x)).filter(Boolean))]
      if (!gmail) await P.graphSend(token, 'PATCH', `/me/messages/${m.provider_id}`, { categories: labels })
      await db.from('mail_messages').update({ labels }).eq('id', m.id)
    }
  }
  if (b.delete) await db.from('mail_labels').delete().eq('id', l.id)
  else await db.from('mail_labels').update({ name, provider_id: next }).eq('id', l.id)
  return { ok: true }
}
async function rawMail(db: ReturnType<typeof admin>, uid: string, id: string) {
  const { m, a } = await ownMessage(db, uid, id)
  const token = await accessToken(db, a)
  return { raw: a.provider === 'imap' ? await M.imapRaw(a, token, m.provider_id) : await P.rawMessage(token, a.provider, m.provider_id) }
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

// ---------- Sending ----------
const OUT_COLS = 'id,user_id,account_id,mode,ref_message_id,to_addrs,cc_addrs,bcc_addrs,subject,html,text,attachments,status,updated_at,send_at,source'
const fromDraft = (d: any): Outgoing => ({ account_id: d.account_id, mode: d.mode, ref_message_id: d.ref_message_id, to: d.to_addrs || [], cc: d.cc_addrs || [], bcc: d.bcc_addrs || [], subject: d.subject || '', html: d.html || '', text: d.text || '', attachments: d.attachments || [] })
async function sendDraft(db: ReturnType<typeof admin>, uid: string, draftId: string) {
  const { data: d } = await db.from('mail_drafts').select(OUT_COLS).eq('id', draftId).eq('user_id', uid).maybeSingle()
  if (!d) throw new HttpError(404, 'no_draft', 'That draft is gone. It may have been sent or deleted on another device.')
  if (d.status === 'sent') return { ok: true, already: true }
  // Claim it: only one send per draft, even with two tabs or the scheduler racing.
  const stale = new Date(Date.now() - 3 * 60_000).toISOString()
  const { data: claimed } = await db.from('mail_drafts').update({ status: 'sending', error: null, updated_at: new Date().toISOString() }).eq('id', d.id).or(`status.in.(draft,scheduled,failed),and(status.eq.sending,updated_at.lt.${stale})`).select('id')
  if (!claimed?.length) throw new HttpError(409, 'already_sending', 'This message is already being sent.')
  try {
    const r = await sendMail(db, uid, fromDraft(d))
    await db.from('mail_drafts').update({ status: 'sent', sent_at: new Date().toISOString(), sent_provider_id: r.id, error: null }).eq('id', d.id)
    waitUntil(syncAccount(db, r.account, 'send', 30_000).then(() => triage(db, modifyFor(db), uid)).catch(() => null))
    return { ok: true, id: r.id, thread: r.thread }
  } catch (e) {
    const msg = e instanceof HttpError ? e.message : e instanceof ProviderError ? (e.auth ? 'The account asked for a new sign-in. Sign in again, then send.' : 'Your mail service refused the message: ' + clip(e.message.replace(/^Provider error \d+: /, '').replace(/\s+/g, ' '), 240)) : clip((e as Error).message, 240)
    await db.from('mail_drafts').update({ status: 'failed', error: msg }).eq('id', d.id)
    throw e
  }
}
async function sendDue(db: ReturnType<typeof admin>, stop: number) {
  const { data } = await db.from('mail_drafts').select('id,user_id').eq('status', 'scheduled').lte('send_at', new Date().toISOString()).order('send_at').limit(20)
  let sent = 0
  for (const d of data || []) { if (Date.now() > stop) break; try { await sendDraft(db, d.user_id, d.id); sent++ } catch (e) { console.error('scheduled send', d.id, (e as Error).message) } }
  return sent
}
const modifyFor = (db: ReturnType<typeof admin>) => (uid: string, b: any) => modify(db, uid, b)

// ---------- Unsubscribe that cleans up: leave the list, clear the sender's mail, send the rest to Spam ----------
async function unsubscribe(db: ReturnType<typeof admin>, uid: string, b: any) {
  const { m, a } = await ownMessage(db, uid, String(b.message_id || ''))
  const sender = String(m.from_email || '').toLowerCase()
  if (!sender) throw new HttpError(400, 'no_sender', 'This message has no sender address')
  let header = m.list_unsub, post = m.list_unsub_post
  if (!header && a.provider === 'outlook') {
    try {
      const token = await accessToken(db, a)
      const h = (await P.graphGet(token, `/me/messages/${m.provider_id}?$select=internetMessageHeaders`)).internetMessageHeaders || []
      header = (h.find((x: any) => /^list-unsubscribe$/i.test(x.name)) || {}).value || null
      post = /one-click/i.test((h.find((x: any) => /^list-unsubscribe-post$/i.test(x.name)) || {}).value || '')
    } catch { /* fall through to the link in the body */ }
  }
  const L = parseListUnsub(header)
  let method = 'none', open_url: string | null = null, mailto: string | null = null
  if (L.http && post) { try { if (await oneClick(L.http)) method = 'one_click' } catch { /* below */ } }
  if (method === 'none' && L.mailto) {
    if (b.send_mailto) {
      const u = new URL(L.mailto.replace(/^mailto:/i, 'mailto://'))
      const to = decodeURIComponent(L.mailto.replace(/^mailto:/i, '').split('?')[0])
      await sendMail(db, uid, { account_id: a.id, to: [{ name: '', email: to }], subject: u.searchParams.get('subject') || 'unsubscribe', html: `<p>${(u.searchParams.get('body') || 'unsubscribe').replace(/[<>&]/g, '')}</p>` })
      method = 'mailto'
    } else mailto = decodeURIComponent(L.mailto.replace(/^mailto:/i, '').split('?')[0])
  }
  if (method === 'none' && L.http) { method = 'link'; open_url = L.http }
  if (method === 'none' && b.link && /^https:\/\//i.test(String(b.link))) { method = 'link'; open_url = String(b.link) }
  if (mailto && !b.send_mailto) return { needs_mailto: true, mailto, from: a.email }
  // Letter's own button is all or nothing: if the sender can't be told, no mail is moved and no rule is made.
  if (b.strict && method !== 'one_click' && method !== 'mailto') return { ok: false, unsupported: true, failed: !!(L.http && post) }
  // Safe unless asked: existing mail stays where it is and future mail is left alone.
  const cleanup = ['trash', 'archive', 'keep'].includes(b.cleanup) ? b.cleanup : 'keep'
  // "sender" or "domain": which future mail the Spam rule catches, and which existing mail the cleanup clears
  const target = b.scope === 'domain' && sender.includes('@') ? '@' + sender.split('@')[1] : sender
  const { data: old } = await db.from('mail_messages').select('id,folder').eq('user_id', uid).ilike('from_email', target.startsWith('@') ? '%' + target : target).in('folder', ['inbox', 'archive', 'spam']).limit(2000)
  let moved = 0
  const undo = (old || []).map((r) => ({ id: r.id, folder: r.folder }))
  if (cleanup !== 'keep' && undo.length) {
    const targets = undo.filter((r) => r.folder !== cleanup).map((r) => r.id)
    for (let i = 0; i < targets.length; i += 200) moved += (await modify(db, uid, { ids: targets.slice(i, i + 200), move: cleanup })).done.length
  }
  const spamRule = b.future_spam === true
  const { data: rule } = spamRule ? await db.from('mail_rules').insert({ user_id: uid, name: `Unsubscribed: ${target}`, match: { from: target }, actions: { spam: true }, created_by: 'unsubscribe' }).select('id').single() : { data: null }
  await db.from('mail_senders').upsert({ user_id: uid, address: target, kind: 'unsubscribed', name: clip(m.from_name, 200), rule_id: rule?.id || null, note: JSON.stringify({ method, cleanup, at: new Date().toISOString(), account_id: a.id, to: unsubTo(L, method), undo: cleanup === 'keep' ? [] : undo.slice(0, 2000) }) }, { onConflict: 'user_id,address,kind' })
  return { ok: true, method, open_url, sent_to: unsubTo(L, method), sender: target, moved, cleanup, total: undo.length, future_spam: spamRule }
}
// Who was told, without the personal token in the address.
function unsubTo(L: { http: string | null; mailto: string | null }, method: string) {
  try { return method === 'one_click' ? new URL(L.http!).hostname : method === 'mailto' ? decodeURIComponent(L.mailto!.replace(/^mailto:/i, '').split('?')[0]) : '' } catch { return '' }
}
// What unsubscribing would do, before doing it: the method and the exact address it goes to.
async function unsubscribeInfo(db: ReturnType<typeof admin>, uid: string, id: string) {
  const { m, a } = await ownMessage(db, uid, id)
  let header = m.list_unsub, post = m.list_unsub_post
  if (!header && a.provider === 'outlook') {
    try {
      const token = await accessToken(db, a)
      const h = (await P.graphGet(token, `/me/messages/${m.provider_id}?$select=internetMessageHeaders`)).internetMessageHeaders || []
      header = (h.find((x: any) => /^list-unsubscribe$/i.test(x.name)) || {}).value || null
      post = /one-click/i.test((h.find((x: any) => /^list-unsubscribe-post$/i.test(x.name)) || {}).value || '')
    } catch { /* no header */ }
  }
  const L = parseListUnsub(header)
  if (L.http && post) return { method: 'one_click', url: L.http }
  if (L.mailto) return { method: 'mailto', url: decodeURIComponent(L.mailto.replace(/^mailto:/i, '').split('?')[0]) }
  return { method: L.http ? 'link' : 'none', url: L.http }
}

// "This belongs in Updates": move every message from that sender and remember it for new mail.
async function setCategory(db: ReturnType<typeof admin>, uid: string, b: any) {
  const category = String(b.category || '')
  if (!['primary', 'updates', 'promotions'].includes(category)) throw new HttpError(400, 'bad_category', 'category must be primary, updates or promotions')
  const ids: string[] = Array.isArray(b.ids) ? b.ids.slice(0, 200) : []
  const { data: rows } = await db.from('mail_messages').select('from_email').eq('user_id', uid).in('id', ids)
  const from = [...new Set((rows || []).map((r) => String(r.from_email || '')).filter(Boolean))]
  if (!from.length) throw new HttpError(400, 'no_sender', 'Those messages have no sender address')
  const { data: set } = await db.from('mail_settings').select('prefs').eq('user_id', uid).maybeSingle()
  const prefs = (set?.prefs || {}) as Record<string, any>
  const by = { ...(prefs.categoryBySender || {}) }
  for (const f of from) by[f.toLowerCase()] = category
  const { error } = await db.from('mail_settings').upsert({ user_id: uid, prefs: { ...prefs, categoryBySender: by }, updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
  if (error) throw new HttpError(500, 'save_failed', 'Letter couldn’t remember that')
  await db.from('mail_messages').update({ category }).eq('user_id', uid).in('from_email', from)
  return { ok: true, senders: from, category, categoryBySender: by }
}

async function undoUnsubscribe(db: ReturnType<typeof admin>, uid: string, address: string) {
  const addr = address.toLowerCase().trim()
  const { data: row } = await db.from('mail_senders').select('*').eq('user_id', uid).eq('address', addr).eq('kind', 'unsubscribed').maybeSingle()
  if (!row) throw new HttpError(404, 'not_found', 'That sender isn’t on your unsubscribed list')
  let note: any = {}; try { note = JSON.parse(row.note || '{}') } catch { /* none */ }
  let restored = 0
  const byFolder = new Map<string, string[]>()
  for (const r of note.undo || []) byFolder.set(r.folder, [...(byFolder.get(r.folder) || []), r.id])
  for (const [folder, ids] of byFolder) for (let i = 0; i < ids.length; i += 200) restored += (await modify(db, uid, { ids: ids.slice(i, i + 200), move: folder })).done.length
  if (row.rule_id) await db.from('mail_rules').delete().eq('id', row.rule_id).eq('user_id', uid)
  await db.from('mail_senders').delete().eq('user_id', uid).eq('address', addr).eq('kind', 'unsubscribed')
  return { ok: true, restored }
}
// Block: future mail from this sender (or @domain) goes to Spam; existing Inbox mail from it moves there too (undo moves it back).
async function blockSender(db: ReturnType<typeof admin>, uid: string, b: any) {
  const addr = String(b.address || '').toLowerCase().trim()
  if (!/^(@[^\s@]+\.[^\s@]+|[^\s@]+@[^\s@]+\.[^\s@]+)$/.test(addr)) throw new HttpError(400, 'bad_address', 'Give an email address or @domain')
  const { data: rows } = await db.from('mail_messages').select('id,folder,from_email').eq('user_id', uid).eq('folder', 'inbox').limit(2000)
  const ids = (rows || []).filter((r) => { const e = String(r.from_email).toLowerCase(); return addr.startsWith('@') ? e.endsWith(addr) : e === addr }).map((r) => r.id)
  let moved = 0
  for (let i = 0; i < ids.length; i += 200) moved += (await modify(db, uid, { ids: ids.slice(i, i + 200), move: 'spam' })).done.length
  await db.from('mail_senders').delete().eq('user_id', uid).eq('address', addr).eq('kind', 'allow')
  await db.from('mail_senders').upsert({ user_id: uid, address: addr, kind: 'block', name: clip(b.name || '', 200), note: JSON.stringify({ undo: ids }) }, { onConflict: 'user_id,address,kind' })
  return { ok: true, address: addr, moved }
}
async function unblockSender(db: ReturnType<typeof admin>, uid: string, address: string) {
  const addr = address.toLowerCase().trim()
  const { data: row } = await db.from('mail_senders').select('note').eq('user_id', uid).eq('address', addr).eq('kind', 'block').maybeSingle()
  let ids: string[] = []; try { ids = JSON.parse(row?.note || '{}').undo || [] } catch { /* none */ }
  let restored = 0
  for (let i = 0; i < ids.length; i += 200) restored += (await modify(db, uid, { ids: ids.slice(i, i + 200), move: 'inbox' })).done.length
  await db.from('mail_senders').delete().eq('user_id', uid).eq('address', addr).eq('kind', 'block')
  return { ok: true, restored }
}
// Not spam: back to the Inbox, and the sender goes on your allowed list so it isn't flagged again.
// Undo one of Muse's logged actions (Settings → AI access → Activity).
async function undoMcp(db: ReturnType<typeof admin>, uid: string, id: string) {
  const { data: e } = await db.from('mail_mcp_audit').select('*').eq('user_id', uid).eq('id', id).maybeSingle()
  if (!e) throw new HttpError(404, 'no_entry', 'No such activity entry')
  if (e.undone_at) return { ok: true, already: true }
  const u = e.undo || {}
  if (!u || !Object.keys(u).length) throw new HttpError(400, 'no_undo', 'This action can’t be undone automatically')
  if (u.moves) { const by: Record<string, string[]> = {}; for (const m of u.moves) (by[m.folder] ||= []).push(m.id); for (const [f, ids] of Object.entries(by)) if ((MOVES as readonly string[]).includes(f)) await modify(db, uid, { ids, move: f }) }
  if (u.flags) for (const f of u.flags) await modify(db, uid, { ids: [f.id], ...('read' in f ? { read: !!f.read } : {}), ...('starred' in f ? { starred: !!f.starred } : {}) })
  if (u.snooze) for (const s of u.snooze) await db.from('mail_messages').update({ snoozed_until: s.snoozed_until || null }).eq('user_id', uid).eq('id', s.id)
  if (u.label) {
    const { data: rows } = await db.from('mail_messages').select('id,account_id').eq('user_id', uid).in('id', u.label.ids || [])
    const { data: labs } = await db.from('mail_labels').select('account_id,provider_id,name').eq('user_id', uid).ilike('name', u.label.name)
    const byA: Record<string, string[]> = {}; for (const r of rows || []) (byA[r.account_id] ||= []).push(r.id)
    for (const [aid, ids] of Object.entries(byA)) { const l = (labs || []).find((x) => x.account_id === aid); const lid = l?.provider_id || u.label.name; await modify(db, uid, { ids, [u.label.remove ? 'add_labels' : 'remove_labels']: [lid] }) }
  }
  if (u.draft) await db.from('mail_drafts').delete().eq('user_id', uid).eq('id', u.draft).in('status', ['draft', 'failed'])
  if (u.draft_prev) await db.from('mail_drafts').update({ subject: u.draft_prev.subject, html: u.draft_prev.html, attachments: u.draft_prev.attachments || [] }).eq('user_id', uid).eq('id', u.draft_prev.id).in('status', ['draft', 'failed'])
  if (u.rule) await db.from('mail_rules').delete().eq('user_id', uid).eq('id', u.rule)
  if (u.unblock) await unblockSender(db, uid, String(u.unblock))
  if (u.unsubscribe) await undoUnsubscribe(db, uid, String(u.unsubscribe))
  if (u.event) {
    // Takes back the one event Muse added to Daylight, leaving the rest of the calendar as it is.
    const { data: w } = await db.from('workspace_snapshots').select('payload,revision').eq('user_id', uid).maybeSingle()
    if (!w) throw new HttpError(404, 'no_calendar', 'Daylight has no calendar to remove it from')
    const events = ((w.payload as any)?.events || []).filter((x: any) => String(x.id) !== String(u.event))
    const { data: saved, error } = await db.from('workspace_snapshots').update({ payload: { ...(w.payload as any), events }, revision: w.revision + 1, updated_at: new Date().toISOString() }).eq('user_id', uid).eq('revision', w.revision).select('user_id')
    if (error || !saved?.length) throw new HttpError(409, 'busy', 'Daylight changed just now. Try Undo again.')
  }
  if (u.signature) await db.from('mail_accounts').update({ signature_html: u.signature.html }).eq('user_id', uid).eq('id', u.signature.account_id)
  if (u.settings) {
    const { data: s } = await db.from('mail_settings').select('prefs').eq('user_id', uid).maybeSingle()
    const { error } = await db.from('mail_settings').upsert({ user_id: uid, prefs: { ...((s?.prefs as any) || {}), ...u.settings, aiChange: { at: new Date().toISOString(), keys: Object.keys(u.settings) } } }, { onConflict: 'user_id' })
    if (error) throw new HttpError(500, 'save', 'Couldn’t put the settings back')
  }
  await db.from('mail_mcp_audit').update({ undone_at: new Date().toISOString() }).eq('id', e.id)
  return { ok: true }
}
async function notSpam(db: ReturnType<typeof admin>, uid: string, ids: string[]) {
  const r = await modify(db, uid, { ids, move: 'inbox' })
  const { data: rows } = await db.from('mail_messages').select('id,from_email,from_name').eq('user_id', uid).in('id', ids)
  for (const m of rows || []) {
    const e = String(m.from_email || '').toLowerCase(); if (!e) continue
    await db.from('mail_senders').delete().eq('user_id', uid).eq('address', e).eq('kind', 'block')
    await db.from('mail_senders').upsert({ user_id: uid, address: e, kind: 'allow', name: clip(m.from_name, 200) }, { onConflict: 'user_id,address,kind' })
  }
  await db.from('mail_messages').update({ risk: null }).eq('user_id', uid).in('id', ids)
  return r
}

function config() {
  return {
    redirect_uri: REDIRECT_URI,
    gmail: { ready: !missing('core').length && !missing('gmail').length, missing: [...missing('core'), ...missing('gmail')] },
    outlook: { ready: !missing('core').length && !missing('outlook').length, missing: [...missing('core'), ...missing('outlook')] },
    imap: { ready: !missing('core').length, missing: missing('core') },
    scheduled_sync: { ready: true, missing: [] },
    ai: !!env('ANTHROPIC_API_KEY'),
  }
}

// Every two minutes. A quiet run is three database calls in all: claim and save (syncMany), and one question about
// what else is waiting (mail_todo).
async function cron(db: ReturnType<typeof admin>) {
  const stop = Date.now() + 110_000
  const out = await syncMany(db, { trigger: 'cron', gapMs: 25_000, budgetMs: 45_000 })
  const { data: t, error } = await db.rpc('mail_todo', { p_check_version: String(CHECK_VERSION) })
  // If the question itself fails, do everything rather than nothing.
  const todo = (error || !t ? { send: true, triage: true, verify: true, vacation: true } : t) as Record<string, boolean>
  const minute = new Date().getUTCMinutes()
  const sent = todo.send ? await sendDue(db, stop - 3_000) : 0
  // Sender domains are looked at with new mail, and once an hour for the ones due again.
  const checking = todo.verify || minute < 2
  if (checking && Date.now() < stop - 30_000) { try { await verify(db, undefined, Math.min(25_000, stop - 20_000 - Date.now())) } catch (e) { console.error('verify', e) } }
  let tri: any = { triaged: 0 }
  if ((todo.triage || checking) && Date.now() < stop - 15_000) { try { tri = await triage(db, modifyFor(db)) } catch (e) { console.error('triage', e) } }
  if (todo.vacation && Date.now() < stop - 12_000) { try { await vacationReplies(db, stop - 6_000) } catch (e) { console.error('vacation', e) } }
  if (minute >= 30 && minute < 32) await pruneRuns(db)
  return { scheduled_sent: sent, triaged: tri.triaged, synced: out.length, results: out.map((r) => ({ id: r.id, ok: r.ok, added: r.added, changed: r.changed, removed: r.removed, error: r.error })) }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  const url = new URL(req.url)
  const path = url.pathname.replace(/^.*?\/mail(?=\/|$)/, '') || '/'
  const db = admin()
  try {
    if (path === '/oauth/callback' && req.method === 'GET') return await OAuth.callback(db, url, waitUntil)
    if (path === '/cron' && req.method === 'POST') {
      // MAIL_CRON_SECRET, if set, is accepted too, for calling the job by hand.
      const ok = (await fromScheduler(req, db)) || (!!env('MAIL_CRON_SECRET') && req.headers.get('x-letter-cron') === env('MAIL_CRON_SECRET'))
      if (!ok) return json({ error: 'forbidden' }, 403)
      need('core')
      return json(await cron(db))
    }
    if (req.method !== 'POST') return json({ error: 'not_found' }, 404)
    // The connector on the owner's Mac (Proton Bridge). It proves itself with its pairing code, not a session.
    if (path === '/bridge') { need('core'); return json(await bridgeApi(db, req, waitUntil, (u) => verify(db, u, 20_000))) }
    if (path === '/internal') {
      // Letter's MCP server (mail-mcp) asks for provider work it has already checked against your grant. Same Vault
      // secret as the scheduler. Sending (send_ai) checks the grant again itself, in assistant.ts.
      if (!(await fromScheduler(req, db))) return json({ error: 'forbidden' }, 403)
      const iu = req.headers.get('x-letter-user') || ''
      if (!/^[0-9a-f-]{36}$/.test(iu)) return json({ error: 'bad_user' }, 400)
      const ib = await req.json().catch(() => ({}))
      need('core')
      switch (ib.action) {
        case 'body': return json(await body(db, iu, String(ib.id || '')))
        case 'modify': return json(await modify(db, iu, ib))
        case 'reach': return json(await reach(ib))
        case 'create_label': return json(await createLabel(db, iu, String(ib.account_id || ''), String(ib.name || '')))
        case 'block_sender': return json(await blockSender(db, iu, ib))
        case 'unblock_sender': return json(await unblockSender(db, iu, String(ib.address || '')))
        case 'unsubscribe': return json(await unsubscribe(db, iu, { message_id: ib.message_id, cleanup: ib.cleanup, scope: ib.scope, send_mailto: false }))
        case 'undo_unsubscribe': return json(await undoUnsubscribe(db, iu, String(ib.address || '')))
        case 'not_spam': return json(await notSpam(db, iu, Array.isArray(ib.ids) ? ib.ids.slice(0, 200) : []))
        case 'send_ai': {
          const { account, ...sent } = await assistantSend(db, iu, ib)
          waitUntil(syncAccount(db, account, 'send', 30_000).then(() => triage(db, modifyFor(db), iu)).catch(() => null))
          return json(sent)
        }
        default: return json({ error: 'bad_action' }, 400)
      }
    }
    const uid = await userOf(req, db)
    const b = await req.json().catch(() => ({}))
    if (path === '/oauth/start') return json(await OAuth.start(db, uid, b))
    if (path !== '/api') return json({ error: 'not_found' }, 404)
    switch (b.action) {
      case 'config': return json(config())
      case 'sync': {
        need('core')
        // `auto` is an open tab checking by itself: it skips accounts synced moments ago and does no extra work when nothing came in.
        const res = await syncMany(db, { user: uid, account: b.account_id ? String(b.account_id) : undefined, trigger: b.auto ? 'auto' : 'manual', budgetMs: 40_000, gapMs: b.auto ? 25_000 : 0 })
        if (!b.auto || res.some((r) => r.added || r.changed)) {
          try { await triage(db, modifyFor(db), uid, 300) } catch (e) { console.error('triage', e) }
          waitUntil(verify(db, uid, 60_000).catch((e) => console.error('verify', e)))
        }
        return json({ ok: res.every((r) => r.ok), results: res.map((r) => ({ ok: r.ok, error: r.error, added: r.added, changed: r.changed, removed: r.removed })) })
      }
      case 'body': need('core'); return json(await body(db, uid, String(b.id || '')))
      case 'bodies': need('core'); return json(await bodies(db, uid, b.ids))
      case 'attachment': need('core'); return json(await attachment(db, uid, String(b.id || ''), String(b.att || '')))
      case 'modify': need('core'); return json(await modify(db, uid, b))
      case 'search_remote': need('core'); return json(await searchRemote(db, uid, String(b.q || ''), b.account_id ? String(b.account_id) : null))
      case 'create_label': need('core'); return json(await createLabel(db, uid, String(b.account_id || ''), String(b.name || '')))
      case 'edit_label': need('core'); return json(await editLabel(db, uid, b))
      case 'raw': need('core'); return json(await rawMail(db, uid, String(b.id || '')))
      case 'ai': need('core'); return json(await letterAi(db, uid, b, async (id) => { const x: any = await body(db, uid, id); return x.text || htmlToText(x.html || '') }))
      case 'delete_forever': need('core'); return json(await deleteForever(db, uid, b))
      case 'empty_trash': need('core'); return json(await emptyTrash(db, uid, String(b.account_id || '')))
      // Accounts on any other mail server: find its servers, try the sign-in, save it. imap_connect with account_id signs in again.
      case 'imap_detect': { const f = await imapDetect(String(b.email || '')); const { trust: _t, ...d } = f; return json(d) }
      case 'imap_test': need('core'); return json(await imapConnect(db, uid, b, false))
      case 'imap_connect': {
        need('core')
        const r = await imapConnect(db, uid, b, true)
        waitUntil(syncMany(db, { user: uid, account: r.account_id, trigger: 'connect', budgetMs: 100_000 }).then(() => triage(db, modifyFor(db), uid)).then(() => verify(db, uid, 30_000)).then(() => triage(db, modifyFor(db), uid)).catch((e) => console.error('first sync', (e as Error).message)))
        return json(r)
      }
      case 'bridge_pair': need('core'); return json(await pair(db, uid, b))
      case 'remove_account': return json(await removeAccount(db, uid, String(b.account_id || '')))
      case 'send': need('core'); return json(await sendDraft(db, uid, String(b.draft_id || '')))
      case 'unsubscribe': need('core'); return json(await unsubscribe(db, uid, b))
      case 'undo_unsubscribe': need('core'); return json(await undoUnsubscribe(db, uid, String(b.address || '')))
      case 'block_sender': need('core'); return json(await blockSender(db, uid, b))
      case 'unblock_sender': need('core'); return json(await unblockSender(db, uid, String(b.address || '')))
      case 'not_spam': need('core'); return json(await notSpam(db, uid, Array.isArray(b.ids) ? b.ids.slice(0, 200) : []))
      case 'unsubscribe_info': need('core'); return json(await unsubscribeInfo(db, uid, String(b.message_id || '')))
      case 'set_category': return json(await setCategory(db, uid, b))
      case 'retriage': {
        // Look at everything again, for example after the spam sensitivity changes.
        await db.from('mail_messages').update({ triaged: false }).eq('user_id', uid)
        return json(await triage(db, modifyFor(db), uid, 1000))
      }
      case 'verify': need('core'); return json(await verify(db, uid, 100_000, 400))
      case 'triage': need('core'); return json(await triage(db, modifyFor(db), uid, 500))
      case 'undo_mcp': need('core'); return json(await undoMcp(db, uid, String(b.id || '')))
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
