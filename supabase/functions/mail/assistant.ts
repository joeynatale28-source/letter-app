// Sending for a connected assistant. Only mail-mcp reaches this, through the /internal door. The permission is read
// from the database again here, right before sending, so switching it off stops the very next message. Every attempt
// is written to the activity log before anything leaves.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { HttpError, clip, type Addr } from './util.ts'
import { sendMail } from './send.ts'
import { cleanHtml } from './html.ts'

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')

export async function assistantSend(db: SupabaseClient, uid: string, b: any) {
  const clientId = String(b.client_id || '')
  const { data: g } = await db.from('mail_mcp_grants').select('client_id,client_name,can_read,can_send,accounts,expires_at').eq('user_id', uid).eq('client_id', clientId).is('revoked_at', null).maybeSingle()
  if (!g || g.can_read !== true || g.can_send !== true || (g.expires_at && Date.parse(g.expires_at) <= Date.now())) throw new HttpError(403, 'no_permission', 'Send email is switched off for this assistant in Letter → Settings → AI access.')
  const { data: a } = await db.from('mail_accounts').select('id,email,signature_html').eq('user_id', uid).eq('id', String(b.account_id || '')).maybeSingle()
  if (!a || (Array.isArray(g.accounts) && !g.accounts.includes(a.id))) throw new HttpError(404, 'no_account', 'Send from one of the accounts connected to Letter (see list_accounts).')
  let mode: 'new' | 'reply' | 'reply_all' = 'new', ref: string | null = null
  if (b.ref_message_id) {
    const { data: m } = await db.from('mail_messages').select('id,account_id').eq('user_id', uid).eq('id', String(b.ref_message_id)).maybeSingle()
    if (!m || m.account_id !== a.id) throw new HttpError(404, 'no_message', 'That message isn’t in this account any more.')
    ref = m.id; mode = b.mode === 'reply_all' ? 'reply_all' : 'reply'
  }
  const list = (v: unknown): Addr[] => (Array.isArray(v) ? v : []).slice(0, 100).map((x: any) => ({ name: String(x?.name || ''), email: String(x?.email || '').trim() })).filter((x) => x.email)
  const to = list(b.to), cc = list(b.cc), bcc = list(b.bcc), subject = clip(String(b.subject || ''), 900), body = cleanHtml(String(b.html || ''))
  if (!body) throw new HttpError(400, 'empty', 'The message body is empty')
  const signature = cleanHtml(a.signature_html || '')
  const html = signature ? `${body}<p><br></p><div class="sig">${signature}</div>` : body
  const everyone = [...to, ...cc, ...bcc].map((x) => x.email)
  const target = `From ${a.email} to ${everyone.join(', ')}`
  // An assistant that times out may try again: the same message is not sent twice.
  const hash = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([a.id, everyone, subject, body, ref]))))
  const { data: same, error: sameError } = await db.from('mail_mcp_audit').select('id,result').eq('user_id', uid).eq('client_id', clientId).gte('created_at', new Date(Date.now() - 10 * 60_000).toISOString()).eq('meta->>hash', hash)
  if (sameError) throw new HttpError(500, 'log', 'Letter couldn’t check the activity log, so nothing was sent.')
  if ((same || []).some((x: any) => !/^Not sent/.test(x.result || ''))) throw new HttpError(409, 'duplicate', 'This exact message was already sent (or is being sent) in the last 10 minutes. It was not sent again.')
  const meta = { hash, account: a.email, to: to.map((x) => x.email), cc: cc.map((x) => x.email), bcc: bcc.map((x) => x.email), subject }
  const what = `“${clip(subject || '(no subject)', 200)}”`
  const { data: entry, error } = await db.from('mail_mcp_audit').insert({ user_id: uid, client_id: clientId, client_name: g.client_name, tool: ref ? 'send_reply' : 'send_email', target: clip(target, 1000), result: `Sending ${what}…`, meta }).select('id').single()
  if (error || !entry) throw new HttpError(500, 'log', 'Letter couldn’t write the activity log, so nothing was sent.')
  try {
    const r = await sendMail(db, uid, { account_id: a.id, mode, ref_message_id: ref, to, cc, bcc, subject, html })
    await db.from('mail_mcp_audit').update({ result: `Sent ${what}` }).eq('id', entry.id)
    return { sent: true, from: a.email, to: meta.to, cc: meta.cc, bcc: meta.bcc, subject, account: r.account }
  } catch (e) {
    await db.from('mail_mcp_audit').update({ result: clip(`Not sent ${what}: ${(e as Error).message}`, 500) }).eq('id', entry.id)
    throw e
  }
}
