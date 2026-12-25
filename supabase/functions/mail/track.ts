// Where a parcel is, from the carriers, through 17TRACK (one service for USPS, UPS, FedEx, DHL and the rest; USPS itself
// only answers the sender). Asked on a schedule, never by an open page: undelivered parcels only, all of them in one
// request, and the answer is kept on the order. A delivered parcel is never asked about again.
//   TRACK17_API_KEY   from 17TRACK's API page. Without it this does nothing and orders follow the emails alone.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { env, clip } from './util.ts'

const API = 'https://api.17track.net/track/v2.4'
const MONTHLY = 90                    // the free plan starts 100 new parcels a month; following one costs nothing more
const CODE: Record<string, number> = { usps: 21051, ups: 100002, fedex: 100003, dhl: 100001 }
const STAGE: Record<string, string> = { InfoReceived: 'ordered', InTransit: 'shipped', AvailableForPickup: 'shipped', DeliveryFailure: 'shipped', Exception: 'shipped', OutForDelivery: 'out', Delivered: 'delivered' }
const NEXT_MIN: Record<string, number> = { OutForDelivery: 60, AvailableForPickup: 720, NotFound: 720, InfoReceived: 480 }
type Order = { id: string; tracking: string; carrier: string; status: string; check_ref: string | null; checked_at: string | null; last_at: string | null; live_at: string | null }
export type Save = { id: string; ref?: string; checked?: boolean; live_status?: string; detail?: string; location?: string; at?: string; eta?: string; stage?: string; late?: boolean; next_min: number | null; error?: string }
export const tracking = () => !!env('TRACK17_API_KEY')

async function call(path: string, body: unknown): Promise<any> {
  const r = await fetch(API + path, { method: 'POST', headers: { '17token': env('TRACK17_API_KEY'), 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) })
  const j = await r.json().catch(() => null)
  if (!r.ok || !j || j.code !== 0) throw new Error(`17TRACK ${r.status} ${clip(JSON.stringify(j?.data?.errors || j?.code || ''), 200)}`)
  return j.data || {}
}
const day = (v: unknown) => (String(v || '').match(/^\d{4}-\d\d-\d\d/) || [])[0]
// One parcel's answer as what to save.
export function readAnswer(o: Order, x: any, now = Date.now()): Save {
  const t = x?.track_info || {}, live = String(t.latest_status?.status || '')
  if (!live) return { id: o.id, checked: true, next_min: 720, error: 'no status in the answer' }
  const e = t.latest_event || {}, when = Date.parse(e.time_utc || e.time_iso || '') || 0, est = t.time_metrics?.estimated_delivery_date || {}
  const stage = STAGE[live], quiet = now - Math.max(when, Date.parse(o.live_at || '') || 0, Date.parse(o.last_at || '') || 0)
  // Nothing new for a month: the carrier has stopped, so Letter does too.
  const over = live === 'Delivered' || live === 'Expired' || quiet > 30 * 864e5
  return {
    id: o.id, checked: true, live_status: live, detail: clip(e.description, 300) || undefined, location: clip(e.location, 120) || undefined, at: when ? new Date(when).toISOString() : undefined,
    eta: live === 'Delivered' ? undefined : day(est.to) || day(est.from),
    // "Label made" never takes back an email that said it shipped.
    stage: stage === 'ordered' && o.status !== '' ? undefined : stage,
    late: live === 'DeliveryFailure' || live === 'Exception' ? true : live === 'Delivered' ? false : undefined,
    next_min: over ? null : NEXT_MIN[live] || 240,
  }
}
export async function checkShipments(db: SupabaseClient) {
  if (!tracking()) return 0
  const { data, error } = await db.rpc('mail_ships_due', { p_limit: 40 })
  if (error) throw error
  const rows = (data?.rows || []) as Order[]; if (!rows.length) return 0
  const out: Save[] = [], month = new Date().toISOString().slice(0, 10)
  const fresh = rows.filter((o) => !o.check_ref), room = Math.max(0, MONTHLY - Number(data?.registered || 0))
  for (const o of fresh.slice(room)) out.push({ id: o.id, next_min: 1440, error: 'monthly limit reached' })
  const start = fresh.slice(0, room), known = rows.filter((o) => o.check_ref)
  try {
    if (start.length) {
      const d = await call('/register', start.map((o) => ({ number: o.tracking, ...(CODE[o.carrier] ? { carrier: CODE[o.carrier] } : {}), auto_detection: true })))
      const no = new Map<string, any>((d.rejected || []).map((x: any) => [String(x.number), x.error || {}]))
      for (const o of start) {
        const err = no.get(o.tracking)
        if (!err || err.code === -18019901) out.push({ id: o.id, ref: month, next_min: err ? 1 : 20 })          // already registered counts as registered
        else if (err.code === -18019908) out.push({ id: o.id, next_min: 1440, error: 'monthly limit reached' })
        else out.push({ id: o.id, checked: true, next_min: null, error: clip(err.message || String(err.code), 200) })   // a number no carrier knows, or a carrier the plan leaves out (USPS)
      }
    }
    if (known.length) {
      const d = await call('/gettrackinfo', known.map((o) => ({ number: o.tracking })))
      const got = new Map<string, any>((d.accepted || []).map((x: any) => [String(x.number), x]))
      for (const o of known) out.push(got.has(o.tracking) ? readAnswer(o, got.get(o.tracking)) : { id: o.id, checked: true, next_min: 720, error: 'not in the answer' })
    }
  } catch (e) { const seen = new Set(out.map((x) => x.id)); for (const o of rows) if (!seen.has(o.id)) out.push({ id: o.id, next_min: 120, error: clip((e as Error).message, 200) }) }
  const { error: e2 } = await db.rpc('mail_ships_save', { p_rows: out }); if (e2) throw e2
  return out.length
}
