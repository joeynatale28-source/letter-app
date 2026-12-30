// Triage runs after every sync on mail Letter hasn't looked at yet: a category (Primary / Updates / Promotions /
// Social), spam and phishing signals (flags only, never a delete), contacts with the provider's display names, and
// your own lists and rules (blocked senders → Spam, rules → label / archive / read / star / spam). Moves go through
// the same provider-first modify() as the app, so Gmail and Outlook stay in step.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { clip } from './util.ts'
import { classify, riskOf, isPerson, isBulk, trustOf, type SenderDomain, type Sensitivity } from './classify.ts'
import { orgDomain } from './brands.ts'
export { classify, riskOf }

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
    const addresses = [...new Set(mine.map((r) => String(r.from_email || '')).filter(Boolean))]
    const [{ data: rules }, { data: senders }, { data: accts }, { data: labs }, { data: set }, { data: sent }] = await Promise.all([
      db.from('mail_rules').select('*').eq('user_id', uid).eq('enabled', true),
      db.from('mail_senders').select('address,kind').eq('user_id', uid),
      db.from('mail_accounts').select('id,email,provider').eq('user_id', uid),
      db.from('mail_labels').select('account_id,provider_id,name').eq('user_id', uid).eq('kind', 'user'),
      db.from('mail_settings').select('prefs').eq('user_id', uid).maybeSingle(),
      db.from('mail_messages').select('to_addrs').eq('user_id', uid).eq('folder', 'sent').order('received_at', { ascending: false }).limit(500),
    ])
    // Sender consistency: if any mail from an address is bulk, all of it is treated as bulk.
    const bulk = new Set<string>()
    for (let i = 0; i < addresses.length; i += 100) {
      const { data: theirs } = await db.from('mail_messages').select('from_email,list_unsub,auth').eq('user_id', uid).in('from_email', addresses.slice(i, i + 100)).limit(1000)
      for (const x of theirs || []) if (isBulk(x as any)) bulk.add(String(x.from_email).toLowerCase())
    }
    // What Letter knows about these senders' domains, so a verified company is not flagged.
    const hosts = [...new Set(addresses.map((a) => a.toLowerCase().split('@')[1] || '').filter(Boolean).flatMap((d) => [d, orgDomain(d)]))], domains = new Map<string, SenderDomain>()
    for (let i = 0; i < hosts.length; i += 100) {
      const { data: ds } = await db.from('mail_domains').select('domain,official,dmarc,logo_source').eq('user_id', uid).in('domain', hosts.slice(i, i + 100))
      for (const d of ds || []) domains.set(d.domain, d as SenderDomain)
    }
    const prefs = (set?.prefs || {}) as { categoryBySender?: Record<string, string>; spamSensitivity?: Sensitivity }
    const level: Sensitivity = prefs.spamSensitivity || 'normal'
    const wroteTo = new Set<string>((sent || []).flatMap((x: any) => (x.to_addrs || []).map((a: any) => String(a.email || '').toLowerCase())))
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
    const saves: (() => PromiseLike<unknown>)[] = []
    for (const m of mine) {
      const ctx = { bulk, byAddress: prefs.categoryBySender, own, wroteTo }
      const upd: any = { triaged: true, category: classify(m as any, ctx) }
      const fromMe = own.has(String(m.from_email).toLowerCase())
      // A failed DMARC check stays flagged even for a trusted sender: the point is that it may not be them.
      const forged = (m as any).auth?.dmarc === 'fail'
      upd.risk = !fromMe && m.folder !== 'drafts' && (forged || !isIn(allowed, m.from_email)) ? riskOf(m as any, level, trustOf(m as any, domains)) : null
      upd.person = !['sent', 'drafts'].includes(m.folder) && isPerson(m as any, ctx, upd.category, !!upd.risk)
      saves.push(() => db.from('mail_messages').update(upd).eq('id', m.id))
      if (fromMe) for (const a of [...(m.to_addrs || []), ...(m.cc_addrs || [])]) see(a, m.received_at)
      else see({ email: m.from_email, name: m.from_name }, m.received_at)
      if (fromMe || m.folder === 'trash' || m.folder === 'sent' || m.folder === 'drafts') continue
      if (m.folder !== 'spam' && isIn(blocked, m.from_email)) { push({ move: 'spam' }, m.id); continue }
      for (const r of rules || []) {
        if (!ruleMatches(r, { ...m })) continue
        const A = r.actions || {}
        hits.set(r.id, (hits.get(r.id) || 0) + 1)
        if (A.spam && m.folder !== 'spam') { push({ move: 'spam' }, m.id); break }
        // On a mail server a folder is where the message is, so filing it already takes it out of the Inbox.
        const filed = A.label && (accts || []).find((x) => x.id === m.account_id)?.provider === 'imap' && labelFor(m, String(A.label))
        if (A.archive && !filed && m.folder === 'inbox') push({ move: 'archive' }, m.id)
        if (A.read && !m.is_read) push({ read: true }, m.id)
        if (A.star && !m.is_starred) push({ starred: true }, m.id)
        if (A.label) { const lid = labelFor(m, String(A.label)); if (lid) push({ add_labels: [lid] }, m.id) }
      }
    }
    // Newest first, ten at a time.
    for (let i = 0; i < saves.length; i += 10) await Promise.all(saves.slice(i, i + 10).map((f) => f()))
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
