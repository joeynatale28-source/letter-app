// Sending: Gmail users.messages.send from the chosen account, Microsoft Graph draft + /send for Outlook. Replies thread
// (Gmail threadId + In-Reply-To/References; Outlook createReply/createReplyAll/createForward keep the conversation),
// the provider files the sent copy in Sent, attachments come from Shelf, from the message being forwarded, or from
// this device. Every send ends in "sent" or "failed" with the reason: nothing waits forever.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { HttpError, ProviderError, clip, fetchJson, type Addr } from './util.ts'
import { accessToken, type Account } from './sync.ts'
import * as P from './providers.ts'
import { imapAttachment, imapFileSent, secretOf } from './imap-mail.ts'
import { isBridge, online, ask, answer, OFFLINE } from './bridge.ts'
import { toB64 } from './imap.ts'
import { smtpSend } from './smtp.ts'

const ACCT_COLS = 'id,user_id,provider,email,status,sync_state,scopes,display_name,label,server'
const MAX_TOTAL = 25 * 1024 * 1024
const enc = new TextEncoder()

export type Att = { name: string; mime: string; bytes: Uint8Array; cid?: string }
export type Outgoing = {
  account_id: string; mode?: 'new' | 'reply' | 'reply_all' | 'forward'; ref_message_id?: string | null
  to: Addr[]; cc?: Addr[]; bcc?: Addr[]; subject: string; html: string; text?: string
  attachments?: any[]
  auto?: boolean   // an automatic reply: marked so other systems don't answer it back
}

// ---------- MIME ----------
const b64 = (u: Uint8Array) => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s) }
const wrap76 = (s: string) => s.replace(/.{1,76}/g, '$&\r\n')
const needsEnc = (s: string) => /[^\x20-\x7e]/.test(s)
const encWord = (s: string) => needsEnc(s) ? `=?UTF-8?B?${b64(enc.encode(s))}?=` : s
const clean = (s: string) => String(s || '').replace(/[\r\n]+/g, ' ').trim()
function addrHeader(list: Addr[]) {
  return list.filter((a) => a && a.email).map((a) => {
    const n = clean(a.name)
    return n ? `${needsEnc(n) ? encWord(n) : '"' + n.replace(/["\\]/g, '') + '"'} <${clean(a.email)}>` : `<${clean(a.email)}>`
  }).join(', ')
}
const fileName = (n: string) => needsEnc(n) ? `filename*=UTF-8''${encodeURIComponent(n)}` : `filename="${n.replace(/["\\\r\n]/g, '_')}"`
export function htmlToText(html: string) {
  return String(html || '').replace(/<(br|\/p|\/div|\/li|\/h\d)[^>]*>/gi, '\n').replace(/<li[^>]*>/gi, '• ').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\n{3,}/g, '\n\n').trim()
}
// Swaps each embedded picture for a reference to an attached copy.
export function inlinePictures(html: string, out: Att[]) {
  return html.replace(/(<img\b[^>]*?\ssrc=")data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/=]+)"/gi, (_all, head, type, data) => {
    const cid = `pic${out.length + 1}.${crypto.randomUUID().slice(0, 8)}@letter`
    out.push({ name: `picture-${out.length + 1}.${type === 'jpeg' ? 'jpg' : type}`, mime: 'image/' + type.toLowerCase(), bytes: Uint8Array.from(atob(data), (c) => c.charCodeAt(0)), cid })
    return `${head}cid:${cid}"`
  })
}
export function buildMime(o: { from: Addr; to: Addr[]; cc: Addr[]; bcc: Addr[]; subject: string; html: string; text: string; inReplyTo?: string | null; references?: string | null; atts: Att[]; auto?: boolean; id?: string }) {
  const alt = 'alt_' + crypto.randomUUID().replace(/-/g, ''), mix = 'mix_' + crypto.randomUUID().replace(/-/g, '')
  const domain = (o.from.email.split('@')[1] || 'letter.local').replace(/[^a-z0-9.-]/gi, '')
  const H: string[] = [
    `From: ${addrHeader([o.from])}`,
    o.to.length ? `To: ${addrHeader(o.to)}` : '',
    o.cc.length ? `Cc: ${addrHeader(o.cc)}` : '',
    o.bcc.length ? `Bcc: ${addrHeader(o.bcc)}` : '',
    `Subject: ${encWord(clean(o.subject))}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: ${o.id || `<${crypto.randomUUID()}@${domain}>`}`,
    o.inReplyTo ? `In-Reply-To: ${clean(o.inReplyTo)}` : '',
    o.references ? `References: ${clean(o.references).slice(0, 3900)}` : '',
    o.auto ? 'Auto-Submitted: auto-replied' : '',
    'MIME-Version: 1.0',
  ].filter(Boolean)
  const altPart = [
    `Content-Type: multipart/alternative; boundary="${alt}"`, '',
    `--${alt}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap76(b64(enc.encode(o.text))),
    `--${alt}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap76(b64(enc.encode(o.html))),
    `--${alt}--`, '',
  ].join('\r\n')
  // Pictures placed in the text travel with the message (multipart/related), since mail apps don't show data: addresses.
  const inline = o.atts.filter((a) => a.cid), files = o.atts.filter((a) => !a.cid)
  const rel = 'rel_' + crypto.randomUUID().replace(/-/g, '')
  const main = !inline.length ? altPart : [
    `Content-Type: multipart/related; boundary="${rel}"`, '', `--${rel}`, altPart,
    ...inline.map((a) => [`--${rel}`, `Content-Type: ${a.mime}; name="${a.name}"`, `Content-ID: <${a.cid}>`, `Content-Disposition: inline; filename="${a.name}"`, 'Content-Transfer-Encoding: base64', '', wrap76(b64(a.bytes))].join('\r\n')),
    `--${rel}--`, '',
  ].join('\r\n')
  let body: string
  if (!files.length) body = H.join('\r\n') + '\r\n' + main
  else {
    const parts = files.map((a) => [`--${mix}`, `Content-Type: ${a.mime || 'application/octet-stream'}; name="${encWord(a.name)}"`, `Content-Disposition: attachment; ${fileName(a.name)}`, 'Content-Transfer-Encoding: base64', '', wrap76(b64(a.bytes))].join('\r\n'))
    body = H.join('\r\n') + `\r\nContent-Type: multipart/mixed; boundary="${mix}"\r\n\r\n--${mix}\r\n` + main + '\r\n' + parts.join('\r\n') + `\r\n--${mix}--\r\n`
  }
  return enc.encode(body)
}

// ---------- Attachments: Shelf files, the forwarded message's files, files from this device ----------
const fromB64 = (s: string) => { const t = String(s || '').replace(/^data:[^,]*,/, '').replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, ''); return Uint8Array.from(atob(t + '='.repeat((4 - (t.length % 4)) % 4)), (c) => c.charCodeAt(0)) }
export async function loadAttachments(db: SupabaseClient, uid: string, list: any[]): Promise<Att[]> {
  const out: Att[] = []; let total = 0
  const add = (a: Att) => { total += a.bytes.length; if (total > MAX_TOTAL) throw new HttpError(413, 'too_big', 'Attachments add up to more than 25 MB, which Gmail and Outlook won’t send. Remove one and try again.'); out.push(a) }
  for (const x of (list || []).slice(0, 30)) {
    if (x?.kind === 'shelf') {
      const { data: f } = await db.from('shelf_files').select('id,owner,name,mime,size,storage_path,trashed_at,ready').eq('id', String(x.id || '')).maybeSingle()
      if (!f || f.owner !== uid || f.trashed_at || !f.ready) throw new HttpError(404, 'no_shelf_file', `“${clip(x.name || 'A Shelf file', 80)}” isn’t in your Shelf any more. Remove it and try again.`)
      const { data: blob, error } = await db.storage.from('shelf-files').download(f.storage_path)
      if (error || !blob) throw new HttpError(502, 'shelf_read', `Letter couldn’t read “${clip(f.name, 80)}” from Shelf. Try again.`)
      add({ name: f.name, mime: f.mime || 'application/octet-stream', bytes: new Uint8Array(await blob.arrayBuffer()) })
    } else if (x?.kind === 'message') {
      const { data: m } = await db.from('mail_messages').select('id,account_id,provider_id,attachments').eq('id', String(x.message_id || '')).eq('user_id', uid).maybeSingle()
      const meta = (m?.attachments || []).find((a: any) => a.id === x.att)
      if (!m || !meta) throw new HttpError(404, 'no_attachment', `“${clip(x.name || 'An attachment', 80)}” isn’t on the original message any more.`)
      const { data: a0 } = await db.from('mail_accounts').select(ACCT_COLS).eq('id', m.account_id).single()
      if (!a0) throw new HttpError(404, 'no_account', 'The account that received this attachment was removed')
      const a = a0
      const token = await accessToken(db, a as Account)
      if (isBridge(a)) {
        const r = await answer(db, await ask(db, a as Account, 'attachment', { provider_id: m.provider_id, num: meta.id }), 'Fetching the attachment')
        add({ name: meta.name, mime: meta.mime || 'application/octet-stream', bytes: Uint8Array.from(atob(String(r.data || '')), (x) => x.charCodeAt(0)) }); continue
      }
      if (a.provider === 'imap') { add({ name: meta.name, mime: meta.mime || 'application/octet-stream', bytes: await imapAttachment(a as Account, token, m.provider_id, meta.id) }); continue }
      const data = a.provider === 'gmail' ? (await P.gmailAttachment(token, m.provider_id, meta.id)).data : (await P.graphGet(token, `/me/messages/${m.provider_id}/attachments/${meta.id}`)).contentBytes
      add({ name: meta.name, mime: meta.mime || 'application/octet-stream', bytes: fromB64(data || '') })
    } else if (x?.kind === 'upload') {
      const bytes = fromB64(String(x.data || ''))
      if (!bytes.length) continue
      add({ name: clip(x.name || 'file', 200), mime: clip(x.mime || 'application/octet-stream', 200), bytes })
    }
  }
  return out
}

// ---------- Outlook upload session for files over 3 MB ----------
async function graphAttach(token: string, msgId: string, a: Att) {
  if (a.bytes.length <= 3 * 1024 * 1024) {
    return P.graphSend(token, 'POST', `/me/messages/${msgId}/attachments`, { '@odata.type': '#microsoft.graph.fileAttachment', name: a.name, contentType: a.mime, contentBytes: b64(a.bytes), ...(a.cid ? { isInline: true, contentId: a.cid } : {}) })
  }
  const s = await P.graphSend(token, 'POST', `/me/messages/${msgId}/attachments/createUploadSession`, { AttachmentItem: { attachmentType: 'file', name: a.name, size: a.bytes.length, contentType: a.mime } })
  const CH = 4 * 1024 * 1024 - (4 * 1024 * 1024) % 327680
  for (let i = 0; i < a.bytes.length; i += CH) {
    const part = a.bytes.subarray(i, Math.min(i + CH, a.bytes.length))
    const r = await fetch(s.uploadUrl, { method: 'PUT', headers: { 'content-length': String(part.length), 'content-range': `bytes ${i}-${i + part.length - 1}/${a.bytes.length}` }, body: part.slice() as Uint8Array<ArrayBuffer> })
    if (!r.ok && r.status !== 201 && r.status !== 200 && r.status !== 202) throw new ProviderError(r.status, await r.text(), false)
  }
}

const gRecip = (l: Addr[]) => l.filter((a) => a?.email).map((a) => ({ emailAddress: { address: clean(a.email), name: clean(a.name) || undefined } }))
const valid = (a: Addr) => /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/.test(String(a?.email || '').trim())

export async function sendMail(db: SupabaseClient, uid: string, o: Outgoing) {
  const to = (o.to || []).filter((a) => a?.email), cc = (o.cc || []).filter((a) => a?.email), bcc = (o.bcc || []).filter((a) => a?.email)
  if (!to.length && !cc.length && !bcc.length) throw new HttpError(400, 'no_recipients', 'Add at least one recipient')
  const bad = [...to, ...cc, ...bcc].find((a) => !valid(a))
  if (bad) throw new HttpError(400, 'bad_address', `“${clip(bad.email, 120)}” isn’t an email address`)
  if (to.length + cc.length + bcc.length > 100) throw new HttpError(400, 'too_many', 'Gmail and Outlook take up to 100 recipients per message')
  const { data: a } = await db.from('mail_accounts').select(ACCT_COLS).eq('id', o.account_id).eq('user_id', uid).maybeSingle()
  if (!a) throw new HttpError(404, 'no_account', 'Choose which account to send from')
  if (a.status === 'reauth') throw new HttpError(409, 'reauth', `${a.email} needs you to sign in again before it can send.`)
  if (isBridge(a)) {
    if (!online(a)) throw new HttpError(409, 'bridge_offline', OFFLINE)
  } else if (a.provider === 'imap') {
    if (!a.server?.smtp) throw new HttpError(409, 'no_send', a.server?.send_note || `${a.email} can’t send from Letter.`)
  } else {
  const needScope = a.provider === 'gmail' ? 'https://www.googleapis.com/auth/gmail.send' : 'mail.send'
  if (!(a.scopes || []).some((s: string) => s.toLowerCase().endsWith(needScope.toLowerCase()))) throw new HttpError(409, 'no_send_scope', `${a.email} was connected without permission to send. Remove it and connect it again.`)
  }
  let ref: any = null
  if (o.ref_message_id) {
    const { data } = await db.from('mail_messages').select('id,account_id,provider_id,thread_key,internet_id,refs').eq('id', o.ref_message_id).eq('user_id', uid).maybeSingle()
    ref = data
  }
  const pics: Att[] = []
  const html = inlinePictures(String(o.html || '').slice(0, 5_000_000), pics), text = clip(o.text || htmlToText(html), 2_000_000)
  const subject = clip(o.subject || '', 900)
  const atts = [...await loadAttachments(db, uid, o.attachments || []), ...pics]
  const token = await accessToken(db, a as Account)
  const from = { name: a.display_name || '', email: a.email }
  const mode = o.mode || 'new'
  if (isBridge(a)) {
    // Built here, sent by the connector through Bridge. Proton keeps its own copy in Sent.
    const threaded = ref && mode !== 'forward', id = `<${crypto.randomUUID()}@${a.email.split('@')[1]}>`
    const raw = buildMime({ from, to, cc, bcc: [], subject, html, text, inReplyTo: threaded ? ref.internet_id : null, references: threaded ? [ref.refs, ref.internet_id].filter(Boolean).join(' ') : null, atts, auto: o.auto, id })
    await answer(db, await ask(db, a as Account, 'send', { from: a.email, to: [...new Set([...to, ...cc, ...bcc].map((x) => clean(x.email)))], raw: toB64(raw) }), 'Sending')
    return { provider: 'imap', id, thread: null, account: a as Account }
  }
  if (a.provider === 'imap') {
    const threaded = ref && mode !== 'forward', id = `<${crypto.randomUUID()}@${a.email.split('@')[1]}>`, s = secretOf(token)
    const raw = buildMime({ from, to, cc, bcc: [], subject, html, text, inReplyTo: threaded ? ref.internet_id : null, references: threaded ? [ref.refs, ref.internet_id].filter(Boolean).join(' ') : null, atts, auto: o.auto, id })
    await smtpSend(a.server.smtp, s.smtp_user || s.user, s.smtp_pass || s.pass, a.email, [...new Set([...to, ...cc, ...bcc].map((x) => clean(x.email)))], raw)
    // It is sent from here on: a problem with the copy in Sent must not make it look failed.
    try {
      const hidden = bcc.length ? enc.encode(`Bcc: ${addrHeader(bcc)}\r\n`) : new Uint8Array(), copy = new Uint8Array(hidden.length + raw.length); copy.set(hidden); copy.set(raw, hidden.length)
      await imapFileSent(a as Account, token, copy, id)
    } catch (e) { console.warn('sent copy', a.id, (e as Error).message) }
    return { provider: 'imap', id, thread: null, account: a as Account }
  }
  if (a.provider === 'gmail') {
    const sameAcct = ref && ref.account_id === a.id
    const threaded = ref && mode !== 'forward'
    const raw = buildMime({ from, to, cc, bcc, subject, html, text, inReplyTo: threaded ? ref.internet_id : null, references: threaded ? [ref.refs, ref.internet_id].filter(Boolean).join(' ') : null, atts, auto: o.auto })
    const r = await P.gmailSendRaw(token, raw, sameAcct && threaded ? ref.thread_key : null)
    return { provider: 'gmail', id: r?.id || null, thread: r?.threadId || null, account: a as Account }
  }
  // Outlook: a draft first (createReply/createForward keep the conversation and the headers), then attachments, then send.
  let draft: any
  if (ref && ref.account_id === a.id) {
    const kind = mode === 'forward' ? 'createForward' : mode === 'reply_all' ? 'createReplyAll' : mode === 'reply' ? 'createReply' : ''
    if (kind) { try { draft = await P.graphSend(token, 'POST', `/me/messages/${ref.provider_id}/${kind}`, {}) } catch (e) { if (!(e instanceof ProviderError && e.status === 404)) throw e } }
  }
  const msg = { subject, body: { contentType: 'HTML', content: html }, toRecipients: gRecip(to), ccRecipients: gRecip(cc), bccRecipients: gRecip(bcc) }
  if (draft?.id) await P.graphSend(token, 'PATCH', `/me/messages/${draft.id}`, msg)
  else draft = await P.graphSend(token, 'POST', '/me/messages', msg)
  try {
    for (const x of atts) await graphAttach(token, draft.id, x)
    await P.graphSend(token, 'POST', `/me/messages/${draft.id}/send`)
  } catch (e) {
    await P.graphSend(token, 'DELETE', `/me/messages/${draft.id}`).catch(() => null)   // no half-made draft left behind
    throw e
  }
  return { provider: 'outlook', id: draft.id, thread: draft.conversationId || null, account: a as Account }
}

// A one-click unsubscribe (RFC 8058) is a POST with this exact body; anything else is a link Joey opens himself.
export async function oneClick(url: string) {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click', redirect: 'follow', signal: AbortSignal.timeout(15_000) })
  return r.status < 400
}
export function parseListUnsub(v: string | null | undefined) {
  const items = String(v || '').match(/<[^>]+>/g) || []
  const urls = items.map((s) => s.slice(1, -1).trim())
  return { http: urls.find((u) => /^https:\/\//i.test(u)) || null, mailto: urls.find((u) => /^mailto:/i.test(u)) || null }
}
export { fetchJson }
