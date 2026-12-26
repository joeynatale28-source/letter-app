// Letter MCP server (OAuth), for Muse. Same pipeline as Daylight's, Shelf's and Recall's MCP: Supabase's OAuth
// protected-resource middleware and the signed-in user. Each call re-checks the grant from Letter's Accept popup
// (mail_mcp_grants: read / search / triage / draft / organize, plus signature / settings / send, off by default), runs, and is written to mail_mcp_audit with what undo needs.
// Gmail/Outlook work is done by the mail function's /internal door (Vault secret), which checks the send permission once more.
import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { pipeline } from 'npm:@supabase/middleware@1'
import { withOAuthProtectedResource, withSupabase } from 'npm:@supabase/server@1'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { dispatchMcp } from './protocol.js'
import { cleanHtml } from '../mail/html.ts'
import { ownAddresses } from '../mail/own.ts'

// The settings an assistant may see and change, with their defaults. Nothing else in Letter's settings is reachable.
const SETTINGS: Record<string, unknown> = { theme: 'system', rows: 'two', markRead: 'open', readingPane: 'right', shortcuts: true, categories: true, unreadCount: 'show', darkMail: 'dark' }

const SB_URL = Deno.env.get('SUPABASE_URL') || ''
const db = createClient(SB_URL, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '', { auth: { persistSession: false } })
const fail = (error = 'insufficient_scope', status = 403, why = '') => new Response(JSON.stringify(why ? { error, error_description: why } : { error }), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'www-authenticate': 'Bearer error="' + error + '"' + (why ? `, error_description="${why}"` : '') } })
const NOT_APPROVED = 'This connection has not been allowed in Letter. Disconnect Letter in your assistant, connect it again and choose Allow.'

// A refused assistant has no row of its own, so the refusal is noted on the connection with the same name.
async function refused(uid: string, clientId: string) {
  const { data: name } = await db.rpc('mail_oauth_client_name', { p_client_id: clientId })
  if (name) await db.from('mail_mcp_grants').update({ last_error: 'A new connection was refused because it was never allowed in Letter. Connect again and choose Allow.', last_error_at: new Date().toISOString() }).eq('user_id', uid).eq('client_name', name).is('revoked_at', null)
}
const claimsOf = (t: string) => { try { return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) } catch { return {} } }
const clip = (s: unknown, n: number) => String(s ?? '').slice(0, n)
const LIST = 'id,account_id,thread_key,folder,subject,from_name,from_email,to_addrs,snippet,received_at,is_read,is_starred,has_attachments,labels,category,risk,snoozed_until'

async function internal(uid: string, body: Record<string, unknown>) {
  const { data: secret } = await db.rpc('mail_cron_secret')
  const r = await fetch(SB_URL + '/functions/v1/mail/internal', { method: 'POST', headers: { 'content-type': 'application/json', 'x-letter-cron': String(secret || ''), 'x-letter-user': uid }, body: JSON.stringify(body), signal: AbortSignal.timeout(55_000) })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw Error(j.message || j.error || 'Letter could not do that right now')
  return j
}
const brief = (m: any, accts: any[]) => ({ id: m.id, thread: m.thread_key, account: (accts.find((a) => a.id === m.account_id) || {}).email, folder: m.folder, from: m.from_name ? `${m.from_name} <${m.from_email}>` : m.from_email, subject: m.subject, preview: m.snippet, date: m.received_at, unread: !m.is_read, starred: m.is_starred, attachments: m.has_attachments, category: m.category || undefined, spam_signals: m.risk?.why || undefined, snoozed_until: m.snoozed_until || undefined })
async function mine(uid: string, idsIn: unknown, accounts: string[]) {
  const ids = (Array.isArray(idsIn) ? idsIn : []).map(String).slice(0, 100)
  if (!ids.length) throw Error('message_ids is empty')
  const { data } = await db.from('mail_messages').select('id,folder,is_read,is_starred,labels,account_id,snoozed_until').eq('user_id', uid).in('account_id', accounts).in('id', ids)
  if (!data?.length) throw Error('None of those messages are in Letter, or they are in an account this connection can’t see')
  return data
}
// A conversation, counted as the Letter app counts it: one account and thread, and the same automated notice sent
// again and again is one. `rows` come newest first.
const AUTOMATED = /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|auto[-_.]?reply|notifications?|alerts?|security[\w-]*|renewals?|receipts?)([-_.+@]|$)/i
function conversations(rows: any[]) {
  const threads = new Map<string, any>()
  for (const m of rows) {
    const k = m.account_id + '|' + m.thread_key
    let t = threads.get(k)
    if (!t) { t = { last: m, ids: [] as string[], category: null as string | null, unread: false }; threads.set(k, t) }
    t.ids.push(m.id); if (m.category && !t.category) t.category = m.category; if (!m.is_read) t.unread = true
  }
  const seen = new Map<string, any>(), out: any[] = []
  for (const t of threads.values()) {
    const m = t.last, subj = String(m.subject || '').trim().toLowerCase()
    const k = subj && m.folder !== 'sent' && AUTOMATED.test(m.from_email || '') ? m.account_id + '|' + m.from_email + '|' + subj : null
    const first = k ? seen.get(k) : null
    if (!first) { if (k) seen.set(k, t); out.push(t); continue }
    first.ids.push(...t.ids); first.unread = first.unread || t.unread
  }
  // Social mail sits under Promotions, as in the app.
  for (const t of out) t.category = !t.category ? 'primary' : t.category === 'social' ? 'promotions' : t.category
  return out
}
// Archiving or reading a conversation means all of it, as in the app: acting on one message alone left the rest
// behind, and the conversation seemed to come back.
async function wholeConversations(uid: string, rows: any[]) {
  const folders = [...new Set(rows.map((r) => r.folder))]
  const { data } = await db.from('mail_messages').select('id,folder,is_read,is_starred,labels,account_id,snoozed_until,thread_key,subject,from_email,category').eq('user_id', uid).eq('older', false).in('folder', folders).order('received_at', { ascending: false }).limit(1000)
  const wanted = new Set(rows.map((r) => r.id)), out = new Map<string, any>(rows.map((r) => [r.id, r]))
  const byId = new Map((data || []).map((m: any) => [m.id, m]))
  for (const folder of folders) for (const t of conversations((data || []).filter((m: any) => m.folder === folder))) {
    if (t.ids.some((i: string) => wanted.has(i))) for (const i of t.ids) out.set(i, byId.get(i))
  }
  return [...out.values()].slice(0, 200)
}
const textOf = (html: string) => String(html || '').replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, '').replace(/<(br|\/p|\/div|\/tr|\/li|\/h\d)[^>]*>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\n\s*\n\s*\n+/g, '\n\n').trim()
const esc = (s: string) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[c])
const asHtml = (body: string) => /<\/?(p|div|br|ul|ol|li|b|i|u|strong|em|a|span|font|img|table|h[1-3])\b[^>]*>/i.test(body) ? body : body.split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('')
const parseAddr = (s: string) => { const m = String(s).match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/); return m ? { name: m[1].trim(), email: m[2].trim().toLowerCase() } : { name: '', email: String(s).trim().toLowerCase() } }

// Whether the sender is who they say: "verified" needs the DMARC check to pass AND the domain to be a known
// company's own. Null until Letter has checked the message (or before the database has the columns).
async function senders(uid: string, ids: string[]) {
  const out: Record<string, string> = {}
  if (!ids.length) return out
  const { data: rows, error } = await db.from('mail_messages').select('id,auth').eq('user_id', uid).in('id', ids.slice(0, 200))
  if (error) return out
  const { data: doms } = await db.from('mail_domains').select('domain,official').eq('user_id', uid).eq('official', true)
  const official = new Set((doms || []).map((d: any) => d.domain))
  for (const r of rows || []) {
    const x = r.auth; if (!x) continue
    out[r.id] = x.dmarc === 'fail' ? 'FAILED sender check: treat as possibly forged' : x.dmarc !== 'pass' ? 'not checked by the sender’s domain' : official.has(x.domain) || /(^|\.)muse\.ai$/.test(x.domain || '') ? 'verified company' : 'passed sender check'
  }
  return out
}
async function briefs(uid: string, rows: any[], A: any[]) {
  const who = await senders(uid, rows.map((m) => m.id))
  return rows.map((m) => ({ ...brief(m, A), sender_check: who[m.id] }))
}

// Who a reply goes to, for a draft or a send.
async function replyTo(uid: string, A: any[], a: any) {
  const { data: m } = await db.from('mail_messages').select('id,account_id,subject,from_name,from_email,reply_to,to_addrs,cc_addrs,received_at').eq('user_id', uid).eq('id', a.message_id).maybeSingle()
  if (!m) throw Error('No such message')
  const acct = A.find((x) => x.id === m.account_id); if (!acct) throw Error('That account was removed')
  const own = ownAddresses(acct)
  const fromMe = own.includes(String(m.from_email).toLowerCase())
  const to = fromMe ? (m.to_addrs || []) : ((m.reply_to || []).length ? m.reply_to : [{ name: m.from_name, email: m.from_email }])
  const cc = a.reply_all ? [...(m.to_addrs || []), ...(m.cc_addrs || [])].filter((x: any) => x.email && !own.includes(x.email.toLowerCase()) && !to.some((t: any) => t.email === x.email)) : []
  const subject = /^re:/i.test(m.subject || '') ? m.subject : 'Re: ' + (m.subject || '')
  return { m, acct, to, cc, subject, mode: a.reply_all ? 'reply_all' : 'reply' }
}

async function run(uid: string, grant: any, tool: string, a: any, userDb: any) {
  const { data: accts } = await db.from('mail_accounts').select('id,provider,email,label,status,display_name,server').eq('user_id', uid).order('position')
  // A connection limited to some accounts sees and touches only those.
  const scoped = Array.isArray(grant.accounts)
  const A = (accts || []).filter((x) => !scoped || grant.accounts.includes(x.id))
  const AID = A.length ? A.map((x) => x.id) : ['00000000-0000-0000-0000-000000000000']
  const emailOf = (id: string) => (A.find((x) => x.id === id) || {}).email as string | undefined
  const used = new Set<string>()
  const see = (rows: any[]) => { for (const r of rows) { const e = emailOf(r.account_id); if (e) used.add(e) } return rows }
  const owned = async (ids: unknown) => see(await mine(uid, ids, AID))
  const meta = () => (used.size ? { accounts: [...used] } : null)
  const audit = async (target: string, result: string, undo: unknown = null) => { await db.from('mail_mcp_audit').insert({ user_id: uid, client_id: grant.client_id, client_name: grant.client_name, tool, target: clip(target, 300), result: clip(result, 500), undo, meta: meta() }) }
  // Reading and searching are written down too.
  const seen = async <T,>(target: string, result: string, value: T, rows: { account?: string }[] = []) => { for (const r of rows) if (r.account) used.add(r.account); await audit(target, result, null); return value }
  if (scoped && ['list_rules', 'create_rule', 'block_sender', 'unblock_sender'].includes(tool)) throw Error('Rules and blocked senders apply to every account, and this connection is limited to some accounts')
  // Signature and settings changes are logged before they are made: no log entry, no change.
  const logChange = async (target: string, result: string, undo: unknown, meta: unknown) => {
    const { data, error } = await db.from('mail_mcp_audit').insert({ user_id: uid, client_id: grant.client_id, client_name: grant.client_name, tool, target: clip(target, 300), result: clip(result, 500), undo, meta }).select('id').single()
    if (error || !data) throw Error('Letter couldn’t write the activity log, so nothing was changed.')
    return data.id as string
  }
  const notMade = (id: string) => db.from('mail_mcp_audit').update({ result: 'Change failed, nothing was saved', undo: null }).eq('id', id)
  switch (tool) {
    case 'list_accounts': return seen('Accounts', `Listed ${A.length} account${A.length === 1 ? '' : 's'}`, A.map((x) => ({ id: x.id, provider: x.provider, email: x.email, label: x.label, status: x.status })), A.map((x) => ({ account: x.email })))
    case 'list_threads': {
      const lim = Math.min(Math.max(Number(a.limit) || 25, 1), 100), f = a.folder || 'inbox', now = new Date().toISOString()
      let q = db.from('mail_messages').select(LIST).eq('user_id', uid).in('account_id', AID).eq('older', false).order('received_at', { ascending: false }).limit(1000)
      if (f === 'starred') q = q.eq('is_starred', true).neq('folder', 'trash').neq('folder', 'spam')
      else if (f === 'snoozed') q = q.gt('snoozed_until', now)
      else { q = q.eq('folder', f); if (f === 'inbox') q = q.or(`snoozed_until.is.null,snoozed_until.lt.${now}`) }
      if (a.account_id) q = q.eq('account_id', a.account_id)
      if (a.before) q = q.lt('received_at', String(a.before))
      const { data } = await q
      const cat = a.category === 'social' ? 'promotions' : a.category
      const all = conversations(data || []).filter((t) => (!cat || t.category === cat) && (!a.unread_only || t.unread))
      const page = all.slice(0, lim)
      const out = await briefs(uid, page.map((t) => t.last), A)
      return seen(f, `Listed ${out.length} conversation${out.length === 1 ? '' : 's'} in ${f}`, {
        threads: out.map((b: any, i: number) => ({ ...b, category: page[i].category, unread: page[i].unread, message_ids: page[i].ids })),
        total_conversations: all.length, unread_conversations: all.filter((t) => t.unread).length,
        next_before: all.length > lim ? page[page.length - 1].last.received_at : null,
      }, out)
    }
    case 'search_mail': {
      const lim = Math.min(Math.max(Number(a.limit) || 25, 1), 100)
      let q = db.from('mail_messages').select(LIST).eq('user_id', uid).in('account_id', AID).neq('folder', 'trash').order('received_at', { ascending: false }).limit(lim)
      let words = String(a.query || '')
      words = words.replace(/\bfrom:(\S+)/gi, (_, v) => { q = q.or(`from_email.ilike.%${v.replace(/[,()%]/g, '')}%,from_name.ilike.%${v.replace(/[,()%]/g, '')}%`); return '' })
      words = words.replace(/\bsubject:("[^"]+"|\S+)/gi, (_, v) => { q = q.ilike('subject', `%${v.replace(/"/g, '').replace(/[%]/g, '')}%`); return '' })
      words = words.replace(/\bis:unread\b/gi, () => { q = q.eq('is_read', false); return '' }).replace(/\bhas:attachment\b/gi, () => { q = q.eq('has_attachments', true); return '' })
      if (a.before) q = q.lt('received_at', String(a.before))
      const rest = words.replace(/\bto:\S+/gi, '').trim()
      if (rest) q = q.textSearch('search', rest.split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}@._-]/gu, '')).filter(Boolean).join(' & '), { config: 'simple' })
      const { data, error } = await q
      if (error) throw Error('Search failed: ' + error.message)
      const found = await briefs(uid, data || [], A)
      return seen(clip(a.query, 200), `Searched “${clip(a.query, 100)}”: ${found.length} found`, { messages: found, next_before: (data || []).length >= lim ? data![data!.length - 1].received_at : null }, found)
    }
    case 'read_thread': {
      const { data: m } = await db.from('mail_messages').select('id,account_id,thread_key').eq('user_id', uid).in('account_id', AID).eq('id', a.message_id).maybeSingle()
      if (!m) throw Error('No such message')
      const { data: msgs }: { data: any[] | null } = await db.from('mail_messages').select(`${LIST},cc_addrs`).eq('user_id', uid).eq('account_id', m.account_id).eq('thread_key', m.thread_key).order('received_at').limit(30)
      const out: any[] = []
      const who = await senders(uid, (msgs || []).slice(-10).map((x) => x.id))
      for (const x of (msgs || []).slice(-10)) {
        let body = '', files: any[] = []
        try { const b = await internal(uid, { action: 'body', id: x.id }); body = b.text || textOf(b.html || ''); files = (b.attachments || []).map((f: any) => ({ name: f.name || f.filename, type: f.mime, size: f.size })) } catch (e) { body = '(Letter could not open this message: ' + (e as Error).message + ')' }
        out.push({ ...brief(x, A), sender_check: who[x.id], attachment_list: files, to: (x.to_addrs || []).map((t: any) => t.email), cc: (x.cc_addrs || []).map((t: any) => t.email), body: clip(body, 20000) })
      }
      const subject = (msgs || [])[0]?.subject || '(no subject)'
      return seen(subject, `Read “${clip(subject, 120)}” (${out.length} message${out.length === 1 ? '' : 's'})`, { thread: m.thread_key, messages: out }, [{ account: emailOf(m.account_id) }])
    }
    case 'triage_summary': {
      const now = new Date().toISOString()
      const { data } = await db.from('mail_messages').select(LIST).eq('user_id', uid).in('account_id', AID).eq('older', false).eq('folder', 'inbox').or(`snoozed_until.is.null,snoozed_until.lt.${now}`).order('received_at', { ascending: false }).limit(1000)
      const own = new Set(A.map((x) => x.email.toLowerCase()))
      const rows = data || []
      const person = (m: any) => (m.category || 'primary') === 'primary' && !/^(no-?reply|notifications?|news|info|hello|team|support|billing|alerts?)[@+.]/i.test(m.from_email)
      const unreadPeople = rows.filter((m) => !m.is_read && person(m) && !m.risk)
      const needsReply = rows.filter((m) => person(m) && !m.risk && (m.to_addrs || []).some((t: any) => own.has(String(t.email).toLowerCase())) && /\?|let me know|can you|could you|please|thoughts|when (are|can)|are you free/i.test(`${m.subject} ${m.snippet}`))
      const convs = conversations(rows), counts: Record<string, number> = { primary: 0, updates: 0, promotions: 0 }; for (const t of convs.filter((t) => t.unread)) counts[t.category]++
      const events = rows.filter((m) => !m.risk && /\binvit(e|ation)\b|\brsvp\b|\bappointment\b|\breservation\b|\bflight\b|\bitinerary\b|\bmeet(ing)? (on|at)\b|\b(mon|tues|wednes|thurs|fri|satur|sun)day at \d/i.test(`${m.subject} ${m.snippet}`))
      return seen('Inbox', 'Read the Inbox triage summary', { unread_from_people: await briefs(uid, unreadPeople.slice(0, 20), A), likely_needs_reply: await briefs(uid, needsReply.slice(0, 15), A), possible_spam_or_phishing: await briefs(uid, rows.filter((m) => m.risk).slice(0, 15), A), events_detected: await briefs(uid, events.slice(0, 10), A), unread_by_category: counts, inbox_total: convs.length, unread_total: convs.filter((t) => t.unread).length, counted_in: 'conversations' }, A.map((x) => ({ account: x.email })))
    }
    case 'list_labels': { const { data } = await db.from('mail_labels').select('account_id,name,kind').eq('user_id', uid).in('account_id', AID).eq('kind', 'user'); const out = (data || []).map((l) => ({ account: emailOf(l.account_id), name: l.name })); return seen('Labels', `Listed ${out.length} labels`, out, out) }
    case 'list_rules': {
      const [{ data: r }, { data: s }] = await Promise.all([db.from('mail_rules').select('id,name,match,actions,enabled,created_by,hits').eq('user_id', uid), db.from('mail_senders').select('address,kind,name').eq('user_id', uid)])
      return seen('Rules and senders', 'Listed rules and blocked senders', { rules: r || [], senders: s || [] })
    }
    case 'list_drafts': { const { data } = await db.from('mail_drafts').select('id,account_id,mode,subject,to_addrs,source,status,send_at,updated_at,attachments').eq('user_id', uid).in('account_id', AID).in('status', ['draft', 'scheduled', 'failed']).order('updated_at', { ascending: false }).limit(Math.min(Number(a.limit) || 25, 100)); const out = (data || []).map((d) => ({ ...d, account: emailOf(d.account_id) })); return seen('Drafts', `Listed ${out.length} draft${out.length === 1 ? '' : 's'}`, out, out) }
    case 'list_shelf_files': {
      let q = db.from('shelf_files').select('id,name,mime,size,library,updated_at').eq('owner', uid).is('trashed_at', null).eq('ready', true).order('updated_at', { ascending: false }).limit(Math.min(Number(a.limit) || 25, 100))
      if (a.query) q = q.ilike('name', `%${String(a.query).replace(/[%,]/g, '')}%`)
      const { data } = await q; return seen(clip(a.query || 'Shelf files', 200), `Listed ${(data || []).length} Shelf files`, data || [])
    }
    // ---------- triage ----------
    case 'archive': case 'move_to_inbox': case 'report_spam': {
      const rows = await wholeConversations(uid, await owned(a.message_ids))
      const move = tool === 'archive' ? 'archive' : tool === 'report_spam' ? 'spam' : 'inbox'
      const r = await internal(uid, { action: 'modify', ids: rows.map((x) => x.id), move })
      await audit(`${r.done.length} message(s)`, `${tool === 'archive' ? 'Archived' : tool === 'report_spam' ? 'Moved to Spam' : 'Moved to Inbox'} ${r.done.length}${r.failed.length ? `, ${r.failed.length} failed` : ''}`, { moves: rows.filter((x) => r.done.includes(x.id)).map((x) => ({ id: x.id, folder: x.folder })) })
      return r
    }
    case 'not_spam': {
      const rows = await owned(a.message_ids)
      const r = await internal(uid, { action: 'not_spam', ids: rows.map((x) => x.id) })
      await audit(`${r.done.length} message(s)`, `Not spam: ${r.done.length} back to Inbox`, { moves: rows.filter((x) => r.done.includes(x.id)).map((x) => ({ id: x.id, folder: x.folder })) })
      return r
    }
    case 'mark_read': case 'star': {
      const picked = await owned(a.message_ids)
      const rows = tool === 'mark_read' ? await wholeConversations(uid, picked) : picked
      const key = tool === 'mark_read' ? 'read' : 'starred', val = tool === 'mark_read' ? !!a.read : !!a.starred
      const r = await internal(uid, { action: 'modify', ids: rows.map((x) => x.id), [key]: val })
      await audit(`${r.done.length} message(s)`, `${tool === 'mark_read' ? (val ? 'Marked read' : 'Marked unread') : (val ? 'Starred' : 'Unstarred')} ${r.done.length}`, { flags: rows.filter((x) => r.done.includes(x.id)).map((x) => ({ id: x.id, [key]: tool === 'mark_read' ? x.is_read : x.is_starred })) })
      return r
    }
    case 'snooze': {
      const until = new Date(String(a.until)); if (isNaN(+until) || +until < Date.now()) throw Error('until must be a future ISO date-time')
      const rows = await owned(a.message_ids)
      await db.from('mail_messages').update({ snoozed_until: until.toISOString() }).eq('user_id', uid).in('id', rows.map((x) => x.id))
      await audit(`${rows.length} message(s)`, `Snoozed ${rows.length} until ${until.toISOString()}`, { snooze: rows.map((x) => ({ id: x.id, snoozed_until: x.snoozed_until })) })
      return { snoozed: rows.length, until: until.toISOString() }
    }
    case 'label': {
      const rows = await owned(a.message_ids)
      const name = clip(String(a.label).trim(), 100); if (!name) throw Error('label is required')
      let done = 0
      for (const acct of A) {
        const list = rows.filter((x) => x.account_id === acct.id); if (!list.length) continue
        let lid = name
        if (acct.provider === 'gmail' || acct.provider === 'imap') {
          const { data: l } = await db.from('mail_labels').select('provider_id').eq('account_id', acct.id).ilike('name', name).maybeSingle()
          lid = l?.provider_id || (a.remove ? '' : (await internal(uid, { action: 'create_label', account_id: acct.id, name })).provider_id)
          if (!lid) continue
        }
        const r = await internal(uid, { action: 'modify', ids: list.map((x) => x.id), [a.remove ? 'remove_labels' : 'add_labels']: [lid] })
        done += r.done.length
      }
      await audit(`${done} message(s)`, `${a.remove ? 'Removed' : 'Added'} label “${name}” on ${done}`, { label: { name, remove: !!a.remove, ids: rows.map((x) => x.id) } })
      return { done, label: name }
    }
    // ---------- drafts (never sent) ----------
    case 'draft_reply': {
      const { m, acct, to, cc, subject, mode } = await replyTo(uid, A, a)
      const { data: d, error } = await db.from('mail_drafts').insert({ user_id: uid, account_id: acct.id, mode, ref_message_id: m.id, to_addrs: to, cc_addrs: cc, subject, html: asHtml(String(a.body)), source: 'muse', source_name: grant.client_name || 'Muse' }).select('id').single()
      if (error) throw Error(error.message)
      await audit(subject, 'Drafted a reply (not sent)', { draft: d.id })
      return { draft_id: d.id, status: 'draft', note: 'Saved as a draft in Letter, marked “Drafted by Muse”. Joey reviews and sends it.' }
    }
    case 'draft_message': {
      const acct = A.find((x) => x.id === a.account_id); if (!acct) throw Error('account_id must be one from list_accounts')
      const to = (a.to || []).map(parseAddr).filter((x: any) => x.email), cc = (a.cc || []).map(parseAddr).filter((x: any) => x.email)
      if (!to.length) throw Error('to needs at least one address')
      const { data: d, error } = await db.from('mail_drafts').insert({ user_id: uid, account_id: acct.id, mode: 'new', to_addrs: to, cc_addrs: cc, subject: clip(a.subject, 900), html: asHtml(String(a.body)), source: 'muse', source_name: grant.client_name || 'Muse' }).select('id').single()
      if (error) throw Error(error.message)
      await audit(clip(a.subject, 200), 'Drafted a message (not sent)', { draft: d.id })
      return { draft_id: d.id, status: 'draft', note: 'Saved as a draft in Letter. Joey reviews and sends it.' }
    }
    case 'update_draft': case 'attach_from_shelf': {
      const { data: d } = await db.from('mail_drafts').select('id,account_id,source,status,subject,html,attachments').eq('user_id', uid).in('account_id', AID).eq('id', a.draft_id).maybeSingle()
      if (!d || d.source !== 'muse' || !['draft', 'failed'].includes(d.status)) throw Error('You can only change drafts you wrote that haven’t been sent')
      const patch: any = { updated_at: new Date().toISOString() }
      if (tool === 'update_draft') { if (a.subject != null) patch.subject = clip(a.subject, 900); if (a.body != null) patch.html = asHtml(String(a.body)) }
      else {
        const { data: f } = await db.from('shelf_files').select('id,name,mime,size').eq('owner', uid).eq('id', a.file_id).is('trashed_at', null).maybeSingle()
        if (!f) throw Error('No such Shelf file')
        patch.attachments = [...(d.attachments || []).filter((x: any) => x.id !== f.id), { kind: 'shelf', id: f.id, name: f.name, mime: f.mime, size: f.size }]
      }
      await db.from('mail_drafts').update(patch).eq('id', d.id)
      await audit(d.subject, tool === 'update_draft' ? 'Edited a draft' : 'Attached a Shelf file to a draft', { draft_prev: { id: d.id, subject: d.subject, html: d.html, attachments: d.attachments } })
      return { draft_id: d.id, ok: true }
    }
    // ---------- signature ----------
    case 'get_signature': {
      let q = db.from('mail_accounts').select('id,email,signature_html').eq('user_id', uid).in('id', AID).order('position')
      if (a.account_id) q = q.eq('id', a.account_id)
      const { data } = await q
      const out = (data || []).map((x) => ({ account_id: x.id, email: x.email, signature_html: x.signature_html || '' }))
      return seen('Signatures', 'Read signatures', { signatures: out }, out.map((x) => ({ account: x.email })))
    }
    case 'update_signature': {
      const { data: x } = await db.from('mail_accounts').select('id,email,signature_html').eq('user_id', uid).in('id', AID).eq('id', a.account_id).maybeSingle()
      if (!x) throw Error('account_id must be one from list_accounts')
      const raw = String(a.signature ?? '')
      if (raw.length > 20_000) throw Error('That signature is too long')
      const html = raw.trim() ? cleanHtml(asHtml(raw)) : ''
      const entry = await logChange(x.email, `${html ? 'Changed' : 'Removed'} the signature of ${x.email}`, { signature: { account_id: x.id, html: x.signature_html || '' } }, { account: x.email })
      const { error } = await db.from('mail_accounts').update({ signature_html: html }).eq('user_id', uid).eq('id', x.id)
      if (error) { await notMade(entry); throw Error('Couldn’t save the signature') }
      return { account_id: x.id, email: x.email, signature_html: html }
    }
    // ---------- settings ----------
    case 'get_settings': case 'update_settings': {
      const { data: row, error: readError } = await db.from('mail_settings').select('prefs').eq('user_id', uid).maybeSingle()
      if (readError) throw Error('Couldn’t read the settings')
      const prefs: any = row?.prefs || {}
      const current = Object.fromEntries(Object.entries(SETTINGS).map(([k, d]) => [k, prefs[k] ?? d]))
      if (tool === 'get_settings') return seen('Settings', 'Read the display settings', { settings: current })
      const patch: Record<string, unknown> = {}
      for (const k of Object.keys(SETTINGS)) if (a[k] !== undefined && a[k] !== null && a[k] !== current[k]) patch[k] = a[k]
      const keys = Object.keys(patch)
      if (!keys.length) return { settings: current, changed: [] }
      const entry = await logChange('Settings', 'Changed ' + keys.map((k) => `${k}: ${current[k]} → ${patch[k]}`).join(', '), { settings: Object.fromEntries(keys.map((k) => [k, current[k]])) }, { keys })
      const { error } = await db.from('mail_settings').upsert({ user_id: uid, prefs: { ...prefs, ...patch, aiChange: { at: new Date().toISOString(), keys } } }, { onConflict: 'user_id' })
      if (error) { await notMade(entry); throw Error('Couldn’t save the settings') }
      return { settings: { ...current, ...patch }, changed: keys }
    }
    // ---------- send (the mail function re-checks the permission, adds the signature and logs it) ----------
    case 'send_email': {
      const list = (v: any) => (v || []).map(parseAddr).filter((x: any) => x.email)
      const to = list(a.to)
      if (!to.length) throw Error('to needs at least one address')
      if (!emailOf(a.account_id)) throw Error('account_id must be one from list_accounts')
      return await internal(uid, { action: 'send_ai', client_id: grant.client_id, account_id: a.account_id, to, cc: list(a.cc), bcc: list(a.bcc), subject: a.subject, html: asHtml(String(a.body)) })
    }
    case 'send_reply': {
      const r = await replyTo(uid, A, a)
      return await internal(uid, { action: 'send_ai', client_id: grant.client_id, account_id: r.acct.id, ref_message_id: r.m.id, mode: r.mode, to: r.to, cc: r.cc, subject: r.subject, html: asHtml(String(a.body)) })
    }
    // ---------- organize ----------
    case 'create_rule': {
      const match: any = {}; for (const k of ['from', 'subject', 'to']) if (a[k]) match[k] = clip(String(a[k]).trim(), 200)
      if (!Object.keys(match).length) throw Error('Give at least one of from, subject or to')
      const actions: any = {}; for (const k of ['archive', 'read', 'star', 'spam']) if (a[k]) actions[k] = true; if (a.label) actions.label = clip(a.label, 100)
      if (!Object.keys(actions).length) throw Error('Give at least one action: label, archive, read, star or spam')
      const { data: r, error } = await db.from('mail_rules').insert({ user_id: uid, name: clip(a.name || `Rule from ${grant.client_name || 'Muse'}`, 120), match, actions, created_by: 'muse' }).select('id').single()
      if (error) throw Error(error.message)
      await audit(JSON.stringify(match), 'Created a rule', { rule: r.id })
      return { rule_id: r.id, applies_to: 'new mail' }
    }
    case 'block_sender': {
      const r = await internal(uid, { action: 'block_sender', address: a.address })
      await audit(r.address, `Blocked ${r.address}; ${r.moved} moved to Spam`, { unblock: r.address })
      return r
    }
    case 'unblock_sender': {
      const r = await internal(uid, { action: 'unblock_sender', address: a.address })
      await audit(String(a.address), `Unblocked ${a.address}`)
      return r
    }
    case 'unsubscribe': {
      // Never sends mail: a list that only unsubscribes by email comes back as something for Joey to do.
      await owned([a.message_id])
      const r = await internal(uid, { action: 'unsubscribe', message_id: a.message_id, cleanup: a.cleanup || 'keep' })
      if (r.needs_mailto) return { done: false, note: `This list only unsubscribes by email (${r.mailto}). Letter doesn’t send unsubscribe emails for assistants, so Joey has to do it in Letter.` }
      await audit(r.sender, `Unsubscribed from ${r.sender}${r.moved ? `; ${r.moved} moved` : ''}`, { unsubscribe: r.sender })
      return r.open_url ? { ...r, note: 'Joey still has to open open_url to finish.' } : r
    }
    case 'create_daylight_event': {
      const args: any = { title: clip(a.title, 300), starts_at: a.starts_at, ends_at: a.ends_at || '', all_day: !!a.all_day, location: clip(a.location || '', 1500), description: clip(a.description || '', 9000) }
      const { data, error } = await userDb.rpc('mail_add_daylight_event', { p_args: args })
      if (error) throw Error(error.message)
      await audit(args.title, `Added to Daylight (${data?.calendar_name || 'calendar'})`, { event: data.id })
      return { event: { id: data.id, title: data.title, start: data.start, end: data.end, calendar: data.calendar_name } }
    }
  }
  throw Error('Unknown tool')
}

Deno.serve(pipeline([withOAuthProtectedResource(), withSupabase({ auth: 'user' })], async (req: Request, { supabase }: any) => {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim()
  const { data: identity, error: authError } = await supabase.auth.getUser(token)
  if (authError || !identity?.user) return fail('invalid_token', 401)
  const claims = claimsOf(token)
  const clientId = typeof claims.client_id === 'string' ? claims.client_id : ''
  if (!clientId || claims.sub !== identity.user.id) return fail('invalid_token', 401)
  const uid = identity.user.id
  const { data: g } = await db.from('mail_mcp_grants').select('*').eq('user_id', uid).eq('client_id', clientId).is('revoked_at', null).maybeSingle()
  if (!g || !g.can_read) { await refused(uid, clientId).catch(() => {}); return fail('insufficient_scope', 403, NOT_APPROVED) }
  if (g.expires_at && Date.parse(g.expires_at) <= Date.now()) return fail('insufficient_scope', 403, 'This connection has expired. Set a new end date in Letter, under Settings, AI access.')
  const grant = { ...g, can_search: g.can_search ?? g.can_read, can_triage: g.can_triage ?? g.can_write, can_draft: g.can_draft ?? g.can_write, can_organize: g.can_organize ?? g.can_write, can_signature: g.can_signature === true, can_settings: g.can_settings === true, can_send: g.can_send === true }
  if (req.method === 'GET') return new Response('MCP event streams are request scoped.', { status: 405, headers: { allow: 'POST, OPTIONS', 'cache-control': 'no-store' } })
  if (req.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST, OPTIONS' } })
  let body: any
  try { const raw = await req.text(); if (raw.length > 2_000_000) throw Error('too large'); body = JSON.parse(raw) }
  catch { return new Response(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }), { status: 400, headers: { 'content-type': 'application/json' } }) }
  const note = (patch: Record<string, unknown>) => db.from('mail_mcp_grants').update(patch).eq('user_id', uid).eq('client_id', clientId)
  // Connecting and listing tools count as use too, so "not used yet" means the assistant never got through.
  await note({ last_used_at: new Date().toISOString() })
  const result = await dispatchMcp(body, grant, async (tool: string, args: any) => {
    // The Daylight event is written as the user (mail_add_daylight_event checks auth.uid()), through the user client.
    try { const value = await run(uid, grant, tool, args, supabase); if (g.last_error) await note({ last_error: null, last_error_at: null }); return value }
    catch (e) { await note({ last_error: clip(`${tool}: ${(e as Error).message}`, 300), last_error_at: new Date().toISOString() }); throw e }
  })
  if (result.data === null) return new Response(null, { status: result.status })
  return new Response(JSON.stringify(result.data), { status: result.status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })
}))
