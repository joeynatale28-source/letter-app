// Gmail (Google OAuth + Gmail API) and Outlook (Microsoft identity platform + Microsoft Graph).
import { env, fetchJson, ProviderError, REDIRECT_URI, parseAddrs, decodeEntities, clip, fromB64url, type Addr } from './util.ts'

// ---------- Scopes ----------
// Gmail: modify = read, label, archive, trash, star, drafts. send = send from day one. No full mail.google.com scope:
// Letter never deletes mail forever, so it doesn't need it. openid/email/profile identify which Google account this is.
export const GOOGLE_SCOPES = ['openid', 'email', 'profile', 'https://www.googleapis.com/auth/gmail.modify', 'https://www.googleapis.com/auth/gmail.send']
export const GOOGLE_NEEDED = ['https://www.googleapis.com/auth/gmail.modify', 'https://www.googleapis.com/auth/gmail.send']
// Outlook: /common = work, school and personal Microsoft accounts.
export const MS_SCOPES = ['openid', 'profile', 'email', 'offline_access', 'https://graph.microsoft.com/User.Read', 'https://graph.microsoft.com/Mail.ReadWrite', 'https://graph.microsoft.com/Mail.Send']
const MS_AUTH = 'https://login.microsoftonline.com/common/oauth2/v2.0'
const GRAPH = 'https://graph.microsoft.com/v1.0'
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me'

export const decodeIdToken = (jwt?: string): any => { try { const p = String(jwt || '').split('.')[1]; return JSON.parse(new TextDecoder().decode(fromB64url(p))) } catch { return {} } }
export type TokenSet = { access_token: string; refresh_token?: string; expires_in?: number; refresh_token_expires_in?: number; scope?: string; id_token?: string }

// ---------- Authorize URLs ----------
// Deleting mail forever needs Google's full-mailbox scope. It is asked for only when you press the button for it.
export const GOOGLE_FULL = 'https://mail.google.com/'
export function googleAuthUrl(state: string, challenge: string, loginHint?: string, full?: boolean) {
  const p = new URLSearchParams({
    client_id: env('GOOGLE_CLIENT_ID'), redirect_uri: REDIRECT_URI, response_type: 'code', scope: [...GOOGLE_SCOPES, ...(full ? [GOOGLE_FULL] : [])].join(' '),
    access_type: 'offline', prompt: 'consent select_account', include_granted_scopes: 'false', state,
    code_challenge: challenge, code_challenge_method: 'S256',
  })
  if (loginHint) p.set('login_hint', loginHint)
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + p
}
export function msAuthUrl(state: string, challenge: string, loginHint?: string) {
  const p = new URLSearchParams({
    client_id: env('MICROSOFT_CLIENT_ID'), redirect_uri: REDIRECT_URI, response_type: 'code', response_mode: 'query',
    scope: MS_SCOPES.join(' '), state, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account',
  })
  if (loginHint) p.set('login_hint', loginHint)
  return MS_AUTH + '/authorize?' + p
}

// ---------- Token endpoints ----------
async function tokenPost(url: string, form: Record<string, string>): Promise<TokenSet> {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) })
  const text = await r.text()
  if (!r.ok) {
    // invalid_grant: the refresh token was revoked, expired, or the password changed. The account needs a new sign-in.
    const auth = /invalid_grant|interaction_required|AADSTS(50173|70000|700082|50076|50079|65001|700084)/i.test(text)
    throw new ProviderError(r.status, text, auth)
  }
  return JSON.parse(text)
}
export const googleExchange = (code: string, verifier: string) => tokenPost('https://oauth2.googleapis.com/token', {
  grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT_URI, client_id: env('GOOGLE_CLIENT_ID'), client_secret: env('GOOGLE_CLIENT_SECRET'),
})
export const googleRefresh = (refresh: string) => tokenPost('https://oauth2.googleapis.com/token', {
  grant_type: 'refresh_token', refresh_token: refresh, client_id: env('GOOGLE_CLIENT_ID'), client_secret: env('GOOGLE_CLIENT_SECRET'),
})
export const googleRevoke = (token: string) => fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }) }).catch(() => null)
export const msExchange = (code: string, verifier: string) => tokenPost(MS_AUTH + '/token', {
  grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT_URI, client_id: env('MICROSOFT_CLIENT_ID'), client_secret: env('MICROSOFT_CLIENT_SECRET'), scope: MS_SCOPES.join(' '),
})
export const msRefresh = (refresh: string) => tokenPost(MS_AUTH + '/token', {
  grant_type: 'refresh_token', refresh_token: refresh, client_id: env('MICROSOFT_CLIENT_ID'), client_secret: env('MICROSOFT_CLIENT_SECRET'), scope: MS_SCOPES.join(' '),
})

// ---------- Microsoft sign-in errors, in plain words ----------
// A school or work tenant can require an administrator to approve apps. That is not something Letter can work around,
// so it says so and saves nothing: no half-connected account.
export function msErrorText(code: string, desc: string) {
  const d = String(desc || '')
  if (/AADSTS(90094|90095|900941|900942)/.test(d) || (/AADSTS65001/.test(d) && /admin/i.test(d)))
    return { code: 'admin_consent', message: 'This school or work account’s organization only lets an administrator approve new apps. Letter can’t connect it until an IT administrator approves Letter for your organization. Nothing was saved.' }
  if (/AADSTS65004|access_denied/i.test(code + ' ' + d)) return { code: 'denied', message: 'Microsoft sign-in was cancelled, so nothing was connected.' }
  if (/AADSTS50020|AADSTS700016/.test(d)) return { code: 'tenant', message: 'This Microsoft account can’t sign in to Letter’s app registration. Check that the app registration allows “Accounts in any organizational directory and personal Microsoft accounts”.' }
  if (/AADSTS53003|AADSTS53000/.test(d)) return { code: 'policy', message: 'Your organization’s sign-in policy (Conditional Access) blocked this connection. Nothing was saved.' }
  return { code: code || 'microsoft_error', message: 'Microsoft didn’t finish the sign-in: ' + clip(d.replace(/\s*Trace ID:[\s\S]*$/, ''), 300) }
}

// ---------- Gmail ----------
const gget = (token: string, path: string) => fetchJson(GMAIL + path, { headers: { authorization: 'Bearer ' + token } })
const gpost = (token: string, path: string, body: unknown) => fetchJson(GMAIL + path, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body) })
export const gmailProfile = (t: string) => gget(t, '/profile')
export const gmailLabels = (t: string) => gget(t, '/labels')
export const gmailList = (t: string, q: string, pageToken?: string) => gget(t, `/messages?maxResults=100&q=${encodeURIComponent(q)}${pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''}`)
const META_HEADERS = ['From', 'To', 'Cc', 'Reply-To', 'Subject', 'Date', 'Message-ID', 'In-Reply-To', 'References', 'Content-Type', 'List-Unsubscribe', 'List-Unsubscribe-Post']
export const gmailMeta = (t: string, id: string) => gget(t, `/messages/${id}?format=metadata&${META_HEADERS.map((h) => 'metadataHeaders=' + h).join('&')}`)
export const gmailInboxIds = (t: string, days: number, pageToken?: string) => gget(t, `/messages?maxResults=500&labelIds=INBOX&q=newer_than%3A${days}d&fields=messages/id,nextPageToken${pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''}`)
// Gmail returns only the headers asked for, so every one verify.ts reads has to be named here.
const CHECK_HEADERS = ['Authentication-Results', 'List-Unsubscribe', 'List-Unsubscribe-Post', 'List-Id', 'Precedence', 'X-Campaign', 'X-Campaignid', 'X-Mc-User']
export const gmailAuthMeta = (t: string, id: string) => gget(t, `/messages/${id}?format=metadata${CHECK_HEADERS.map((h) => '&metadataHeaders=' + h).join('')}`)
export const gmailFull = (t: string, id: string) => gget(t, `/messages/${id}?format=full`)
export const gmailAttachment = (t: string, mid: string, aid: string) => gget(t, `/messages/${mid}/attachments/${aid}`)
export const gmailHistory = (t: string, start: string, pageToken?: string) => gget(t, `/history?startHistoryId=${start}&maxResults=500&historyTypes=messageAdded&historyTypes=messageDeleted&historyTypes=labelAdded&historyTypes=labelRemoved${pageToken ? '&pageToken=' + pageToken : ''}`)
export const gmailModify = (t: string, id: string, add: string[], remove: string[]) => gpost(t, `/messages/${id}/modify`, { addLabelIds: add, removeLabelIds: remove })
export const gmailCreateLabel = (t: string, name: string) => gpost(t, '/labels', { name, labelListVisibility: 'labelShow', messageListVisibility: 'show' })
const gm = 'https://gmail.googleapis.com/gmail/v1/users/me/messages'
export const gmailWhere = (t: string, id: string): Promise<any> => fetchJson(`${gm}/${id}?format=minimal`, { headers: { authorization: 'Bearer ' + t } })
export const gmailPurge = (t: string, ids: string[]) => fetchJson(`${gm}/batchDelete`, { method: 'POST', headers: { authorization: 'Bearer ' + t, 'content-type': 'application/json' }, body: JSON.stringify({ ids }) })
export const gmailTrashPage = (t: string): Promise<any> => fetchJson(`${gm}?labelIds=TRASH&includeSpamTrash=true&maxResults=500`, { headers: { authorization: 'Bearer ' + t } })
export const gmailLabelEdit = (t: string, id: string, patch: Record<string, unknown> | null) => fetchJson(`https://gmail.googleapis.com/gmail/v1/users/me/labels/${encodeURIComponent(id)}`, patch ? { method: 'PATCH', headers: { authorization: 'Bearer ' + t, 'content-type': 'application/json' }, body: JSON.stringify(patch) } : { method: 'DELETE', headers: { authorization: 'Bearer ' + t } })
// The whole message as it was sent (RFC 822), for export.
export async function rawMessage(t: string, provider: string, id: string): Promise<string> {
  if (provider === 'gmail') return (await fetchJson(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=raw`, { headers: { authorization: 'Bearer ' + t } })).raw.replace(/-/g, '+').replace(/_/g, '/')
  const r = await fetch(`https://graph.microsoft.com/v1.0/me/messages/${id}/$value`, { headers: { authorization: 'Bearer ' + t, prefer: 'IdType="ImmutableId"' }, signal: AbortSignal.timeout(20_000) })
  if (!r.ok) throw new ProviderError(r.status, 'Outlook didn’t return the message', false)
  const bytes = new Uint8Array(await r.arrayBuffer()); let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
export const gmailTrash = (t: string, id: string) => gpost(t, `/messages/${id}/trash`, {})
export const gmailUntrash = (t: string, id: string) => gpost(t, `/messages/${id}/untrash`, {})
// Sends raw RFC 5322 bytes. Multipart upload (metadata + message/rfc822) allows up to 35 MB and keeps the threadId,
// so a reply lands in its conversation. Gmail files the sent copy under SENT itself.
export async function gmailSendRaw(t: string, raw: Uint8Array, threadId?: string | null) {
  const boundary = 'letter' + crypto.randomUUID().replace(/-/g, '')
  const meta = JSON.stringify(threadId ? { threadId } : {})
  const head = new TextEncoder().encode(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: message/rfc822\r\n\r\n`)
  const tail = new TextEncoder().encode(`\r\n--${boundary}--`)
  const body: Uint8Array<ArrayBuffer> = new Uint8Array(head.length + raw.length + tail.length); body.set(head, 0); body.set(raw, head.length); body.set(tail, head.length + raw.length)
  return fetchJson('https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=multipart', { method: 'POST', headers: { authorization: 'Bearer ' + t, 'content-type': `multipart/related; boundary=${boundary}` }, body }, 1)
}

const hdr = (headers: { name: string; value: string }[] = [], name: string) => (headers.find((h) => h.name.toLowerCase() === name.toLowerCase()) || {}).value || ''
export function gmailFolder(labels: string[]) {
  if (labels.includes('TRASH')) return 'trash'
  if (labels.includes('SPAM')) return 'spam'
  if (labels.includes('DRAFT')) return 'drafts'
  if (labels.includes('INBOX')) return 'inbox'
  if (labels.includes('SENT')) return 'sent'
  return 'archive'
}
// One Gmail message (metadata format) as a mail_messages row.
export function gmailRow(m: any) {
  const H = m.payload?.headers || []
  const labels: string[] = m.labelIds || []
  const from = parseAddrs(hdr(H, 'From'))[0] || { name: '', email: '' }
  const ctype = hdr(H, 'Content-Type').toLowerCase()
  return {
    provider_id: m.id, thread_key: m.threadId || m.id,
    internet_id: clip(hdr(H, 'Message-ID'), 500) || null, in_reply_to: clip(hdr(H, 'In-Reply-To'), 500) || null, refs: clip(hdr(H, 'References'), 4000) || null,
    folder: gmailFolder(labels),
    labels: labels.filter((l) => /^Label_/.test(l)),
    subject: clip(hdr(H, 'Subject'), 1000), from_name: clip(from.name, 300), from_email: clip(from.email, 320),
    to_addrs: parseAddrs(hdr(H, 'To')).slice(0, 100), cc_addrs: parseAddrs(hdr(H, 'Cc')).slice(0, 100), reply_to: parseAddrs(hdr(H, 'Reply-To')).slice(0, 10),
    snippet: clip(decodeEntities(m.snippet || ''), 400),
    received_at: new Date(Number(m.internalDate) || Date.now()).toISOString(),
    is_read: !labels.includes('UNREAD'), is_starred: labels.includes('STARRED'), is_important: labels.includes('IMPORTANT'),
    has_attachments: ctype.startsWith('multipart/mixed'),
    is_invite: /text\/calendar/.test(ctype),
    list_unsub: clip(hdr(H, 'List-Unsubscribe'), 2000) || null,
    list_unsub_post: /one-click/i.test(hdr(H, 'List-Unsubscribe-Post')),
    category: labels.includes('CATEGORY_PROMOTIONS') ? 'promotions' : labels.includes('CATEGORY_SOCIAL') ? 'social' : (labels.includes('CATEGORY_UPDATES') || labels.includes('CATEGORY_FORUMS')) ? 'updates' : labels.includes('CATEGORY_PERSONAL') ? 'primary' : null,
  }
}

// Walks a Gmail full payload: the best HTML and text bodies, attachments, inline images, calendar invites.
type Part = { mimeType?: string; filename?: string; headers?: { name: string; value: string }[]; body?: { data?: string; attachmentId?: string; size?: number }; parts?: Part[] }
const charsetOf = (h: Part['headers']) => (hdr(h, 'Content-Type').match(/charset="?([^";]+)"?/i) || [])[1] || 'utf-8'
export function decodeBytes(bytes: Uint8Array, charset: string) {
  // Valid UTF-8 is UTF-8, whatever the header claims: decoding it as Latin-1 is what turns spaces into "Â".
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { /* not UTF-8 */ }
  try { return new TextDecoder(charset === 'utf-8' ? 'windows-1252' : charset).decode(bytes) } catch { return new TextDecoder().decode(bytes) }
}
function decodePart(p: Part) {
  if (!p.body?.data) return ''
  return decodeBytes(fromB64url(p.body.data), charsetOf(p.headers).toLowerCase())
}
export function gmailWalk(payload: Part) {
  let html = '', text = '', ics = ''
  const atts: any[] = []
  const walk = (p: Part) => {
    const mt = (p.mimeType || '').toLowerCase()
    const disp = hdr(p.headers, 'Content-Disposition').toLowerCase()
    const cid = hdr(p.headers, 'Content-ID').replace(/^<|>$/g, '')
    if (p.parts?.length) return p.parts.forEach(walk)
    if (mt === 'text/calendar' || mt === 'application/ics') {
      if (!ics && p.body?.data) ics = decodePart(p)
      atts.push({ id: p.body?.attachmentId || null, name: p.filename || 'invite.ics', mime: 'text/calendar', size: p.body?.size || 0, inline: false, cid: null, calendar: true, bigBody: !p.body?.data })
      return
    }
    const isBody = (mt === 'text/html' || mt === 'text/plain') && !p.filename && !disp.startsWith('attachment')
    if (isBody) {
      // A very large body arrives as an attachment id instead of inline data; the caller fetches it.
      if (!p.body?.data && p.body?.attachmentId) { atts.push({ id: p.body.attachmentId, name: '', mime: mt, size: p.body.size || 0, bodyPart: true }); return }
      if (mt === 'text/html' && !html) html = decodePart(p)
      else if (mt === 'text/plain' && !text) text = decodePart(p)
      return
    }
    atts.push({ id: p.body?.attachmentId || null, name: p.filename || 'attachment', mime: mt, size: p.body?.size || 0, inline: !!cid && !disp.startsWith('attachment'), cid: cid || null, data: p.body?.data || null })
  }
  walk(payload)
  return { html, text, ics, atts }
}

// ---------- Microsoft Graph ----------
const GH = (t: string) => ({ authorization: 'Bearer ' + t, prefer: 'IdType="ImmutableId", odata.maxpagesize=50, outlook.body-content-type="html"' })
export const graphGet = (t: string, urlOrPath: string) => fetchJson(urlOrPath.startsWith('http') ? urlOrPath : GRAPH + urlOrPath, { headers: GH(t) })
export const graphSend = (t: string, method: string, path: string, body?: unknown) => fetchJson(GRAPH + path, { method, headers: { ...GH(t), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
export const graphMe = (t: string) => graphGet(t, '/me?$select=id,displayName,mail,userPrincipalName')
export const OUTLOOK_FOLDERS: [string, string][] = [['inbox', 'inbox'], ['sentitems', 'sent'], ['drafts', 'drafts'], ['archive', 'archive'], ['deleteditems', 'trash'], ['junkemail', 'spam']]
export const GSELECT = 'subject,from,toRecipients,ccRecipients,replyTo,receivedDateTime,sentDateTime,isRead,isDraft,flag,hasAttachments,bodyPreview,conversationId,internetMessageId,importance,categories,parentFolderId'
export const OUTLOOK_FOLDER_OF: Record<string, string> = Object.fromEntries(OUTLOOK_FOLDERS)
// Well-known folder name -> this mailbox's folder id (cached in sync_state.folderIds)
export async function outlookFolderIds(t: string, st: any) {
  const have = (st && st.folderIds) || {}
  if (OUTLOOK_FOLDERS.every(([wk]) => wk in have)) return { map: have as Record<string, string>, changed: false }
  const map: Record<string, string> = {}
  await Promise.all(OUTLOOK_FOLDERS.map(async ([wk]) => { try { const f = await graphGet(t, `/me/mailFolders/${wk}?$select=id`); map[wk] = f.id } catch { map[wk] = '' } }))
  return { map, changed: true }
}
export function graphDeltaStart(folder: string, sinceIso: string) {
  return `${GRAPH}/me/mailFolders/${folder}/messages/delta?$select=${GSELECT}&$filter=${encodeURIComponent('receivedDateTime ge ' + sinceIso)}`
}
const gaddr = (r: any): Addr => ({ name: clip(r?.emailAddress?.name || '', 300), email: clip(String(r?.emailAddress?.address || '').toLowerCase(), 320) })
export function graphRow(m: any, folder: string) {
  const from = m.from ? gaddr(m.from) : { name: '', email: '' }
  return {
    provider_id: m.id, thread_key: m.conversationId || m.id, internet_id: clip(m.internetMessageId, 500) || null,
    folder, labels: (m.categories || []).map((c: string) => clip(c, 100)).slice(0, 30),
    subject: clip(m.subject || '', 1000), from_name: from.name, from_email: from.email,
    to_addrs: (m.toRecipients || []).map(gaddr).slice(0, 100), cc_addrs: (m.ccRecipients || []).map(gaddr).slice(0, 100), reply_to: (m.replyTo || []).map(gaddr).slice(0, 10),
    snippet: clip(m.bodyPreview || '', 400), received_at: m.receivedDateTime || m.sentDateTime || new Date().toISOString(),
    is_read: !!m.isRead, is_starred: m.flag?.flagStatus === 'flagged', is_important: m.importance === 'high',
    has_attachments: !!m.hasAttachments, is_invite: /eventMessage/i.test(m['@odata.type'] || ''),
  }
}
