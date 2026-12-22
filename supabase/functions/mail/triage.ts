// Triage runs after every sync on mail Letter hasn't looked at yet: a category (Primary / Updates / Promotions /
// Social), spam and phishing signals (flags only, never a delete), contacts with the provider's display names, and
// your own lists and rules (blocked senders → Spam, rules → label / archive / read / star / spam). Moves go through
// the same provider-first modify() as the app, so Gmail and Outlook stay in step.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { clip } from './util.ts'

const FREEMAIL = /^(gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|aol|proton|protonmail|gmx|mail|zoho)\.[a-z.]+$/i
const BRANDS = ['paypal', 'apple', 'amazon', 'microsoft', 'google', 'netflix', 'chase', 'wells fargo', 'irs', 'docusign', 'fedex', 'ups', 'usps', 'dhl', 'coinbase', 'venmo', 'zelle', 'instagram', 'facebook', 'meta']
const URGENT = /\b(urgent|immediately|within 24 hours|account (will be )?(suspended|locked|closed)|verify your (account|identity)|unusual (sign[- ]in|activity)|final notice|act now|confirm your (password|details)|payment (failed|declined)|wire transfer|gift ?cards?|crypto|bitcoin|you('ve| have) won|claim your (prize|reward)|inheritance|lottery)\b/i
const PROMO = /\b(sale|% ?off|deal|discount|coupon|promo|offer|limited time|free shipping|shop now|new arrivals|last chance|black friday|cyber monday|exclusive)\b/i
const UPDATE = /\b(receipt|order|invoice|statement|shipped|delivered|tracking|confirm(ation|ed)|reservation|booking|itinerary|password|security alert|sign[- ]in|verification|your account|subscription|renewal|payment)\b/i
const SOCIAL_DOMAINS = /(facebook|facebookmail|linkedin|instagram|twitter|x\.com|tiktok|pinterest|reddit|discord|snapchat|nextdoor|strava)\./i
const NOREPLY = /^(no-?reply|do-?not-?reply|notifications?|alerts?|news(letter)?|info|hello|team|marketing|updates?|mailer|support|billing)[@+.]/i

const domainOf = (e: string) => String(e || '').toLowerCase().split('@')[1] || ''
const base = (d: string) => d.split('.').slice(-2).join('.')

// Signals from what sync knows (headers and preview). The reading pane adds link checks on the full body.
export function riskOf(m: any) {
  // Strong signals (impersonation) flag on their own. Weak ones (a different Reply-To, money words) only together,
  // so ordinary newsletters and shops aren't marked as risky.
  const strong: string[] = [], weak: string[] = []
  const fromD = domainOf(m.from_email), name = String(m.from_name || '').toLowerCase()
  const text = `${m.subject || ''} ${m.snippet || ''}`
  const brand = BRANDS.find((b) => new RegExp('\\b' + b + '\\b').test(name) || String(m.subject || '').toLowerCase().includes(b + ' account'))
  if (brand && fromD && !base(fromD).includes(brand.replace(/\s+/g, '')) && (FREEMAIL.test(fromD) || !fromD.includes(brand.split(' ')[0]))) strong.push(`Says it’s from ${brand.replace(/\b\w/g, (c) => c.toUpperCase())}, but was sent from ${fromD}`)
  const nameEmail = (String(m.from_name || '').match(/[\w.+-]+@[\w-]+\.[\w.]+/) || [])[0]
  if (nameEmail && domainOf(nameEmail) !== fromD) strong.push(`The sender’s name shows ${nameEmail}, but the real address is ${m.from_email}`)
  if (/xn--/i.test(fromD)) strong.push('The sender’s domain uses look-alike characters')
  const rt = (m.reply_to || [])[0]?.email
  if (rt && fromD && !m.list_unsub && base(domainOf(rt)) !== base(fromD) && !FREEMAIL.test(fromD)) weak.push(`Replies go to ${rt}, not to ${fromD}`)
  if (URGENT.test(text)) weak.push('Pressure or money language (“' + clip((text.match(URGENT) || [''])[0], 40) + '”)')
  if (!strong.length && weak.length < 2) return null
  const why = [...strong, ...weak]
  return { score: Math.min(1, Math.round((strong.length * 0.5 + weak.length * 0.25) * 100) / 100), why }
}
export function categoryOf(m: any) {
  if (m.category) return m.category
  const d = domainOf(m.from_email), local = String(m.from_email || '').toLowerCase()
  const text = `${m.subject || ''} ${m.snippet || ''}`
  if (SOCIAL_DOMAINS.test(d)) return 'social'
  if (m.list_unsub && PROMO.test(text)) return 'promotions'
  if (UPDATE.test(text) && (NOREPLY.test(local) || m.list_unsub)) return 'updates'
  if (m.list_unsub) return PROMO.test(text) ? 'promotions' : 'updates'
  if (NOREPLY.test(local)) return 'updates'
  return 'primary'
}

const contains = (hay: string, needle: string) => !!needle && String(hay || '').toLowerCase().includes(String(needle).toLowerCase().trim())
function fromMatches(email: string, pat: string) {
  const e = String(email || '').toLowerCase(), p = String(pat || '').toLowerCase().trim()
  if (!p) return true
  if (p.startsWith('@')) return e.endsWith(p) || e.endsWith('.' + p.slice(1))
  return e === p || e.includes(p)
}
export function ruleMatches(rule: any, m: any) {
  const x = rule.match || {}
  if (!x.from && !x.subject && !x.to) return false
  if (x.from && !(fromMatches(m.from_email, x.from) || contains(m.from_name, x.from))) return false
  if (x.subject && !contains(m.subject, x.subject)) return false
  if (x.to && !(m.to_addrs || []).some((a: any) => contains(a.email, x.to) || contains(a.name, x.to))) return false
  return true
}

type Modify = (uid: string, b: any) => Promise<{ done: string[]; failed: any[] }>
export async function triage(db: SupabaseClient, modify: Modify, onlyUser?: string, limit = 400) {
  let q = db.from('mail_messages').select('id,user_id,account_id,folder,subject,snippet,from_name,from_email,to_addrs,cc_addrs,reply_to,received_at,labels,list_unsub,category,is_read,is_starred,auth').eq('triaged', false).order('received_at', { ascending: false }).limit(limit)
  if (onlyUser) q = q.eq('user_id', onlyUser)
  const { data: rows, error } = await q
  if (error || !rows?.length) return { triaged: 0, moved: 0 }
  const users = [...new Set(rows.map((r) => r.user_id))]
  let moved = 0
  for (const uid of users) {
    const mine = rows.filter((r) => r.user_id === uid)
    const [{ data: rules }, { data: senders }, { data: accts }, { data: labs }] = await Promise.all([
      db.from('mail_rules').select('*').eq('user_id', uid).eq('enabled', true),
      db.from('mail_senders').select('address,kind').eq('user_id', uid),
      db.from('mail_accounts').select('id,email,provider').eq('user_id', uid),
      db.from('mail_labels').select('account_id,provider_id,name').eq('user_id', uid).eq('kind', 'user'),
    ])
    // A rule's label is a name; each account has its own label with that name (Gmail Label_ id, Outlook category).
    const labelFor = (m: any, name: string) => {
      const a = (accts || []).find((x) => x.id === m.account_id); if (!a) return null
      if (a.provider === 'outlook') return name
      const l = (labs || []).find((x) => x.account_id === m.account_id && x.name.toLowerCase() === name.toLowerCase()); return l ? l.provider_id : null
    }
    const own = new Set((accts || []).map((a) => String(a.email).toLowerCase()))
    const blocked = (senders || []).filter((s) => s.kind === 'block').map((s) => s.address)
    const allowed = (senders || []).filter((s) => s.kind === 'allow').map((s) => s.address)
    const isIn = (list: string[], email: string) => list.some((p) => fromMatches(email, p) && (p.startsWith('@') || p === String(email).toLowerCase()))
    // contacts: the display name exactly as the provider sent it
    const people = new Map<string, { email: string; name: string; at: string }>()
    const see = (a: any, at: string) => { const e = String(a?.email || '').toLowerCase(); if (!e || own.has(e) || e.length > 320) return; const p = people.get(e); if (!p || (a.name && !p.name) || at > p.at) people.set(e, { email: e, name: clip(a.name || p?.name || '', 300), at: at > (p?.at || '') ? at : p!.at }) }
    const actions = new Map<string, any[]>()   // json(action) -> ids
    const hits = new Map<string, number>()
    const push = (b: any, id: string) => { const k = JSON.stringify(b); actions.set(k, [...(actions.get(k) || []), id]) }
    for (const m of mine) {
      const upd: any = { triaged: true, category: categoryOf(m) }
      const fromMe = own.has(String(m.from_email).toLowerCase())
      if (!fromMe && !isIn(allowed, m.from_email)) upd.risk = riskOf(m); else upd.risk = null
      // A failed DMARC check stays flagged whatever else the message looks like.
      if (!fromMe && (m as any).auth?.dmarc === 'fail') upd.risk = { score: 1, why: [`Failed ${(m as any).auth.domain}’s sender check (DMARC), so it may not really be from them`, ...(upd.risk?.why || [])] }
      await db.from('mail_messages').update(upd).eq('id', m.id)
      if (fromMe) for (const a of [...(m.to_addrs || []), ...(m.cc_addrs || [])]) see(a, m.received_at)
      else see({ email: m.from_email, name: m.from_name }, m.received_at)
      if (fromMe || m.folder === 'trash' || m.folder === 'sent' || m.folder === 'drafts') continue
      if (m.folder !== 'spam' && isIn(blocked, m.from_email)) { push({ move: 'spam' }, m.id); continue }
      for (const r of rules || []) {
        if (!ruleMatches(r, { ...m })) continue
        const A = r.actions || {}
        hits.set(r.id, (hits.get(r.id) || 0) + 1)
        if (A.spam && m.folder !== 'spam') { push({ move: 'spam' }, m.id); break }
        if (A.archive && m.folder === 'inbox') push({ move: 'archive' }, m.id)
        if (A.read && !m.is_read) push({ read: true }, m.id)
        if (A.star && !m.is_starred) push({ starred: true }, m.id)
        if (A.label) { const lid = labelFor(m, String(A.label)); if (lid) push({ add_labels: [lid] }, m.id) }
      }
    }
    for (const [k, ids] of actions) { try { const r = await modify(uid, { ...JSON.parse(k), ids }); moved += r.done.length } catch (e) { console.error('triage modify', e) } }
    for (const [id, n] of hits) { const r = (rules || []).find((x) => x.id === id); await db.from('mail_rules').update({ hits: (r?.hits || 0) + n }).eq('id', id) }
    // Two batches, so a contact seen without a name never loses the name it already has.
    for (const named of [true, false]) {
      const list = [...people.values()].filter((p) => !!p.name === named)
      for (let i = 0; i < list.length; i += 200) {
        await db.from('mail_contacts').upsert(list.slice(i, i + 200).map((p) => named ? { user_id: uid, email: p.email, name: p.name, last_at: p.at } : { user_id: uid, email: p.email, last_at: p.at }), { onConflict: 'user_id,email' })
      }
    }
  }
  return { triaged: rows.length, moved }
}
