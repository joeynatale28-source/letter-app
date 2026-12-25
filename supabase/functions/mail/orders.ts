// Orders and parcels, read from the mail itself. Each order-looking message is read once, at sync time, and what it
// says is merged into one small row per order (mail_orders). Nothing is polled from a carrier, nothing is parsed
// when a message is opened, and no body is stored for this.

export type OrderMail = { from_email: string; from_name: string; subject: string; html: string; text: string; received_at: string }
export type Parsed = {
  order_no: string; tracking: string; carrier: string; track_url: string; status: '' | 'ordered' | 'shipped' | 'out' | 'delivered'
  delayed: boolean; eta: string; eta_note: string; product: string; items: number; image_url: string
  merchant: string; merchant_email: string; platform: string; ship_to: string
}
export const RANK: Record<string, number> = { '': 0, ordered: 1, shipped: 2, out: 3, delivered: 4 }
// Which messages are worth reading at all (subject or sender); the parser then decides.
export const CANDIDATE_SUBJECT = 'order|shipped|shipment|shipping|deliver|on (its|the) way|package|tracking|parcel'
export const CANDIDATE_SENDER = 'shopifyemail|tracking|@(.*[.])?(ups|fedex|usps|dhl)[.]|ship|order'

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', zwnj: '', zwj: '', reg: '®', trade: '™', times: '×', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', copy: '©' }
const decode = (s: string) => s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
  if (e[0] !== '#') return ENT[e.toLowerCase()] ?? m
  const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)
  return n > 0 && n < 0x10ffff ? String.fromCodePoint(n) : m
})
// The message as lines of plain text, one per block, so "what comes before × 1" can be answered.
export function lines(html: string, text: string): string[] {
  const src = html
    ? html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(style|script|head|title)\b[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/\s+/g, ' ').replace(/<(br|\/p|\/div|\/tr|\/td|\/li|\/h\d|\/table)\b[^>]*>/gi, '\n').replace(/<[^>]*>/g, ' ')
    : text
  return decode(src).replace(/[\u200b-\u200f\u2060\ufeff\u00ad\u034f]/g, '').split('\n').map((l) => l.replace(/[ \t\u00a0\u2000-\u200a]+/g, ' ').trim()).filter(Boolean)
}

const CARRIERS: Record<string, { host: RegExp; url: (n: string) => string }> = {
  ups: { host: /(^|\.)ups\.com$/, url: (n) => `https://www.ups.com/track?tracknum=${n}` },
  usps: { host: /(^|\.)usps\.(com|gov)$/, url: (n) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}` },
  fedex: { host: /(^|\.)fedex\.com$/, url: (n) => `https://www.fedex.com/fedextrack/?trknbr=${n}` },
  dhl: { host: /(^|\.)dhl\.(com|de)$/, url: (n) => `https://www.dhl.com/en/express/tracking.html?AWB=${n}` },
  amazon: { host: /(^|\.)amazon\.(com|ca|co\.uk|de)$/, url: () => 'https://www.amazon.com/progress-tracker/package' },
}
const CARRIER_WORDS: [string, RegExp][] = [['fedex', /\b(fed ?ex|fdx)\b/i], ['usps', /\b(usps|u\.s\. postal|postal service)\b/i], ['ups', /\bUPS\b/], ['dhl', /\bdhl\b/i], ['amazon', /\bamazon logistics\b/i]]

function statusOf(subject: string, body: string): { status: Parsed['status']; delayed: boolean } {
  const delayed = /\b(delivery (is )?delayed|(package|shipment|order) (is |has been )?delayed)\b/i.test(subject + ' ' + body.slice(0, 600))
  const read = (s: string, strict: boolean): Parsed['status'] => {
    if (/\bout for delivery\b/i.test(s) && !(strict && /\b(when|once|will be)\b[^.]{0,40}out for delivery/i.test(s))) return 'out'
    if (/\b(was|has been|is) delivered\b|^delivered\b|\b(item|package) delivered\b|\bdelivered:/i.test(s)) return 'delivered'
    if (strict ? /\b(has|have) (been )?shipped\b|\bis on (its|the) way\b|\bshipped!|^order shipped\b|\bshipping confirmation\b/i.test(s)
      : /\bshipped\b|\bon (its|the) way\b|\bshipping confirmation\b|\bexpected delivery\b/i.test(s)) return 'shipped'
    if (!strict && /\b(order\b.{0,30}\bconfirm|confirmation of your order|thank you for your order|order received|we('ve| have) received your order)/i.test(s)) return 'ordered'
    return ''
  }
  let status = read(subject, false)
  if (!status) status = read(body.slice(0, 900), true)
  if (!status && /\bthank you for your order\b|\bgetting your order ready\b/i.test(body.slice(0, 900))) status = 'ordered'
  return { status, delayed }
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const WEEKDAY = '(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:mon|tue|wed|thu|fri|sat|sun)\\.?'
const DATE = `(?:(?:${WEEKDAY}),?\\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?\\s+\\d{1,2}(?:,?\\s+\\d{4})?`
const ETA = new RegExp(`(?:\\b(?:estimated|expected|scheduled)\\s+(?:delivery|arrival)(?:\\s+date)?|\\bETA\\b|\\barriving\\b|\\barrives\\b)(?:\\s+is)?(?:\\s+(?:on|by))?\\s*[:\\-–]?\\s*(${DATE}|today|tomorrow|(?:${WEEKDAY})\\b)((?:,?\\s+arriving)?,?\\s+(?:by\\s+\\d{1,2}(?::\\d\\d)?\\s*[ap]\\.?m\\.?|between\\s+\\d{1,2}(?::\\d\\d)?\\s*[ap]m\\s+and\\s+\\d{1,2}(?::\\d\\d)?\\s*[ap]m))?`, 'i')
// The date as the email gives it, as a calendar day. "Today" and weekdays count from when it was sent (US Eastern).
export function etaOf(s: string, sent: string): { eta: string; eta_note: string } {
  const m = ETA.exec(s); if (!m) return { eta: '', eta_note: '' }
  const [y0, mo0, d0] = new Date(sent).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }).split('-').map(Number)
  const ref = Date.UTC(y0, mo0 - 1, d0), word = m[1].toLowerCase()
  let at = ref
  const md = /(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?/.exec(word)
  if (md) {
    at = Date.UTC(+(md[3] || y0), MONTHS.indexOf(md[1]), +md[2])
    if (!md[3] && at - ref < -90 * 864e5) at = Date.UTC(y0 + 1, MONTHS.indexOf(md[1]), +md[2])
  } else if (word === 'tomorrow') at = ref + 864e5
  else if (word !== 'today') {
    const want = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(word.slice(0, 3))
    at = ref + ((want - new Date(ref).getUTCDay() + 7) % 7) * 864e5
  }
  return { eta: new Date(at).toISOString().slice(0, 10), eta_note: (m[2] || '').replace(/^,?\s*(arriving\s*)?/i, '').trim().slice(0, 60) }
}

// A forwarded notice names its shop in the forwarded header, not in who forwarded it.
function sender(m: OrderMail, ls: string[]): { name: string; email: string } {
  if (/^(fwd?|fw):/i.test(m.subject)) {
    const at = ls.findIndex((l) => /^-*\s*(begin )?forwarded message/i.test(l))
    const x = /From:\s*"?([^<"\n]{1,60}?)"?\s*<\s*([^<>\s]+@[^<>\s]+?)\s*>/i.exec(ls.slice(Math.max(0, at), Math.max(0, at) + 12).join(' '))
    if (x) return { name: x[1].trim(), email: x[2].toLowerCase() }
    const raw = /From:\s*([^<\n]{1,60}?)\s*&?l?t?;?\s*<?([\w.+-]+@[\w.-]+\.\w+)/i.exec(ls.join(' '))
    if (raw) return { name: raw[1].trim(), email: raw[2].toLowerCase() }
  }
  return { name: m.from_name || m.from_email.split('@')[0], email: m.from_email.toLowerCase() }
}

const attr = (tag: string, name: string) => decode((new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag) || []).slice(1).find((v) => v != null) || '')
// Only pictures that are known to be of the product: a shop's line-item image, or one marked as such. Guessing
// shows logos and banners as "your item", which is worse than an icon.
export function productImage(html: string): string {
  for (const [tag] of html.matchAll(/<img\b[^>]*>/gi)) {
    const src = attr(tag, 'src'), cls = attr(tag, 'class')
    if (!/^https:\/\//i.test(src) || /logo|icon|spacer|social|badge|pixel|\.gif(\?|$)/i.test(src)) continue
    if (/order-list__product-image|product[-_]?(image|img|photo|thumb)|item[-_]?(image|img|photo|thumb)/i.test(cls)
      || /static\.bhphoto\.com\/images\/images\d+x\d+\//i.test(src)
      || /images-(na\.ssl-images-|)amazon\.com\/images\/I\//i.test(src)
      || /cdn\.shopify\.com\/s\/files\/.*_(compact|small|medium)(_cropped)?\./i.test(src)) return src.slice(0, 600)
  }
  return ''
}

const tidy = (s: string) => s.replace(/\s+/g, ' ').replace(/^[\s:–-]+|[\s:|–-]+$/g, '').trim().slice(0, 140)
const NOT_A_NAME = /^(order|subtotal|total|shipping|tax|qty|quantity|item|items|price|view|track|hi|your|ship(ped)? to|payment|discount)\b|^[$£€]|^US\$/i
export function productOf(ls: string[]): { product: string; items: number } {
  const all = ls.join('\n')
  let product = '', items = 0
  // "Name × 2" (Shopify and many shops), on one line or with the × on the next.
  const times = [...all.matchAll(/^(.{3,140}?)\s*\n?\s*×\s*(\d{1,3})\b/gm)].filter((x) => !NOT_A_NAME.test(x[1].trim()))
  if (times.length) { product = tidy(times[0][1]); items = times.reduce((n, x) => n + +x[2], 0) }
  // B&H: name, then "B&H #SKU", then "QTY: n".
  if (!product) {
    const i = ls.findIndex((l) => /B&H\s*#\s*\w+/.test(l))
    if (i >= 0) {
      const same = ls[i].split(/B&H\s*#/)[0]
      product = tidy(same.length > 6 ? same : ls[i - 1] || '')
      items = [...all.matchAll(/\bQTY:\s*(\d{1,3})/gi)].reduce((n, x) => n + +x[1], 0)
    }
  }
  if (!product) {
    const i = ls.findIndex((l) => /^(shipped items|items in this shipment|items shipped)\b/i.test(l))
    if (i >= 0) {
      const rest = [ls[i].replace(/^[a-z ]+:?/i, ''), ...ls.slice(i + 1, i + 4)].map(tidy).filter((l) => l.length > 3 && !NOT_A_NAME.test(l))
      if (rest.length) { product = tidy(rest[0].split(/\s+(US)?\$\s?\d/)[0]); items = +((/quantity\s*[:×x]?\s*(\d{1,3})/i.exec(all) || [])[1] || 1) }
    }
  }
  return { product, items }
}

// Only the town and ZIP of where it is going, from the block that says so.
export function shipTo(ls: string[]): string {
  const i = ls.findIndex((l) => /^(ship(ping|ped)? to|shipping address|deliver(y|ing)? (to|address))\b/i.test(l))
  if (i < 0) return ''
  const x = /([A-Z][A-Za-z .'-]{1,30}),?\s+([A-Z]{2}),?\s+(\d{5})(?!\d)/.exec(ls.slice(i, i + 8).join('\n').split('\n').find((l) => /[A-Z]{2},?\s+\d{5}/.test(l)) || '')
  return x ? `${x[1].trim()}, ${x[2]} ${x[3]}` : ''
}

export function parseOrder(m: OrderMail): Parsed | null {
  const ls = lines(m.html, m.text), flat = ls.join(' '), subject = m.subject.replace(/^((re|fwd?|fw):\s*)+/i, '')
  const who = sender(m, ls)
  const { status, delayed } = statusOf(subject, flat)
  if (!status && !delayed) return null

  const order_no = (/\border\s*(?:number|no\.?|#)?\s*[#:]\s*([A-Z]{0,4}-?\d[\dA-Z-]{2,24})\b/i.exec(subject) || /\border\s*(?:number|no\.?|#)?\s*[#:]\s*([A-Z]{0,4}-?\d[\dA-Z-]{2,24})\b/i.exec(flat) || /\border\b.{0,30}?\b(\d{3}-\d{7}-\d{7})\b/i.exec(flat) || [])[1] || ''

  let tracking = '', carrier = '', link = ''
  const hrefs = [...m.html.matchAll(/href\s*=\s*["'](https?:\/\/[^"']+)["']/gi)].map((x) => decode(x[1]))
  for (const h of hrefs) {
    let u: URL; try { u = new URL(h) } catch { continue }
    const k = Object.keys(CARRIERS).find((c) => CARRIERS[c].host.test(u.hostname.toLowerCase()))
    if (!k || !/track|trk|tlabels/i.test(u.pathname + u.search)) continue
    carrier = carrier || k; link = link || u.href
    const n = ['tracknum', 'trknbr', 'tracknumbers', 'tLabels', 'qtc_tLabels1', 'AWB', 'tracking-id', 'trackingNumber'].map((p) => u.searchParams.get(p)).find((v) => v && /^[A-Z0-9]{8,34}$/i.test(v.trim()))
    if (n) { tracking = n.trim(); carrier = k; link = u.href; break }
  }
  if (!tracking) {
    const all = subject + ' \n ' + flat
    const t = /\btracking\s*(?:number|#|no\.?)?\s*(?:is)?\s*[:#]?\s*(1Z[0-9A-Z]{16}|(?:TBA|JJD)\d{9,20}|[A-Z]{2}\d{9}US|\d{4}(?: ?\d{4}){1,6}(?: ?\d{1,3})?|\d{10,11})(?![A-Za-z0-9])/i.exec(all)
    const n = t ? t[1].replace(/\s+/g, '') : (/\b(1Z[0-9A-Z]{16})\b/.exec(all) || /\b(9[1-5]\d{18,24})\b/.exec(all) || [])[1] || ''
    if (/^[A-Z0-9]{8,34}$/i.test(n) && /\d{6}/.test(n)) tracking = n.toUpperCase()
  }
  // Without an order number or a tracking number it is talk about shipping, not an order.
  if (!order_no && !tracking) return null
  if (!carrier) {
    const near = (/(?:shipping method|shipped via|carrier|tracking)[^.]{0,80}/i.exec(flat) || [])[0] || ''
    carrier = (CARRIER_WORDS.find(([, re]) => re.test(near)) || CARRIER_WORDS.find(([, re]) => re.test(who.email + ' ' + subject)) || CARRIER_WORDS.find(([, re]) => re.test(flat)) || [''])[0]
    if (!carrier && /^1Z/.test(tracking)) carrier = 'ups'
  }
  const track_url = link || (carrier && tracking ? CARRIERS[carrier].url(tracking) : carrier === 'amazon' ? CARRIERS.amazon.url('') : '')
  const when = status === 'delivered' ? { eta: '', eta_note: '' } : etaOf(subject + ' . ' + flat, m.received_at)
  const { product, items } = productOf(ls)
  const carrierMail = Object.values(CARRIERS).some((c) => c.host.test(who.email.split('@')[1] || ''))
  return {
    order_no: carrierMail ? '' : order_no, tracking, carrier, track_url, status, delayed, ...when, product, items,
    image_url: productImage(m.html), merchant: carrierMail ? '' : who.name.slice(0, 80), merchant_email: carrierMail ? '' : who.email.slice(0, 160),
    platform: /shopify/i.test(who.email) || /cdn\.shopify\.com/i.test(m.html) ? 'Shopify' : '', ship_to: shipTo(ls),
  }
}
