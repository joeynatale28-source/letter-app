// Where a message belongs, and why it might not be what it seems. Pure functions: no database, no network.
//   primary    = people, and anything that is not clearly one of the others
//   updates    = transactional: tracking, receipts, confirmations, security and account notices, service alerts
//   promotions = bulk and marketing: newsletters, offers, "we miss you"
//   social     = social networks: posts, follows, messages waiting there
// One sender lands in one place. The only exception is a receipt or notice from a sender who also markets: that
// message still goes to Updates. Moving a message teaches Letter where that sender belongs.
import { CLAIMS, SHOP_SENDERS, FREEMAIL_DOMAIN, lookalike, orgDomain } from './brands.ts'

export type Category = 'primary' | 'updates' | 'promotions' | 'social'
export type Msg = { from_email?: string | null; from_name?: string | null; subject?: string | null; snippet?: string | null; list_unsub?: string | null; reply_to?: { email?: string }[] | null; auth?: { dmarc?: string; domain?: string; bulk?: boolean; hint?: string | null } | null }
export type Ctx = { bulk?: Set<string>; byAddress?: Record<string, string>; own?: Set<string>; wroteTo?: Set<string> }

const SALES = /(\b\d{1,2}% ?off\b|\bsave \d|\bsale\b|\bdeals?\b|\bdiscount|\bcoupon|\bpromo\b|limited[- ]time|free shipping|shop now|new arrivals|last chance|black friday|cyber monday|\bgift guide\b|\bup to \$?\d|\bgifts? (they|you)('|’)ll|\bexclusive offer)/i
const TRANSACTION = new RegExp([
  String.raw`\b(receipt|invoice|order (#|number|no\.?|confirm|update|has|is)|your (order|package|shipment|delivery|refund|receipt|statement|subscription|appointment|reservation|booking|payment|ticket))`,
  String.raw`\border #?[0-9-]{4,}|\b(shipped|out for delivery|was delivered|has been delivered|expected delivery|tracking (number|update)|arriving (today|tomorrow))`,
  String.raw`\b(refund(ed)?|payment (received|failed|declined|confirmation|due)|statement is (ready|available)|amount due|auto[- ]?pay)`,
  String.raw`\b(verification code|security code|one[- ]time (code|password|passcode)|sign[- ]?in (code|link|attempt)|new (sign[- ]?in|login|device)|security alert|password (reset|change|was)|reset your password|2[- ]step|two[- ]factor)`,
  String.raw`\b(verify (your|the) (email|account)|confirm your (email|account)|(email|account) (verification|confirmation))`,
  String.raw`\b(used to sign[- ]in|account (was|has been) (used|accessed)|sign[- ]?in to |secure link|has expired|activity report|client case|google data requested|sub-?processor)`,
  String.raw`\b(reservation|booking|itinerary|boarding pass|check[- ]in (is|for)|your flight|e-?ticket)\b`,
  String.raw`\b(will expire|expires? (in|on|soon)|is expiring|(subscription|plan|membership) (has |was )?(ended|expired|renew|cancel)|renewal (notice|reminder))`,
  String.raw`\b(terms (of (service|use) )?(update|change)|updat\w* (to )?(our |the )?(terms|privacy|policy|data processing)|privacy (policy|notice) update|data processing addendum|updating our terms)`,
  String.raw`\b(you(’|')?ve (removed|added|changed|linked|reached)|you (removed|added|changed|linked)|access token|limit reached|reached your .{0,30}limit|case (registration|#)|support (ticket|case)|new assignment|new text message|message from your doctor|records? request)`,
].join('|'), 'i')
const SOCIAL = /(^|\.)(facebookmail|facebook|linkedin|instagram|twitter|x|tiktok|pinterest|reddit|redditmail|discord|snapchat|nextdoor|strava)\.(com|net)$/i
const AUTOMATED = /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|auto[-_.]?reply|notifications?|notify|alerts?|news(letter)?s?|info|hello|hi|hey|team|marketing|offers?|deals?|promo(tions)?|updates?|mailer|email|mail|support|help|billing|accounts?|receipts?|orders?|service|store[-_.]?news|members?|rewards|community|welcome|invoice\+?[\w.+-]*|renewals?|weekly|digest|reply|contact|sales|privacy|security)([-_.+].*)?$|no[-_.]?reply|newsletter|[-_.]noreply/i
const MARKETING_LOCAL = /^(news(letter)?s?|marketing|offers?|deals?|promo(tions)?|store[-_.]?news|rewards|weekly|digest|email|hello|hi|hey)([-_.+].*)?$|newsletter|marketing/i
const MARKETING_HOST = /(^|\.)(marketing|promo|promotions|offers|news|newsletter|em|email|infoemail|e|engage|hello|shop|store|creators?|mktg|campaign)\d*\./i
const RELAY = /_at_.+@(icloud\.com|privaterelay\.appleid\.com)$/i

const parts = (email: string) => { const [local = '', domain = ''] = email.split('@'); return { local, domain } }
export function isAutomated(email: string) { const { local, domain } = parts(email); return AUTOMATED.test(local) || MARKETING_HOST.test(domain) || RELAY.test(email) }
export const isBulk = (m: Msg, ctx: Ctx = {}) => !!m.list_unsub || !!m.auth?.bulk || !!ctx.bulk?.has(String(m.from_email || '').toLowerCase())
export function isTransactional(m: Msg) {
  const subject = String(m.subject || '')
  if (SALES.test(subject)) return false
  return TRANSACTION.test(subject) || (!subject && TRANSACTION.test(String(m.snippet || '')))
}

export function classify(m: Msg, ctx: Ctx = {}): Category {
  const email = String(m.from_email || '').toLowerCase()
  const chosen = ctx.byAddress?.[email]
  if (chosen === 'primary' || chosen === 'updates' || chosen === 'promotions' || chosen === 'social') return chosen
  if (ctx.own?.has(email)) return 'primary'
  // What Gmail keeps in its Primary tab, or Outlook in Focused (mailing lists aside), stays in Primary here too.
  if (m.auth?.hint === 'primary' || (m.auth?.hint === 'focused' && !isBulk(m, ctx) && !SOCIAL.test(email.split('@')[1] || ''))) return 'primary'
  // Muse writes to Joey directly: always Primary, unless the message fails muse.ai's sender check.
  if (/@([a-z0-9-]+\.)*muse\.ai$/.test(email) && m.auth?.dmarc !== 'fail') return 'primary'
  // No sender at all: never filed away with the marketing, so its warning is seen.
  if (!email) return 'primary'
  const { local, domain } = parts(email)
  const bulk = isBulk(m, ctx), automated = isAutomated(email)
  // A receipt, sign-in or expiry notice from a machine is one even if you have replied to that address before.
  if ((automated || /^(familysafety|pvm-ccm|case|ticket)/i.test(local)) && isTransactional(m)) return 'updates'
  // A person writing from a personal address (and not through a mailing list) is always Primary.
  if (ctx.wroteTo?.has(email) && !bulk) return 'primary'
  if (FREEMAIL_DOMAIN.test(domain) && !bulk && !automated) return 'primary'
  if (isTransactional(m)) return 'updates'
  if (SOCIAL.test(domain) || m.auth?.hint === 'social') return 'social'
  // Service alerts stay in Updates even when they are sent like a newsletter.
  if (/^alerts?$/i.test(local) && !SALES.test(String(m.subject || ''))) return 'updates'
  if (MARKETING_LOCAL.test(local)) return 'promotions'
  // "email.company.com" alone proves nothing: Apple and others send sign-in notices from hosts like that.
  if (bulk) return 'promotions'
  if (SALES.test(`${m.subject || ''} ${m.snippet || ''}`)) return 'promotions'
  if (automated) return MARKETING_HOST.test(domain) && m.auth?.hint === 'promotions' ? 'promotions' : 'updates'
  return m.auth?.hint === 'promotions' ? 'promotions' : m.auth?.hint === 'updates' ? 'updates' : 'primary'
}

// ---------- Written by a person? ----------
// Needs Reply only ever holds mail a person wrote. When unsure the answer is no: a missing chip is better than a newsletter
// that asks for an answer. A person is somebody you have written to, a personal address, or a name that matches its address
// ("Dana Lopez" at dana@…). Machines, mailing lists, receipts, notices and anything Letter warns about never count.
export function isPerson(m: Msg, ctx: Ctx, category: Category, risky = false): boolean {
  const email = String(m.from_email || '').toLowerCase(), { local, domain } = parts(email)
  if (!email || risky || category !== 'primary' || ctx.own?.has(email) || isBulk(m, ctx) || isAutomated(email)) return false
  if (SOCIAL.test(domain) || /(^|\.)muse\.ai$/.test(domain) || /^(auto(matic|mated)?[- ]?(reply|response)|out of (the )?office|undeliverable|delivery status notification)\b/i.test(String(m.subject || ''))) return false
  if (FREEMAIL_DOMAIN.test(domain)) return true
  // A service desk is not a person, even one you have written to.
  if (/^(case|ticket|requests?|jira|zendesk|freshdesk)\b/i.test(local) || /\b(service ?desk|help ?desk|support|team|customer|assistant|bot|notifications?|no-?reply|management)\b/i.test(String(m.from_name || ''))) return false
  if (isTransactional(m) && !/^re:/i.test(String(m.subject || ''))) return false
  if (ctx.wroteTo?.has(email)) return true
  // "Dana from Acme" and "Dana Lopez (Acme)" are Dana.
  const words = String(m.from_name || '').replace(/["']/g, '').replace(/\s*(\(.*|\||,| (from|at|via|w\/) ).*$/i, '').trim().split(/\s+/)
  if (!words[0] || words.length > 3 || !words.every((w) => /^\p{Lu}[\p{L}’.-]*$/u.test(w))) return false
  const plain = (w: string) => w.toLowerCase().normalize('NFD').replace(/[^a-z]/g, ''), first = plain(words[0]), last = plain(words[words.length - 1])
  return first.length > 1 && !orgDomain(domain).includes(first) && (local.includes(first) || (words.length > 1 && last.length > 2 && local.includes(last)))
}

// ---------- Warnings ----------
const BRANDS = ['paypal', 'apple', 'amazon', 'microsoft', 'google', 'netflix', 'chase', 'wells fargo', 'irs', 'docusign', 'fedex', 'ups', 'usps', 'dhl', 'coinbase', 'venmo', 'zelle', 'instagram', 'facebook', 'meta']
const URGENT = /\b(urgent|immediately|within 24 hours|account (will be )?(suspended|locked|closed)|verify your (account|identity)|unusual (sign[- ]in|activity)|final notice|act now|confirm your (password|details)|payment (failed|declined)|wire transfer|gift ?cards?|crypto|bitcoin|you('ve| have) won|claim your (prize|reward)|inheritance|lottery|will be (deleted|terminated)|action (needed|required))\b/i
export type Sensitivity = 'low' | 'normal' | 'high'

// A verified company (the ones that carry the check) is never flagged by Letter itself, only by you. `known` is a company
// Letter knows by its own domain; the others must also not borrow someone's name, so an impostor never gets this pass.
export type Trust = 'known' | 'verified' | ''
export type SenderDomain = { domain: string; official?: boolean; dmarc?: string | null; logo_source?: string | null }
export function trustOf(m: Msg, domains: Map<string, SenderDomain>): Trust {
  const d = parts(String(m.from_email || '').toLowerCase()).domain
  if (m.auth?.dmarc !== 'pass' || !d || FREEMAIL_DOMAIN.test(d) || SHARED_SENDER.test(d)) return ''
  const own = domains.get(d), art = own?.logo_source ? own : domains.get(orgDomain(d))
  if (!own) return ''
  if (own.official) return 'known'
  return art?.logo_source && (art.logo_source === 'bimi' || own.dmarc === 'reject' || own.dmarc === 'quarantine') ? 'verified' : ''
}
// Services that sign mail for whoever writes through them.
const SHARED_SENDER = /(^|\.)(icloud\.com|privaterelay\.appleid\.com|txt\.voice\.google\.com|shopifyemail\.com)$/

// A verified domain that calls itself somebody else (or looks like somebody else's) is not that company.
function borrowsName(m: Msg) {
  const d = parts(String(m.from_email || '').toLowerCase()).domain, name = String(m.from_name || '').toLowerCase()
  return lookalike(d) || CLAIMS.some(([n, ok]) => new RegExp(`^(the )?${n}( inc\\.?| llc)?$|\\b${n} (support|security|team|billing|accounts?|service|help)\\b`).test(name) && !ok.includes(orgDomain(d)))
    || BRANDS.some((b) => new RegExp('\\b' + b + '\\b').test(name) && !orgDomain(d).includes(b.replace(/\s+/g, '')))
}

export function riskOf(m: Msg, level: Sensitivity = 'normal', trust: Trust = '') {
  if (trust === 'known' || (trust === 'verified' && !borrowsName(m))) return null
  // Strong signals flag on their own. Weak ones (a different Reply-To, pressure words) need company, except on High.
  const strong: string[] = [], weak: string[] = []
  const email = String(m.from_email || '').toLowerCase()
  const fromD = parts(email).domain, name = String(m.from_name || '').toLowerCase()
  const text = `${m.subject || ''} ${m.snippet || ''}`
  if (m.auth?.dmarc === 'fail') strong.push(`Failed ${m.auth.domain || fromD}’s sender check (DMARC), so it may not really be from them`)
  if (!email) strong.push('It has no sender address')
  else if (!m.subject && !String(m.from_name || '').trim()) weak.push('It has no subject and no sender name')
  const brand = BRANDS.find((b) => new RegExp('\\b' + b + '\\b').test(name) || String(m.subject || '').toLowerCase().includes(b + ' account'))
  if (brand && fromD && !orgDomain(fromD).includes(brand.replace(/\s+/g, '')) && (FREEMAIL_DOMAIN.test(fromD) || !fromD.includes(brand.split(' ')[0]))) strong.push(`Says it’s from ${brand.replace(/\b\w/g, (c) => c.toUpperCase())}, but was sent from ${fromD}`)
  // "PlayStation Support" from somewhere that isn't PlayStation's.
  const claim = !SHOP_SENDERS[email] && CLAIMS.find(([n]) => new RegExp(`^(the )?${n}( inc\\.?| llc)?$|\\b${n} (support|security|team|billing|accounts?|service|help)\\b`).test(name))
  if (claim && fromD && !claim[1].includes(orgDomain(fromD))) strong.push(`Says it’s from ${claim[0].replace(/\b\w/g, (c) => c.toUpperCase())}, but was sent from ${fromD}`)
  if (fromD && lookalike(fromD)) strong.push(`${fromD} is made to look like another company’s domain`)
  const nameEmail = (String(m.from_name || '').match(/[\w.+-]+@[\w-]+\.[\w.]+/) || [])[0]
  if (nameEmail && parts(nameEmail.toLowerCase()).domain !== fromD) strong.push(`The sender’s name shows ${nameEmail}, but the real address is ${email}`)
  if (/xn--/i.test(fromD)) strong.push('The sender’s domain uses look-alike characters')
  const rt = m.reply_to?.[0]?.email
  if (rt && fromD && !m.list_unsub && orgDomain(parts(rt.toLowerCase()).domain) !== orgDomain(fromD) && !FREEMAIL_DOMAIN.test(fromD)) weak.push(`Replies go to ${rt}, not to ${fromD}`)
  const u = text.match(URGENT)
  if (u) weak.push(`Pressure or money language (“${u[0].slice(0, 40)}”)`)
  const flag = strong.length > 0 || (level === 'normal' && weak.length >= 2) || (level === 'high' && weak.length >= 1)
  if (!flag) return null
  return { score: Math.min(1, Math.round((strong.length * 0.5 + weak.length * 0.25) * 100) / 100), why: [...strong, ...weak] }
}
