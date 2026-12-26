// A small IMAP client (RFC 3501 with the common extensions) for mail accounts that aren't Gmail or Outlook, and the
// reading of message structure, headers and text. Only what Letter needs: nothing is downloaded that isn't shown.
import { ProviderError, clip, decodeEntities, parseAddrs } from './util.ts'
import { decodeBytes } from './providers.ts'

const enc = new TextEncoder()
export const latin = (u: Uint8Array) => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return s }
export const unlatin = (s: string) => { const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u }
export const toB64 = (u: Uint8Array) => btoa(latin(u))
const STEP_MS = 20_000          // a server that says nothing for this long is treated as down

// ---------- Mailbox names travel in "modified UTF-7" ----------
export function utf7(s: string) {
  return s.replace(/&/g, '&-').replace(/[^\x20-\x7e]+/g, (run) => {
    const u = new Uint8Array(run.length * 2); for (let i = 0; i < run.length; i++) { const c = run.charCodeAt(i); u[i * 2] = c >> 8; u[i * 2 + 1] = c & 255 }
    return '&' + toB64(u).replace(/=+$/, '').replace(/\//g, ',') + '-'
  })
}
export function unutf7(s: string) {
  return s.replace(/&([^-]*)-/g, (_m, b) => {
    if (!b) return '&'
    try { const u = unlatin(atob(b.replace(/,/g, '/') + '='.repeat((4 - (b.length % 4)) % 4))); let o = ''; for (let i = 0; i + 1 < u.length; i += 2) o += String.fromCharCode(u[i] << 8 | u[i + 1]); return o } catch { return _m }
  })
}
const quote = (s: string) => '"' + s.replace(/[\\"]/g, '\\$&') + '"'
export const box = (name: string) => quote(name)      // names are kept exactly as the server writes them

// ---------- The connection ----------
export class Wire {
  private buf = new Uint8Array(65536); private a = 0; private b = 0
  constructor(public conn: Deno.Conn) {}
  private async more() {
    if (this.a > 0 && (this.a === this.b || this.b === this.buf.length)) { this.buf.copyWithin(0, this.a, this.b); this.b -= this.a; this.a = 0 }
    if (this.b === this.buf.length) { const n = new Uint8Array(this.buf.length * 2); n.set(this.buf.subarray(0, this.b)); this.buf = n }
    const n = await timed(this.conn.read(this.buf.subarray(this.b)), STEP_MS, () => this.close())
    if (n === null) throw new ProviderError(503, 'The mail server closed the connection')
    this.b += n
  }
  async line(): Promise<string> {
    let from = this.a
    for (;;) {
      const i = this.buf.subarray(0, this.b).indexOf(10, from)
      if (i >= 0) { const end = i > this.a && this.buf[i - 1] === 13 ? i - 1 : i; const s = latin(this.buf.subarray(this.a, end)); this.a = i + 1; return s }
      const done = this.b - this.a
      if (done > 8_000_000) throw new ProviderError(502, 'The mail server sent an unreadable answer')
      await this.more(); from = this.a + done
    }
  }
  async take(n: number): Promise<Uint8Array> {
    const out = new Uint8Array(n); let at = 0
    while (at < n) { if (this.a === this.b) { this.a = this.b = 0; await this.more() } const k = Math.min(n - at, this.b - this.a); out.set(this.buf.subarray(this.a, this.a + k), at); this.a += k; at += k }
    return out
  }
  async write(d: string | Uint8Array) {
    const u = typeof d === 'string' ? enc.encode(d) : d
    for (let i = 0; i < u.length;) i += await timed(this.conn.write(u.subarray(i, i + 65536)), STEP_MS, () => this.close())
  }
  close() { try { this.conn.close() } catch { /* closed */ } }
}
export function timed<T>(p: Promise<T>, ms: number, onLate?: () => void): Promise<T> {
  let t: ReturnType<typeof setTimeout>
  return Promise.race([p, new Promise<never>((_r, no) => { t = setTimeout(() => { p.catch(() => null); onLate?.(); no(new ProviderError(504, 'The mail server didn’t answer in time')) }, ms) })]).finally(() => clearTimeout(t))
}

// ---------- Answers ----------
export type Tok = string | null | Uint8Array | Tok[]
// `parts` alternates text and literals, as they arrived.
function parse(parts: (string | Uint8Array)[]): Tok[] {
  const root: Tok[] = [], stack: Tok[][] = [root]
  const top = () => stack[stack.length - 1]
  for (const p of parts) {
    if (typeof p !== 'string') { top().push(p); continue }
    let i = 0
    while (i < p.length) {
      const c = p[i]
      if (c === ' ') { i++; continue }
      if (c === '(') { const l: Tok[] = []; top().push(l); stack.push(l); i++; continue }
      if (c === ')') { if (stack.length > 1) stack.pop(); i++; continue }
      if (c === '"') { let s = ''; i++; while (i < p.length && p[i] !== '"') { if (p[i] === '\\') i++; s += p[i++] } i++; top().push(s); continue }
      let j = i, depth = 0
      while (j < p.length && (depth || (p[j] !== ' ' && p[j] !== '(' && p[j] !== ')'))) { if (p[j] === '[') depth++; else if (p[j] === ']') depth--; j++ }
      const w = p.slice(i, j); i = j
      if (/^\{\d+\+?\}$/.test(w) || /^~\{\d+\}$/.test(w)) continue     // the literal itself follows
      top().push(/^NIL$/i.test(w) ? null : w)
    }
  }
  return root
}
export const str = (t: Tok | undefined) => t == null ? '' : typeof t === 'string' ? t : t instanceof Uint8Array ? latin(t) : ''
export type Reply = { data: Tok[][]; text: string; code: string }
const BAD_LOGIN = /AUTHENTICATIONFAILED|AUTHORIZATIONFAILED|EXPIRED|invalid|incorrect|wrong|fail|denied|password|credential|not (allowed|permitted|enabled)|disabled|application-specific/i
const NOT_NOW = /UNAVAILABLE|INUSE|LIMIT|SERVERBUG|temporar|try again|too many|rate|unavailable|maximum number/i

export type Host = { host: string; port: number; security: 'ssl' | 'starttls'; user?: string }
export class Imap {
  private n = 0; private q: Promise<unknown> = Promise.resolve(); private open: string | null = null; private openRO = true
  local = false     // Proton Mail Bridge on this computer (only the connector can reach one: see bridge.ts)
  caps = new Set<string>(); sel = { validity: 0, exists: 0, next: 0, modseq: '' }; dead = false
  private constructor(private w: Wire) {}

  static async connect(h: Host, ms = 10_000): Promise<Imap> {
    let conn: Deno.Conn
    if (h.security === 'ssl') conn = await dial(() => Deno.connectTls({ hostname: h.host, port: h.port }), ms)
    else conn = await dial(() => Deno.connect({ hostname: h.host, port: h.port }), ms)
    let c = new Imap(new Wire(conn))
    const hello = await timed(c.w.line(), ms, () => c.w.close())
    if (!/^\* (OK|PREAUTH)/i.test(hello)) { c.close(); throw new ProviderError(503, 'The mail server refused the connection: ' + clip(hello.replace(/^\* \w+ ?/, ''), 160)) }
    if (h.security === 'starttls') {
      await c.cmd('STARTTLS')
      const tls = await dial(() => Deno.startTls(conn as Deno.TcpConn, { hostname: h.host }), ms)
      c = new Imap(new Wire(tls))
    }
    await c.capability()
    c.local = h.host === '127.0.0.1'
    return c
  }
  private async capability() { const r = await this.cmd('CAPABILITY'); this.caps = new Set(r.data.filter((d) => /^CAPABILITY$/i.test(str(d[0]))).flatMap((d) => d.slice(1).map((x) => str(x).toUpperCase()))) }
  has(c: string) { return this.caps.has(c) }
  async login(user: string, pass: string) {
    const ascii = /^[\x20-\x7e]*$/.test(user + pass)
    try {
      if (this.has('AUTH=PLAIN') && (!ascii || this.has('LOGINDISABLED'))) {
        const b = toB64(enc.encode(`\0${user}\0${pass}`))
        await this.cmd(['AUTHENTICATE PLAIN', { answer: b }])
      } else await this.cmd(ascii ? `LOGIN ${quote(user)} ${quote(pass)}` : ['LOGIN ', { lit: enc.encode(user) }, ' ', { lit: enc.encode(pass) }])
    } catch (e) {
      // Never let what was sent into an error text.
      if (e instanceof ProviderError && e.status === 400) { const why = e.body; throw new ProviderError(401, clip(why, 200), !NOT_NOW.test(why) && (BAD_LOGIN.test(why) || !why.trim())) }
      throw e
    }
    await this.capability()
    if (this.has('ENABLE') && this.has('UTF8=ACCEPT')) { /* names stay in modified UTF-7: simpler, and every server accepts it */ }
  }
  close() { if (!this.dead) { this.dead = true; this.w.write(`x LOGOUT\r\n`).catch(() => null).finally(() => this.w.close()) } }

  // One untagged or tagged answer, with its literals.
  private async read(): Promise<{ tag: string; rest: string; toks: Tok[] | null }> {
    const parts: (string | Uint8Array)[] = []
    for (;;) {
      const l = await this.w.line(); parts.push(l)
      const m = l.match(/~?\{(\d+)\+?\}$/)
      if (!m) break
      if (Number(m[1]) > 60 * 1024 * 1024) throw new ProviderError(413, 'That message is too large to open')
      parts.push(await this.w.take(Number(m[1])))
    }
    const first = parts[0] as string, sp = first.indexOf(' '), tag = sp < 0 ? first : first.slice(0, sp), rest = sp < 0 ? '' : first.slice(sp + 1)
    if (tag !== '*' || /^(OK|NO|BAD|BYE|PREAUTH)\b/i.test(rest)) return { tag, rest, toks: null }
    return { tag, rest, toks: parse([rest, ...parts.slice(1)]) }
  }
  private note(rest: string) {
    const m = rest.match(/\[(UIDVALIDITY|UIDNEXT|HIGHESTMODSEQ) (\d+)\]/i)
    if (m) { if (/^UIDV/i.test(m[1])) this.sel.validity = Number(m[2]); else if (/^UIDN/i.test(m[1])) this.sel.next = Number(m[2]); else this.sel.modseq = m[2] }
  }
  private async collect(tag: string, answer?: string): Promise<Reply> {
    const data: Tok[][] = []; let code = ''
    for (;;) {
      const r = await this.read()
      if (r.tag === '+') { await this.w.write((answer ?? '') + '\r\n'); continue }
      if (r.tag === '*') {
        if (r.toks) { data.push(r.toks); if (/^EXISTS$/i.test(str(r.toks[1]))) this.sel.exists = Number(str(r.toks[0])) } else { this.note(r.rest); const u = r.rest.match(/\[(COPYUID [^\]]+)\]/i); if (u) code = u[1] }
        continue
      }
      if (r.tag !== tag) continue
      this.note(r.rest)
      const m = r.rest.match(/^(OK|NO|BAD)\b ?(?:\[([^\]]*)\])? ?(.*)$/i)
      if (m && /^ok$/i.test(m[1])) return { data, text: m[3], code: m[2] || code }
      throw new ProviderError(400, clip([m?.[2], m?.[3] || r.rest].filter(Boolean).join(' '), 300))
    }
  }
  // Sends one command. Pieces: text, a literal, or the answer to the server's "+".
  async cmd(c: string | (string | { lit: Uint8Array } | { answer: string })[]): Promise<Reply> {
    const tag = 'L' + ++this.n
    try {
      if (typeof c === 'string') { await this.w.write(`${tag} ${c}\r\n`); return await this.collect(tag) }
      let line = tag + ' ', answer: string | undefined
      for (const p of c) {
        if (typeof p === 'string') line += p
        else if ('answer' in p) answer = p.answer
        else {
          await this.w.write(`${line}{${p.lit.length}}\r\n`); line = ''
          for (;;) { const r = await this.read(); if (r.tag === '+') break; if (r.tag === tag) throw new ProviderError(400, clip(r.rest.replace(/^(NO|BAD) /i, ''), 300)) }
          await this.w.write(p.lit)
        }
      }
      await this.w.write(line + '\r\n')
      return await this.collect(tag, answer)
    } catch (e) { if (!(e instanceof ProviderError && e.status === 400)) { this.dead = true; this.w.close() } throw e }
  }
  // Several commands in one go; an answer the server refuses comes back as null.
  async many(cs: string[]): Promise<(Reply | null)[]> {
    const out: (Reply | null)[] = []
    for (let i = 0; i < cs.length; i += 40) {
      const tags = cs.slice(i, i + 40).map((c) => ({ tag: 'L' + ++this.n, c }))
      await this.w.write(tags.map((t) => `${t.tag} ${t.c}\r\n`).join(''))
      for (const t of tags) { try { out.push(await this.collect(t.tag)) } catch (e) { if (!(e instanceof ProviderError && e.status === 400)) throw e; out.push(null) } }
    }
    return out
  }
  // One caller at a time: which mailbox is open belongs to the connection.
  run<T>(fn: () => Promise<T>): Promise<T> { const p = this.q.then(fn, fn); this.q = p.catch(() => null); return p }
  async select(name: string, write = false) {
    if (this.open === name && (!write || !this.openRO)) return this.sel
    this.open = null; this.sel = { validity: 0, exists: 0, next: 0, modseq: '' }
    try { await this.cmd(`${write ? 'SELECT' : 'EXAMINE'} ${box(name)}${this.has('CONDSTORE') ? ' (CONDSTORE)' : ''}`) }
    catch (e) { if (e instanceof ProviderError && e.status === 400) throw new ProviderError(404, 'That mailbox isn’t there any more'); throw e }
    this.open = name; this.openRO = !write
    return this.sel
  }
  forget() { this.open = null }
  async search(q: string | (string | { lit: Uint8Array })[]): Promise<number[]> {
    const r = await this.cmd(typeof q === 'string' ? 'UID SEARCH ' + q : ['UID SEARCH ', ...q])
    return r.data.filter((d) => /^SEARCH$/i.test(str(d[0]))).flatMap((d) => d.slice(1).map((x) => Number(str(x)))).filter((x) => x > 0)
  }
  // FETCH answers as { uid, <ITEM>: value }.
  async fetch(uids: number[] | string, items: string): Promise<Map<number, Record<string, Tok>>> {
    const out = new Map<number, Record<string, Tok>>()
    const set = typeof uids === 'string' ? uids : ranges(uids)
    if (!set) return out
    collectFetch(out, await this.cmd(`UID FETCH ${set} ${items}`))
    return out
  }
}
export function collectFetch(out: Map<number, Record<string, Tok>>, r: Reply | null) {
  for (const d of r?.data || []) {
    if (!/^FETCH$/i.test(str(d[1])) || !Array.isArray(d[2])) continue
    const o: Record<string, Tok> = {}, l = d[2] as Tok[]
    for (let i = 0; i + 1 < l.length; i += 2) o[str(l[i]).toUpperCase().replace(/<\d+>$/, '')] = l[i + 1]
    const uid = Number(str(o.UID)); if (uid) out.set(uid, { ...(out.get(uid) || {}), ...o })
  }
}
async function dial<T extends Deno.Conn>(fn: () => Promise<T>, ms: number): Promise<T> {
  const p = fn(); let late = false
  p.then((c) => { if (late) c.close() }, () => null)
  try { return await timed(p, ms, () => { late = true }) } catch (e) {
    if (e instanceof ProviderError) throw e
    const m = String((e as Error).message || e)
    throw new ProviderError(503, /certificate|UnknownIssuer|NotValidFor/i.test(m) ? 'The server’s security certificate isn’t valid for this address' : /lookup|resolve|name or service/i.test(m) ? 'There is no server at this address' : 'The server didn’t accept the connection')
  }
}
export { dial }
// 1,2,3,7 -> "1:3,7"
export function ranges(uids: number[]) {
  const s = [...new Set(uids)].sort((a, b) => a - b), out: string[] = []
  for (let i = 0; i < s.length;) { let j = i; while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++; out.push(j > i ? `${s[i]}:${s[j]}` : String(s[i])); i = j + 1 }
  return out.join(',')
}
export function chunk<T>(l: T[], n: number) { const o: T[][] = []; for (let i = 0; i < l.length; i += n) o.push(l.slice(i, i + n)); return o }

// ---------- Decoding ----------
export function fromTransfer(raw: Uint8Array, how: string): Uint8Array {
  const h = how.toLowerCase()
  if (h === 'base64') { let s = latin(raw).replace(/[^A-Za-z0-9+/]/g, ''); s = s.slice(0, s.length - (s.length % 4 === 1 ? 1 : 0)); try { return unlatin(atob(s + '='.repeat((4 - (s.length % 4)) % 4))) } catch { return new Uint8Array() } }
  if (h === 'quoted-printable') {
    const out = new Uint8Array(raw.length); let n = 0
    const hex = (c: number) => c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] !== 61) { out[n++] = raw[i]; continue }
      if (raw[i + 1] === 13 && raw[i + 2] === 10) { i += 2; continue }
      if (raw[i + 1] === 10) { i++; continue }
      const a = hex(raw[i + 1]), b = hex(raw[i + 2])
      if (a >= 0 && b >= 0) { out[n++] = a * 16 + b; i += 2 } else if (i + 2 < raw.length) out[n++] = 61
    }
    return out.subarray(0, n)
  }
  return raw
}
// =?utf-8?B?...?= in a header
export function words(s: string) {
  if (!s.includes('=?')) return s
  return s.replace(/(\?=)\s+(?==\?)/g, '$1').replace(/((?:=\?[^?\s]+\?[bq]\?[^?]*\?=)+)/gi, (run) => {
    const bits: { cs: string; u: Uint8Array }[] = []
    for (const m of run.matchAll(/=\?([^?\s]+)\?([bq])\?([^?]*)\?=/gi)) {
      const cs = m[1].split('*')[0].toLowerCase(), u = /b/i.test(m[2]) ? fromTransfer(unlatin(m[3]), 'base64') : fromTransfer(unlatin(m[3].replace(/_/g, ' ')), 'quoted-printable')
      const last = bits[bits.length - 1]
      // A character can be cut in two between neighbouring words, so the bytes are joined first.
      if (last && last.cs === cs) { const j = new Uint8Array(last.u.length + u.length); j.set(last.u); j.set(u, last.u.length); last.u = j } else bits.push({ cs, u })
    }
    return bits.map((b) => decodeBytes(b.u, b.cs)).join('')
  })
}
const text = (t: Tok | undefined) => t instanceof Uint8Array ? decodeBytes(t, 'utf-8') : t == null ? '' : decodeBytes(unlatin(str(t)), 'utf-8')
export function headers(t: Tok | undefined): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = []
  for (const l of text(t).split(/\r?\n/)) {
    if (/^[ \t]/.test(l) && out.length) { out[out.length - 1].value += ' ' + l.trim(); continue }
    const i = l.indexOf(':'); if (i > 0) out.push({ name: l.slice(0, i).trim(), value: l.slice(i + 1).trim() })
  }
  return out
}
const head = (h: { name: string; value: string }[], n: string) => (h.find((x) => x.name.toLowerCase() === n) || {}).value || ''
// Addresses are split before their names are decoded, so a comma inside a name stays inside it.
const addrs = (v: string) => parseAddrs(v).map((a) => ({ name: words(a.name), email: a.email }))

// ---------- Message structure ----------
export type Part = { num: string; type: string; charset: string; enc: string; size: number; cid: string; name: string; disp: string }
const params = (t: Tok | undefined) => { const o: Record<string, string> = {}; if (Array.isArray(t)) for (let i = 0; i + 1 < t.length; i += 2) o[str(t[i]).toLowerCase()] = text(t[i + 1]); return o }
function nameIn(p: Record<string, string>, k: string) {
  if (p[k]) return words(p[k])
  let ext = p[k + '*']; if (!ext) { for (let i = 0; ; i++) { const v = p[`${k}*${i}*`] ?? p[`${k}*${i}`]; if (v == null) break; ext = (ext || '') + v } }
  if (!ext) return ''
  const m = ext.match(/^([^']*)'[^']*'(.*)$/)
  return m ? decodeBytes(fromTransfer(unlatin(m[2].replace(/=/g, '=3D').replace(/%([0-9a-f]{2})/gi, '=$1')), 'quoted-printable'), (m[1] || 'utf-8').toLowerCase()) : ext
}
export function structure(t: Tok | undefined): Part[] {
  const out: Part[] = []
  const walk = (n: Tok, num: string) => {
    if (!Array.isArray(n)) return
    if (Array.isArray(n[0])) { let i = 0; while (Array.isArray(n[i])) { walk(n[i], num ? `${num}.${i + 1}` : String(i + 1)); i++ } return }
    const type = `${str(n[0])}/${str(n[1])}`.toLowerCase(), p = params(n[2])
    const d = n[type.startsWith('text/') ? 9 : type === 'message/rfc822' && Array.isArray(n[7]) ? 11 : 8]
    const dp = Array.isArray(d) ? params(d[1]) : {}
    out.push({ num: num || '1', type, charset: (p.charset || 'utf-8').toLowerCase(), enc: str(n[5]), size: Number(str(n[6])) || 0, cid: str(n[3]).replace(/^<|>$/g, ''), name: nameIn(dp, 'filename') || nameIn(p, 'name'), disp: Array.isArray(d) ? str(d[0]).toLowerCase() : '' })
  }
  walk(t ?? null, '')
  return out
}
export const isBody = (p: Part) => (p.type === 'text/plain' || p.type === 'text/html') && p.disp !== 'attachment' && !p.name
export const isInvite = (p: Part) => p.type === 'text/calendar' || p.type === 'application/ics'
export const sizeOf = (p: Part) => /base64/i.test(p.enc) ? Math.round(p.size * 0.73) : p.size
export const attachments = (ps: Part[]) => ps.filter((p) => !isBody(p) && !/^(multipart|application\/pgp-signature|application\/pkcs7-signature|application\/x-pkcs7-signature)/.test(p.type))
  .map((p) => ({ id: p.num, name: p.name || (isInvite(p) ? 'invite.ics' : p.type === 'message/rfc822' ? 'message.eml' : 'file'), mime: isInvite(p) ? 'text/calendar' : p.type, size: sizeOf(p), calendar: isInvite(p), cid: p.cid, inline: p.disp !== 'attachment' && !!p.cid }))

const day = (d: Date) => `${d.getUTCDate()}-${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]}-${d.getUTCFullYear()}`
export const imapDay = day
const ROW_HEADERS = 'FROM TO CC REPLY-TO SUBJECT DATE MESSAGE-ID IN-REPLY-TO REFERENCES LIST-UNSUBSCRIBE LIST-UNSUBSCRIBE-POST'
const stripHtml = (h: string) => decodeEntities(h.replace(/<(style|script|head|title)[\s\S]*?(<\/\1>|$)/gi, ' ').replace(/<!--[\s\S]*?(-->|$)/g, ' ').replace(/<[^>]*(>|$)/g, ' '))
// Messages of the open mailbox as mail_messages rows (without the folder, which the caller knows).
export async function readRows(c: Imap, uids: number[], idOf: (uid: number) => string) {
  const got = await c.fetch(uids, `(UID FLAGS INTERNALDATE BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS (${ROW_HEADERS})])`)
  // The first lines of each message, for the list: grouped by where the text sits, asked for in one go.
  const at = new Map<string, number[]>(), first = new Map<number, Part>()
  for (const [uid, f] of got) {
    const ps = structure(f.BODYSTRUCTURE).filter(isBody), p = ps.find((x) => x.type === 'text/plain' && x.size > 2) || ps[0]
    if (p) { first.set(uid, p); const k = `${p.num}]<0.${p.type === 'text/html' ? 8000 : 2000}>`; at.set(k, [...(at.get(k) || []), uid]) }
  }
  const keys = [...at.keys()], starts = await c.many(keys.map((k) => `UID FETCH ${ranges(at.get(k)!)} (UID BODY.PEEK[${k})`))
  const lead = new Map<number, Record<string, Tok>>(); starts.forEach((r) => collectFetch(lead, r))
  const rows: any[] = []
  for (const [uid, f] of got) {
    const flags = (Array.isArray(f.FLAGS) ? f.FLAGS : []).map((x) => str(x).toLowerCase())
    if (flags.includes('\\deleted')) continue
    const H = headers(Object.entries(f).find(([k]) => k.startsWith('BODY[HEADER'))?.[1]), ps = structure(f.BODYSTRUCTURE), atts = attachments(ps)
    const from = addrs(head(H, 'from'))[0] || { name: '', email: '' }
    const p = first.get(uid), raw = p && lead.get(uid)?.[`BODY[${p.num}]`]
    let snip = raw ? decodeBytes(trimUtf8(fromTransfer(raw instanceof Uint8Array ? raw : unlatin(str(raw)), p!.enc)), p!.charset) : ''
    if (p?.type === 'text/html') snip = stripHtml(snip)
    // When it arrived. Mail copied over from another service can carry the copying time, so a much older Date wins.
    const arrived = Date.parse(str(f.INTERNALDATE)) || Date.now(), dated = Date.parse(head(H, 'date'))
    const mid = clip((head(H, 'message-id').match(/<[^>]+>/) || [head(H, 'message-id')])[0], 500) || null
    const irt = clip((head(H, 'in-reply-to').match(/<[^>]+>/) || [''])[0], 500) || null, refs = head(H, 'references').match(/<[^>]+>/g) || []
    rows.push({
      provider_id: idOf(uid), thread_key: clip(refs[0] || irt || mid || idOf(uid), 500), internet_id: mid, in_reply_to: irt, refs: clip(refs.join(' '), 4000) || null,
      subject: clip(words(head(H, 'subject')), 1000), from_name: clip(from.name, 300), from_email: clip(from.email, 320),
      to_addrs: addrs(head(H, 'to')).slice(0, 100), cc_addrs: addrs(head(H, 'cc')).slice(0, 100), reply_to: addrs(head(H, 'reply-to')).slice(0, 10),
      snippet: clip(snip.replace(/[\u200b-\u200f\u034f\u00ad\ufeff]/g, '').replace(/\s+/g, ' ').trim(), 300).replace(/\0/g, ''),
      received_at: new Date(dated && arrived - dated > 2 * 864e5 ? dated : arrived).toISOString(),
      is_read: flags.includes('\\seen'), is_starred: flags.includes('\\flagged'), is_important: false,
      has_attachments: atts.some((a) => !a.inline), is_invite: ps.some(isInvite),
      list_unsub: clip(head(H, 'list-unsubscribe'), 2000) || null, list_unsub_post: /one-click/i.test(head(H, 'list-unsubscribe-post')),
    })
  }
  return rows
}
// A text cut off part way can end in half a character.
function trimUtf8(u: Uint8Array) { let n = u.length, k = 0; while (n && k < 3 && (u[n - 1] & 0xc0) === 0x80) { n--; k++ } if (n && u[n - 1] >= 0xc0) { const need = u[n - 1] >= 0xf0 ? 3 : u[n - 1] >= 0xe0 ? 2 : 1; return k >= need ? u : u.subarray(0, n - 1) } return u }
