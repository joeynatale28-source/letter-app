// Where a parcel is, from the carriers, through LastScanned (USPS, UPS, FedEx, DHL, Amazon and the rest; it works out the
// carrier from the number). The free plan is 3 lookups a day and repeats count, so Letter never polls: a parcel is asked
// about at most once a day (UTC, as the plan counts), either when its email is opened or in the evening check, and the
// answer is kept on the order. A delivered parcel is never asked about again. The database hands out the day's 3
// (mail_ships_due, mail_ship_open), so nothing here can ask for more.
//   LASTSCANNED_API_KEY   from app.lastscanned.com. Without it this does nothing and orders follow the emails alone.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { env, clip } from './util.ts'

const API = 'https://api.lastscanned.com/v1/track/'
const LIVE: Record<string, string> = { label_created: 'InfoReceived', in_transit: 'InTransit', out_for_delivery: 'OutForDelivery', delivered: 'Delivered', exception: 'Exception', returned: 'Returned' }
const STAGE: Record<string, string> = { InfoReceived: 'ordered', InTransit: 'shipped', AvailableForPickup: 'shipped', DeliveryFailure: 'shipped', Exception: 'shipped', Returned: 'shipped', OutForDelivery: 'out', Delivered: 'delivered' }
export type Order = { id: string; tracking: string; carrier: string; status: string }
export type Event = { at: string | null; local: string | null; text: string; place: string }
export type Save = { id: string; checked?: boolean; live_status?: string; detail?: string; location?: string; at?: string; eta?: string; stage?: string; late?: boolean; events?: Event[]; error?: string }
export const tracking = () => !!env('LASTSCANNED_API_KEY')

const day = (v: unknown) => (String(v || '').match(/^\d{4}-\d\d-\d\d/) || [])[0]
const time = (v: unknown) => { const t = Date.parse(String(v || '')); return t ? new Date(t).toISOString() : null }
const place = (v: any): string => clip(typeof v === 'string' ? v : v && typeof v === 'object' ? [v.city, v.state, v.country].filter(Boolean).join(', ') : '', 120)

// One parcel's answer as what to save. No status in it means nothing about the parcel is changed.
export function readAnswer(o: Order, x: any): Save {
  const events: Event[] = (Array.isArray(x?.events) ? x.events : []).slice(0, 12).map((e: any) => ({ at: time(e?.timestamp), local: e?.localTime ? clip(String(e.localTime), 40) : null, text: clip(String(e?.description || e?.status || ''), 200), place: place(e?.location) }))
  const said = `${x?.statusDescription || ''} ${events[0]?.text || ''}`
  let live = LIVE[String(x?.status || '')]
  if (!live) return { id: o.id, error: 'not_found' }
  if (live === 'Exception' && /\b(available for pick ?up|ready for pick ?up|held at)\b/i.test(said)) live = 'AvailableForPickup'
  else if (live === 'Exception' && /\b(delivery attempt|attempted|notice left|no access)\b/i.test(said)) live = 'DeliveryFailure'
  const stage = STAGE[live]
  return {
    id: o.id, checked: true, live_status: live, events, detail: clip(String(x.statusDescription || events[0]?.text || ''), 300) || undefined, location: events[0]?.place || undefined,
    at: (live === 'Delivered' && time(x.deliveredAt)) || events[0]?.at || undefined,
    eta: live === 'Delivered' || live === 'Returned' ? undefined : day(x.estimatedDelivery),
    // "Label made" never takes back an email that said it shipped.
    stage: stage === 'ordered' && o.status !== '' ? undefined : stage,
    late: live === 'DeliveryFailure' || live === 'Exception' ? true : live === 'Delivered' || live === 'OutForDelivery' ? false : undefined,
  }
}
// A failed lookup saves only why. The last known status stays, and the parcel is asked about again the next day.
const WHY: Record<string, string> = { not_found: 'not_found', unknown_carrier: 'unknown_carrier', bad_request: 'unknown_carrier', postcode_required: 'postcode', rate_limited: 'quota', unauthorized: 'key', credits_used: 'quota' }
async function ask(o: Order): Promise<Save> {
  try {
    const r = await fetch(API + encodeURIComponent(o.tracking), { headers: { authorization: 'Bearer ' + env('LASTSCANNED_API_KEY'), accept: 'application/json' }, signal: AbortSignal.timeout(45_000) })
    const x = await r.json().catch(() => null)
    if (r.ok && x && !x.error) return readAnswer(o, x)
    const code = String(x?.error?.code || '')
    console.warn('parcel', o.carrier, r.status, code, clip(String(x?.error?.message || ''), 200))
    return { id: o.id, error: WHY[code] || (r.status === 429 ? 'quota' : r.status === 401 ? 'key' : 'unavailable') }
  } catch (e) { console.warn('parcel', o.carrier, (e as Error).message); return { id: o.id, error: 'unavailable' } }
}
async function check(db: SupabaseClient, rows: Order[]) {
  if (!rows.length) return 0
  const { error } = await db.rpc('mail_ships_save', { p_rows: await Promise.all(rows.map(ask)) })
  if (error) throw error
  return rows.length
}
// The evening check: whatever is left of the day's lookups goes to the parcels due soonest.
export async function checkShipments(db: SupabaseClient) {
  if (!tracking()) return 0
  const { data, error } = await db.rpc('mail_ships_due', { p_limit: 3 })
  if (error) throw error
  return await check(db, (data?.rows || []) as Order[])
}
// An open email about a parcel not asked about today. Answers with the order as saved, or null when nothing was asked.
export async function checkOne(db: SupabaseClient, uid: string, id: string) {
  if (!tracking() || !/^[0-9a-f-]{36}$/i.test(id)) return { order: null }
  const { data, error } = await db.rpc('mail_ship_open', { p_user: uid, p_order: id })
  if (error) throw error
  if (!await check(db, (data || []) as Order[])) return { order: null }
  const { data: row } = await db.from('mail_orders').select('*').eq('id', id).eq('user_id', uid).maybeSingle()
  if (row) delete row.user_id
  return { order: row }
}
