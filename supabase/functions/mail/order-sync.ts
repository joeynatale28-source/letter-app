// Reads order mail once, at sync time, and keeps one row per order in mail_orders (see orders.ts).
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { ProviderError, clip } from './util.ts'
import * as P from './providers.ts'
import { parseOrder, RANK, CANDIDATE_SUBJECT, CANDIDATE_SENDER, type Parsed } from './orders.ts'
import { imapBody } from './imap-mail.ts'
import type { Account } from './sync.ts'

const BATCH = 12, DAYS = 45

async function bodyOf(db: SupabaseClient, acct: Account, token: string, m: { id: string; provider_id: string }) {
  const { data: cached } = await db.from('mail_bodies').select('html,text').eq('message_id', m.id).maybeSingle()
  if (cached) return { html: cached.html || '', text: cached.text || '' }
  if (acct.server?.bridge) return { html: '', text: '' }
  if (acct.provider === 'gmail') {
    const w = P.gmailWalk((await P.gmailFull(token, m.provider_id)).payload || {})
    return { html: clip(w.html, 600_000), text: clip(w.text, 100_000) }
  }
  if (acct.provider === 'imap') { const b = await imapBody(acct, token, m.provider_id, 0); return { html: clip(b.html, 600_000), text: clip(b.text, 100_000) } }
  const msg = await P.graphGet(token, `/me/messages/${m.provider_id}?$select=body`)
  const html = /html/i.test(msg.body?.contentType || '')
  return { html: html ? clip(msg.body?.content || '', 600_000) : '', text: html ? '' : clip(msg.body?.content || '', 100_000) }
}

const domain = (e: string) => (e.split('@')[1] || '').split('.').slice(-2).join('.')

async function merge(db: SupabaseClient, acct: Account, id: string, at: string, p: Parsed) {
  const found: any[] = []
  for (const [col, v] of [['order_no', p.order_no], ['tracking', p.tracking]] as const) {
    if (!v) continue
    const { data } = await db.from('mail_orders').select('*').eq('user_id', acct.user_id).eq(col, v)
    for (const r of data || []) {
      // Two shops can use the same order number; a tracking number is one parcel.
      if (col === 'order_no' && r.merchant_email && p.merchant_email && domain(r.merchant_email) !== domain(p.merchant_email)) continue
      if (!found.some((x) => x.id === r.id)) found.push(r)
    }
  }
  const [row, ...extra] = found
  const all = found.length ? found : [{}]
  const first = (k: string) => all.map((r) => r[k]).find((v) => v != null && v !== '')
  const newer = !row || all.every((r) => !r.last_at || at >= r.last_at)
  const pick = (k: keyof Parsed) => (newer ? (p[k] || first(k)) : (first(k) || p[k]))
  const status = [...all.map((r) => r.status || ''), p.status].sort((a, b) => RANK[b] - RANK[a])[0]
  const next = {
    user_id: acct.user_id, order_no: pick('order_no') || '', tracking: pick('tracking') || '', carrier: pick('carrier') || '', track_url: pick('track_url') || '',
    status, delayed: status !== 'delivered' && (newer ? p.delayed : !!first('delayed')), eta: pick('eta') || null, eta_note: pick('eta_note') || '',
    product: first('product') || p.product, items: first('items') || p.items, image_url: first('image_url') || p.image_url,
    merchant: first('merchant') || p.merchant, merchant_email: first('merchant_email') || p.merchant_email, platform: first('platform') || p.platform,
    message_ids: [...new Set([...all.flatMap((r) => r.message_ids || []), id])].slice(-20),
    ship_to: pick('ship_to') || '', shipped_at: [...all.map((r) => r.shipped_at), p.status === 'shipped' ? at : null].filter(Boolean).sort()[0] || null,
    delivered_at: [...all.map((r) => r.delivered_at), p.status === 'delivered' ? at : null].filter(Boolean).sort()[0] || null,
    source_id: newer ? id : row.source_id, last_at: newer ? at : row.last_at, updated_at: new Date().toISOString(),
  }
  const { error } = row ? await db.from('mail_orders').update(next).eq('id', row.id) : await db.from('mail_orders').insert(next)
  if (error) throw error
  if (extra.length) await db.from('mail_orders').delete().in('id', extra.map((r) => r.id))
}

// 'done' when nothing is left to read, 'more' when the next run should carry on.
export async function scanOrders(db: SupabaseClient, acct: Account, token: string, deadline: number): Promise<'done' | 'more'> {
  const { data, error } = await db.from('mail_messages').select('id,provider_id,from_email,from_name,subject,received_at')
    .eq('account_id', acct.id).eq('order_checked', false).not('folder', 'in', '(spam,drafts,sent)')
    .gte('received_at', new Date(Date.now() - DAYS * 864e5).toISOString())
    .or(`subject.imatch."${CANDIDATE_SUBJECT}",from_email.imatch."${CANDIDATE_SENDER}"`)
    .order('received_at').limit(BATCH)
  if (error) throw error
  for (const m of data || []) {
    if (Date.now() > deadline - 4000) return 'more'
    try {
      const body = await bodyOf(db, acct, token, m)
      const p = parseOrder({ ...m, from_email: m.from_email || '', from_name: m.from_name || '', subject: m.subject || '', ...body })
      if (p) await merge(db, acct, m.id, new Date(m.received_at).toISOString(), p)
    } catch (e) {
      if (!(e instanceof ProviderError && e.status === 404)) throw e
    }
    await db.from('mail_messages').update({ order_checked: true }).eq('id', m.id)
  }
  return (data || []).length < BATCH ? 'done' : 'more'
}
