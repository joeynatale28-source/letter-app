// Mail accounts on any IMAP server: sync, opening, read / star / move, folders, search, and the sent copy.
//
// How a mailbox maps to Letter: the server's Inbox, Sent, Drafts, Archive, Trash and Junk are Letter's folders of the
// same name, and every other mailbox is a folder of yours (a mail_labels row whose provider_id is the mailbox name).
// A message sits in exactly one mailbox, so moving it to a folder of yours moves it on the server too.
//   mail_messages.provider_id = <mailbox, base64url>.<uidvalidity>.<uid>
//   mail_accounts.sync_state  = { list, sep, prefix, listAt, boxes: { <mailbox>: what it looked like last time } }
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { HttpError, ProviderError, b64url, fromB64url, clip } from './util.ts'
import { decodeBytes } from './providers.ts'
import * as I from './imap.ts'
import type { Account } from './sync.ts'

const WINDOW_DAYS = 60, PER_RUN = 300, BATCH = 25, SLOW_EVERY = 10 * 60_000, FULL_EVERY = 30 * 60_000, LIST_EVERY = 30 * 60_000, MAX_BOXES = 100
type Role = 'inbox' | 'sent' | 'drafts' | 'archive' | 'trash' | 'spam' | 'user'
type Box = { name: string; role: Role; label: string }
type Seen = { v: number; next: number; n: number; un: number; mod?: string; done?: boolean; at?: number }
type State = { list?: Box[]; sep?: string; prefix?: string; listAt?: number; slowAt?: number; boxes?: Record<string, Seen>; [k: string]: unknown }

// What is sealed in mail_account_tokens for these accounts. It never leaves the server.
export type Secret = { user: string; pass: string; smtp_user?: string; smtp_pass?: string }
export const secretOf = (token: string): Secret => JSON.parse(token)

const enc = new TextEncoder(), dec = new TextDecoder()
export const idFor = (mailbox: string, validity: number, uid: number) => `${b64url(enc.encode(mailbox))}.${validity}.${uid}`
export const placeOf = (pid: string) => { const [m, v, u] = pid.split('.'); return { box: dec.decode(fromB64url(m)), v: Number(v), uid: Number(u) } }

// ---------- One connection per piece of work ----------
type Live = Account & { _imap?: I.Imap }
export async function withImap<T>(a: Account, token: string, fn: (c: I.Imap) => Promise<T>): Promise<T> {
  // A Proton Bridge account lives on the owner's computer: there is nothing here to connect to (see bridge.ts).
  if ((a.server as { bridge?: unknown })?.bridge) throw new ProviderError(503, 'On a Proton Bridge account this isn’t available in Letter. Do it in a Proton app.')
  const live = a as Live
  if (live._imap && !live._imap.dead) return fn(live._imap)
  const s = secretOf(token), h = (a.server as { imap?: I.Host })?.imap
  if (!h) throw new ProviderError(500, 'This account has no mail server saved. Remove it and add it again.')
  const c = await I.Imap.connect(h)
  try { await c.login(s.user, s.pass); live._imap = c; return await fn(c) } finally { live._imap = undefined; c.close() }
}

// ---------- Which mailbox is what ----------
const NAMES: [Role, RegExp][] = [
  ['sent', /^(sent|sent (items|messages|mail)|envoy[ée]s|gesendet|gesendete (objekte|elemente)|enviados|inviata|posta inviata|verzonden( items)?)$/i],
  ['drafts', /^(drafts?|brouillons?|entw[üu]rfe|borradores|bozze|concepten)$/i],
  ['trash', /^(trash|deleted( (items|messages))?|bin|corbeille|papierkorb|papelera|cestino|prullenbak)$/i],
  ['spam', /^(spam|junk( (e-?mail|mail))?|bulk( mail)?|courrier ind[ée]sirable|spamverdacht|correo no deseado|posta indesiderata)$/i],
  ['archive', /^(archives?|archiv|archivo|archivio|archief)$/i],
]
const USE: Record<string, Role> = { '\\sent': 'sent', '\\drafts': 'drafts', '\\trash': 'trash', '\\junk': 'spam', '\\spam': 'spam', '\\archive': 'archive' }
export async function listBoxes(c: I.Imap): Promise<{ list: Box[]; sep: string; prefix: string }> {
  let prefix = '', sep = '/'
  if (c.has('NAMESPACE')) { const r = (await c.many(['NAMESPACE']))[0]; const own = r?.data.find((d) => /^NAMESPACE$/i.test(I.str(d[0])))?.[1]; if (Array.isArray(own) && Array.isArray(own[0])) { prefix = I.str(own[0][0]); sep = I.str(own[0][1]) || sep } }
  let r = c.has('SPECIAL-USE') && c.has('LIST-EXTENDED') ? (await c.many(['LIST "" "*" RETURN (SPECIAL-USE)']))[0] : null
  if (!r) r = await c.cmd(c.has('XLIST') && !c.has('SPECIAL-USE') ? 'XLIST "" "*"' : 'LIST "" "*"')
  const raw = r.data.filter((d) => /^X?LIST$/i.test(I.str(d[0])) && d[3] != null).map((d) => ({ flags: (Array.isArray(d[1]) ? d[1] : []).map((x) => I.str(x).toLowerCase()), sep: I.str(d[2]), name: I.str(d[3]) }))
  if (raw[0]?.sep) sep = raw[0].sep
  const shown = (n: string) => I.unutf7(prefix && n.startsWith(prefix) ? n.slice(prefix.length) : n)
  const usable = raw.filter((b) => !b.flags.some((f) => ['\\noselect', '\\nonexistent', '\\all', '\\allmail', '\\flagged', '\\starred', '\\important'].includes(f)))
  const role = new Map<string, Role>()
  for (const b of usable) { if (/^inbox$/i.test(b.name) || b.flags.includes('\\inbox')) role.set(b.name, 'inbox'); else { const u = b.flags.map((f) => USE[f]).find(Boolean); if (u && ![...role.values()].includes(u)) role.set(b.name, u) } }
  // Servers that don't say: by name, top level only.
  for (const [k, re] of NAMES) if (![...role.values()].includes(k)) { const b = usable.find((x) => !role.has(x.name) && re.test(shown(x.name))); if (b) role.set(b.name, k) }
  // Proton Bridge also shows every label and "All Mail" as mailboxes holding copies, and your folders under "Folders/".
  const own = c.local ? usable.filter((b) => role.has(b.name) || !/^(labels(\W.*)?|folders|all mail|starred)$/i.test(shown(b.name))) : usable
  const list = own.map((b) => ({ name: b.name, role: role.get(b.name) || 'user' as Role, label: clip(shown(b.name).split(sep).join('/').replace(c.local ? /^Folders\// : /^$/, ''), 200) }))
  list.sort((a, b) => Number(b.role === 'inbox') - Number(a.role === 'inbox') || Number(a.role === 'user') - Number(b.role === 'user'))
  return { list: list.slice(0, MAX_BOXES), sep, prefix }
}
const place = (b: Box) => ({ folder: b.role === 'user' ? 'archive' : b.role, labels: b.role === 'user' ? [b.name] : [] })
async function saveFolders(db: SupabaseClient, a: Account, list: Box[]) {
  const mine = list.filter((b) => b.role === 'user')
  const { data: have } = await db.from('mail_labels').select('id,provider_id,name').eq('account_id', a.id).eq('kind', 'user')
  const old = new Map((have || []).map((l) => [l.provider_id, l])), names = new Set(mine.map((b) => b.name))
  const put = mine.filter((b) => old.get(b.name)?.name !== b.label)
  if (put.length) await db.from('mail_labels').upsert(put.map((b) => ({ user_id: a.user_id, account_id: a.id, provider_id: b.name, name: b.label, color: null, kind: 'user' })), { onConflict: 'account_id,provider_id' })
  const gone = (have || []).filter((l) => !names.has(l.provider_id)).map((l) => l.id)
  if (gone.length) await db.from('mail_labels').delete().in('id', gone)
}
async function ensureList(db: SupabaseClient, c: I.Imap, a: Account, st: State, fresh = false) {
  if (!fresh && st.list?.length && Date.now() - (st.listAt || 0) < LIST_EVERY) return
  Object.assign(st, await listBoxes(c), { listAt: Date.now() })
  await saveFolders(db, a, st.list!)
}

// ---------- Sync ----------
type Row = { id: string; provider_id: string; internet_id: string | null; is_read: boolean; is_starred: boolean }
async function ours(db: SupabaseClient, a: Account): Promise<Row[]> {
  const out: Row[] = []
  for (let from = 0; from < 50_000; from += 1000) {
    const { data, error } = await db.from('mail_messages').select('id,provider_id,internet_id,is_read,is_starred').eq('account_id', a.id).order('provider_id').range(from, from + 999)
    if (error) throw error
    out.push(...(data || []) as Row[]); if (!data || data.length < 1000) break
  }
  return out
}
// A quiet run asks the server one thing (how each mailbox looks) and touches the database not at all.
export function syncImap(db: SupabaseClient, a: Account, token: string, deadline: number) {
  return withImap(a, token, (c) => c.run(() => syncNow(db, c, a, deadline)))
}
async function syncNow(db: SupabaseClient, c: I.Imap, a: Account, deadline: number) {
  const st: State = { ...(a.sync_state || {}) }, first = !st.boxes
  st.boxes = { ...(st.boxes || {}) }
  await ensureList(db, c, a, st)
  let added = 0, changed = 0, removed = 0
  const slow = first || Date.now() - (st.slowAt || 0) > SLOW_EVERY || st.list!.some((b) => b.role === 'user' && !st.boxes![b.name]?.done)
  const look = st.list!.filter((b) => b.role !== 'user' || slow)
  const ask = `(MESSAGES UIDNEXT UIDVALIDITY UNSEEN${c.has('CONDSTORE') ? ' HIGHESTMODSEQ' : ''})`
  const status = async (l: Box[]) => {
    const res = await c.many(l.map((b) => `STATUS ${I.box(b.name)} ${ask}`)), out = new Map<string, Seen>()
    res.forEach((r, i) => { const d = r?.data.find((x) => /^STATUS$/i.test(I.str(x[0])))?.[2]; if (!Array.isArray(d)) return; const o: Record<string, string> = {}; for (let k = 0; k + 1 < d.length; k += 2) o[I.str(d[k]).toUpperCase()] = I.str(d[k + 1]); out.set(l[i].name, { v: Number(o.UIDVALIDITY), next: Number(o.UIDNEXT), n: Number(o.MESSAGES), un: Number(o.UNSEEN), mod: o.HIGHESTMODSEQ }) })
    return out
  }
  const now = await status(look)
  const differs = (b: Box) => { const s = now.get(b.name), w = st.boxes![b.name]; return !!s && (!w || !w.done || w.v !== s.v || w.next !== s.next || w.n !== s.n || w.un !== s.un || w.mod !== s.mod || Date.now() - (w.at || 0) > (b.role === 'inbox' && !s.mod ? SLOW_EVERY : FULL_EVERY)) }
  let work = look.filter(differs)
  let listed = new Set(st.list!.map((b) => b.name))
  const orphan = Object.keys(st.boxes).some((n) => !listed.has(n))
  if (work.length || orphan) {
    // Mail that left one mailbox may have gone to one that wasn't asked about: then look at them all.
    if (!slow && work.some((b) => { const w = st.boxes![b.name], s = now.get(b.name)!; return w && s.n - (s.next - w.next) < w.n })) {
      const rest = st.list!.filter((b) => !look.includes(b)); (await status(rest)).forEach((v, k) => now.set(k, v)); work = [...work, ...rest.filter(differs)]
    }
    const rows = await ours(db, a), by = new Map<string, Row[]>()
    for (const r of rows) { const k = placeOf(r.provider_id).box; by.set(k, [...(by.get(k) || []), r]) }
    // Letter may have made a mailbox since the list was read (an Archive, a new folder): ask again before calling anything gone.
    if ([...by.keys()].some((n) => !listed.has(n))) { await ensureList(db, c, a, st, true); listed = new Set(st.list!.map((b) => b.name)) }
    const gone: Row[] = [], flags = new Map<string, string[]>(), todo: { b: Box; uids: number[] }[] = []
    for (const [name, l] of by) if (!listed.has(name)) gone.push(...l)
    for (const n of Object.keys(st.boxes)) if (!listed.has(n)) delete st.boxes[n]
    const since = I.imapDay(new Date(Date.now() - WINDOW_DAYS * 864e5))
    for (const b of work) {
      if (Date.now() > deadline - 5000) { now.delete(b.name); continue }
      let sel: typeof c.sel
      try { sel = await c.select(b.name) } catch (e) { if (e instanceof ProviderError && e.status === 404) { now.delete(b.name); st.listAt = 0; continue } throw e }
      const known = new Map<number, Row>()
      for (const r of by.get(b.name) || []) { const p = placeOf(r.provider_id); if (p.v === sel.validity) known.set(p.uid, r); else gone.push(r) }
      const recent = sel.exists ? new Set(await c.search(`SINCE ${since} NOT DELETED`)) : new Set<number>()
      // Ours that the window doesn't show: older than the window, or gone.
      const doubt = [...known.keys()].filter((u) => !recent.has(u))
      const there = new Set<number>(); for (const k of I.chunk(doubt, 400)) for (const u of await c.search(`UID ${I.ranges(k)} NOT DELETED`)) there.add(u)
      for (const u of doubt) if (!there.has(u)) { gone.push(known.get(u)!); known.delete(u) }
      const was = st.boxes[b.name]
      if (known.size) {
        const seen = new Map<number, Record<string, I.Tok>>()
        if (was?.done && was.mod && was.v === sel.validity && c.has('CONDSTORE')) (await c.fetch('1:*', `(UID FLAGS) (CHANGEDSINCE ${was.mod})`)).forEach((v, k) => seen.set(k, v))
        else for (const k of I.chunk([...known.keys()], 800)) (await c.fetch(k, '(UID FLAGS)')).forEach((v, u) => seen.set(u, v))
        for (const [u, f] of seen) {
          const r = known.get(u); if (!r) continue
          const l = (Array.isArray(f.FLAGS) ? f.FLAGS : []).map((x) => I.str(x).toLowerCase()), read = l.includes('\\seen'), star = l.includes('\\flagged')
          if (read !== r.is_read || star !== r.is_starred) { const k = JSON.stringify({ is_read: read, is_starred: star }); flags.set(k, [...(flags.get(k) || []), r.id]) }
        }
      }
      todo.push({ b, uids: [...recent].filter((u) => !known.has(u)).sort((x, y) => y - x) })
    }
    for (const [k, ids] of flags) for (const part of I.chunk(ids, 200)) { const { error } = await db.from('mail_messages').update(JSON.parse(k)).in('id', part); if (error) throw error; changed += part.length }
    // New mail, newest first. A message that only changed mailbox keeps its row (and its snooze, category and text).
    const moved = new Map<string, Row>(); for (const r of gone) if (r.internet_id) moved.set(r.internet_id, r)
    const settled = new Set<string>()
    let left = PER_RUN
    for (const { b, uids } of todo) {
      const isNew = !!st.boxes[b.name]?.done
      let open = uids.length
      for (const part of I.chunk(uids, BATCH)) {
        if (left <= 0 || Date.now() > deadline - 6000) break
        const sel = await c.select(b.name), got = (await I.readRows(c, part, (u) => idFor(b.name, sel.validity, u))).map((r) => ({ ...r, ...place(b) }))
        const fresh: any[] = []
        for (const r of got) {
          const m = r.internet_id && moved.get(r.internet_id)
          if (m) {
            moved.delete(r.internet_id)
            const { error } = await db.from('mail_messages').update({ provider_id: r.provider_id, folder: r.folder, labels: r.labels, is_read: r.is_read, is_starred: r.is_starred, synced_at: new Date().toISOString() }).eq('id', m.id).eq('provider_id', m.provider_id)
            if (!error) { settled.add(m.id); changed++; continue }
          }
          fresh.push(r)
        }
        await sameThread(db, a, fresh)
        if (fresh.length) {
          const at = new Date().toISOString()
          const { error } = await db.from('mail_messages').upsert(fresh.map((r) => ({ ...r, user_id: a.user_id, account_id: a.id, synced_at: at })), { onConflict: 'account_id,provider_id' })
          if (error) throw error
          if (isNew) changed += fresh.length; else added += fresh.length
        }
        left -= part.length; open -= part.length
      }
      const s = now.get(b.name); if (s) st.boxes[b.name] = { ...s, done: open <= 0, at: Date.now() }
    }
    // By place, not by row: a message Letter itself moved meanwhile already has a new place and stays.
    const drop = gone.filter((r) => !settled.has(r.id)).map((r) => r.provider_id)
    for (const part of I.chunk(drop, 60)) { const { count } = await db.from('mail_messages').delete({ count: 'exact' }).eq('account_id', a.id).in('provider_id', part); removed += count || 0 }
  }
  if (slow) st.slowAt = Date.now()
  // A mailbox where nothing happens is looked at less often by the timer: every 2 minutes, then 4, then 6 at most.
  // Opening Letter and "Sync now" never wait for this.
  st.quiet = added || changed || removed ? 0 : Math.min((st.quiet as number || 0) + 1, 20)
  st.nextAt = Date.now() + ((st.quiet as number) < 5 ? 0 : (st.quiet as number) < 10 ? 4 : 6) * 60_000 - 30_000
  return { st, added, changed, removed }
}
// Replies join the conversation of the message they answer, when Letter has it.
async function sameThread(db: SupabaseClient, a: Account, rows: any[]) {
  const want = new Set<string>(); for (const r of rows) for (const id of [r.in_reply_to, ...(r.refs || '').split(' ').slice(-6)]) if (id && id.length < 300) want.add(id)
  if (!want.size) return
  const key = new Map<string, string>()
  for (const part of I.chunk([...want], 30)) { const { data } = await db.from('mail_messages').select('internet_id,thread_key').eq('account_id', a.id).in('internet_id', part); for (const m of data || []) key.set(m.internet_id, m.thread_key) }
  for (const r of [...rows].sort((x, y) => x.received_at < y.received_at ? -1 : 1)) {
    const p = [r.in_reply_to, ...(r.refs || '').split(' ').reverse()].find((id) => id && key.has(id))
    if (p) r.thread_key = key.get(p)
    if (r.internet_id && !key.has(r.internet_id)) key.set(r.internet_id, r.thread_key)
  }
}

// ---------- Opening ----------
async function goTo(c: I.Imap, pid: string, write = false) {
  const p = placeOf(pid), s = await c.select(p.box, write)
  if (s.validity !== p.v) { throw new ProviderError(404, 'That message isn’t there any more') }
  return p.uid
}
const partText = (f: Record<string, I.Tok> | undefined, p: I.Part) => { const v = f?.[`BODY[${p.num}]`]; return v == null ? new Uint8Array() : I.fromTransfer(v instanceof Uint8Array ? v : I.unlatin(I.str(v)), p.enc) }
export function imapBody(a: Account, token: string, pid: string, pictures = 3 * 1024 * 1024) {
  return withImap(a, token, (c) => c.run(async () => {
    const uid = await goTo(c, pid), f = (await c.fetch([uid], '(UID BODYSTRUCTURE)')).get(uid)
    if (!f) throw new ProviderError(404, 'That message isn’t there any more')
    const ps = I.structure(f.BODYSTRUCTURE), read = ps.filter((p) => I.isBody(p) && p.size < 8_000_000)
    // A message with both wordings needs only the HTML one.
    const shown = read.some((p) => p.type === 'text/html') ? read.filter((p) => p.type === 'text/html') : read
    const got = shown.length ? (await c.fetch([uid], `(UID ${shown.map((p) => `BODY.PEEK[${p.num}]`).join(' ')})`)).get(uid) : undefined
    const say = (p: I.Part) => decodeBytes(partText(got, p), p.charset)
    let html = shown.filter((p) => p.type === 'text/html').map(say).join(''); const text = shown.filter((p) => p.type === 'text/plain').map(say).join('\n')
    let left = pictures
    const pics = ps.filter((p) => p.cid && p.type.startsWith('image/') && html.includes('cid:' + p.cid) && I.sizeOf(p) <= left && (left -= I.sizeOf(p), true))
    if (pics.length) { const g = (await c.fetch([uid], `(UID ${pics.map((p) => `BODY.PEEK[${p.num}]`).join(' ')})`)).get(uid); for (const p of pics) html = html.split('cid:' + p.cid).join(`data:${p.type};base64,${I.toB64(partText(g, p))}`) }
    const placed = new Set(pics.map((p) => p.num))
    const atts = I.attachments(ps).filter((x) => !placed.has(x.id)).map(({ cid: _c, inline: _i, ...x }) => x)
    return { html: html.replace(/\0/g, ''), text: text.replace(/\0/g, ''), atts, invite: ps.some(I.isInvite) }
  }))
}
export function imapAttachment(a: Account, token: string, pid: string, num: string): Promise<Uint8Array> {
  if (!/^\d+(\.\d+)*$/.test(num)) throw new HttpError(404, 'no_attachment', 'That attachment isn’t on this message')
  return withImap(a, token, (c) => c.run(async () => {
    const uid = await goTo(c, pid), f = (await c.fetch([uid], `(UID BODYSTRUCTURE BODY.PEEK[${num}])`)).get(uid)
    const p = I.structure(f?.BODYSTRUCTURE).find((x) => x.num === num)
    if (!f || !p) throw new ProviderError(404, 'That attachment isn’t there any more')
    return partText(f, p)
  }))
}
export function imapHeaders(a: Account, token: string, pid: string) {
  return withImap(a, token, (c) => c.run(async () => { const uid = await goTo(c, pid), f = (await c.fetch([uid], '(UID BODY.PEEK[HEADER])')).get(uid); if (!f) throw new ProviderError(404, 'gone'); return I.headers(f['BODY[HEADER]']) }))
}
export function imapRaw(a: Account, token: string, pid: string) {
  return withImap(a, token, (c) => c.run(async () => { const uid = await goTo(c, pid), v = (await c.fetch([uid], '(UID BODY.PEEK[])')).get(uid)?.['BODY[]']; if (v == null) throw new ProviderError(404, 'gone'); return I.toB64(v instanceof Uint8Array ? v : I.unlatin(I.str(v))) }))
}

// ---------- Read / star / move ----------
const DEFAULT_NAME: Record<string, string> = { archive: 'Archive', trash: 'Trash', spam: 'Junk', sent: 'Sent', drafts: 'Drafts' }
async function boxFor(c: I.Imap, st: State, role: Role): Promise<Box> {
  const b = st.list!.find((x) => x.role === role); if (b) return b
  const name = (st.prefix || '') + DEFAULT_NAME[role]
  try { await c.cmd(`CREATE ${I.box(name)}`) } catch (e) { if (!/exist/i.test((e as Error).message)) throw e }
  await c.many([`SUBSCRIBE ${I.box(name)}`])
  const n = { name, role, label: DEFAULT_NAME[role] }; st.list!.push(n); return n
}
// Moves messages of the open mailbox. Returns old uid -> new uid (missing when the server doesn't say).
async function moveUids(c: I.Imap, uids: number[], to: string) {
  const map = new Map<number, number>(); let v = 0
  const learn = (code: string) => { const m = code.match(/^COPYUID (\d+) (\S+) (\S+)/i); if (!m) return; v = Number(m[1]); const open = (s: string) => s.split(',').flatMap((r) => { const [x, y] = r.split(':').map(Number); return y ? Array.from({ length: Math.min(Math.abs(y - x) + 1, 5000) }, (_, i) => Math.min(x, y) + i) : [x] }); const f = open(m[2]), t = open(m[3]); f.forEach((u, i) => map.set(u, t[i])) }
  for (const k of I.chunk(uids, 200)) {
    const set = I.ranges(k)
    if (c.has('MOVE')) { learn((await c.cmd(`UID MOVE ${set} ${I.box(to)}`)).code); continue }
    learn((await c.cmd(`UID COPY ${set} ${I.box(to)}`)).code)
    await erase(c, k)
  }
  return { v, map }
}
async function erase(c: I.Imap, uids: number[]) {
  const set = I.ranges(uids)
  await c.cmd(`UID STORE ${set} +FLAGS.SILENT (\\Deleted)`)
  if (c.has('UIDPLUS')) { await c.cmd(`UID EXPUNGE ${set}`); return }
  // Without UIDPLUS an expunge takes everything marked deleted: only when that is exactly this mail.
  const marked = await c.search('DELETED'), mine = new Set(uids)
  if (marked.every((u) => mine.has(u))) await c.cmd('EXPUNGE')
}
type Msg = { id: string; provider_id: string; internet_id?: string | null; folder: string; labels: string[]; from_email?: string }
export async function imapModify(db: SupabaseClient, a: Account, token: string, list: Msg[], b: any, done: string[], failed: { id: string; error: string }[]) {
  await withImap(a, token, (c) => c.run(async () => {
    const st: State = { ...(a.sync_state || {}) }; if (!st.list?.length) Object.assign(st, await listBoxes(c))
    const add: string[] = (Array.isArray(b.add_labels) ? b.add_labels : []).map(String), rem: string[] = (Array.isArray(b.remove_labels) ? b.remove_labels : []).map(String)
    // Where one message should end up. A folder of yours wins over Archive: that is how mail is filed.
    const target = async (m: Msg): Promise<Box | null> => {
      const own = [...add].reverse().map((n) => st.list!.find((x) => x.role === 'user' && x.name === n)).find(Boolean)
      if (own && !['trash', 'spam', 'inbox'].includes(b.move)) return own
      if (b.move) return b.move === 'archive' && m.labels?.length && !m.labels.some((l) => rem.includes(l)) ? null : await boxFor(c, st, b.move)
      if (m.labels?.some((l) => rem.includes(l))) return await boxFor(c, st, String(m.from_email).toLowerCase() === a.email.toLowerCase() ? 'sent' : 'archive')
      return null
    }
    const by = new Map<string, Msg[]>(); for (const m of list) { const k = m.provider_id.slice(0, m.provider_id.lastIndexOf('.')); by.set(k, [...(by.get(k) || []), m]) }
    const patch: Record<string, unknown> = {}; if (typeof b.read === 'boolean') patch.is_read = b.read; if (typeof b.starred === 'boolean') patch.is_starred = b.starred
    if (['inbox', 'archive', 'trash'].includes(b.move)) patch.snoozed_until = null
    if (b.move === 'inbox') patch.older = false
    for (const msgs of by.values()) {
      const from = placeOf(msgs[0].provider_id).box
      try {
        await goTo(c, msgs[0].provider_id, true)
        const uid = new Map(msgs.map((m) => [placeOf(m.provider_id).uid, m]))
        const there = new Set(await c.search(`UID ${I.ranges([...uid.keys()])}`))
        for (const [u, m] of [...uid]) if (!there.has(u)) { uid.delete(u); await db.from('mail_messages').delete().eq('id', m.id).eq('provider_id', m.provider_id); failed.push({ id: m.id, error: 'gone' }) }
        if (!uid.size) continue
        const set = I.ranges([...uid.keys()])
        if (typeof b.read === 'boolean') await c.cmd(`UID STORE ${set} ${b.read ? '+' : '-'}FLAGS.SILENT (\\Seen)`)
        if (typeof b.starred === 'boolean') await c.cmd(`UID STORE ${set} ${b.starred ? '+' : '-'}FLAGS.SILENT (\\Flagged)`)
        const go = new Map<string, { t: Box; u: number[] }>(), stay: string[] = []
        for (const [u, m] of uid) { const t = await target(m); if (t && t.name !== from) { const g = go.get(t.name) || { t, u: [] }; g.u.push(u); go.set(t.name, g) } else stay.push(m.id) }
        if (stay.length) { if (Object.keys(patch).length) await db.from('mail_messages').update(patch).in('id', stay); done.push(...stay) }
        for (const { t, u } of go.values()) {
          await c.select(from, true)
          const r = await moveUids(c, u, t.name)
          if (r.map.size < u.length) {
            // The server didn't say where they landed: look for each by its Message-ID.
            r.v = (await c.select(t.name)).validity
            for (const x of u) { const mid = uid.get(x)!.internet_id; if (r.map.has(x) || !mid) continue; const f = await c.search(['HEADER Message-ID ', { lit: enc.encode(mid) }]).catch(() => []); if (f.length) r.map.set(x, Math.max(...f)) }
          }
          await Promise.all(u.map(async (x) => {
            const m = uid.get(x)!, n = r.map.get(x)
            // Not found in its new place yet: the next sync brings it in from there.
            if (!n) await db.from('mail_messages').delete().eq('id', m.id)
            else await db.from('mail_messages').update({ ...patch, ...place(t), provider_id: idFor(t.name, r.v, n) }).eq('id', m.id)
            done.push(m.id)
          }))
        }
      } catch (e) {
        if (c.dead) { for (const m of list) if (!done.includes(m.id) && !failed.some((f) => f.id === m.id)) failed.push({ id: m.id, error: clip((e as Error).message, 200) }); return }
        for (const m of msgs) if (!done.includes(m.id) && !failed.some((f) => f.id === m.id)) failed.push({ id: m.id, error: e instanceof ProviderError && e.status === 404 ? 'gone' : clip((e as Error).message, 200) })
      }
    }
  }))
}
// Deletes for good, only what the server itself still has in Trash or Junk. No list means all of Trash, a part at a time.
export function imapErase(a: Account, token: string, list?: Msg[]) {
  return withImap(a, token, (c) => c.run(async () => {
    const { list: boxes } = a.sync_state?.list?.length ? a.sync_state as { list: Box[] } : await listBoxes(c)
    const gone: string[] = []
    if (!list) {
      const t = boxes.find((b) => b.role === 'trash'); if (!t) return { gone, more: false, n: 0 }
      await c.select(t.name, true); const all = await c.search('ALL'), part = all.slice(0, 1000)
      if (part.length) await erase(c, part)
      return { gone, more: all.length > part.length, n: part.length }
    }
    const ok = new Set(boxes.filter((b) => b.role === 'trash' || b.role === 'spam').map((b) => b.name)), by = new Map<string, Msg[]>()
    for (const m of list) { const k = m.provider_id.slice(0, m.provider_id.lastIndexOf('.')); by.set(k, [...(by.get(k) || []), m]) }
    for (const ms of by.values()) {
      if (!ok.has(placeOf(ms[0].provider_id).box)) continue
      await goTo(c, ms[0].provider_id, true); await erase(c, ms.map((m) => placeOf(m.provider_id).uid)); gone.push(...ms.map((m) => m.id))
    }
    return { gone, more: false, n: gone.length }
  }))
}

// ---------- Folders of yours ----------
export function imapCreate(a: Account, token: string, name: string) {
  return withImap(a, token, (c) => c.run(async () => {
    const st = await listBoxes(c), have = st.list.find((b) => b.label.toLowerCase() === name.toLowerCase())
    if (have) { if (have.role !== 'user') throw new HttpError(409, 'reserved', `“${name}” is already used by this account for its own mail. Pick another name.`); return { box: have, st } }
    const raw = st.prefix + I.utf7(name.split('/').map((s) => s.trim()).filter(Boolean).join(st.sep))
    await c.cmd(`CREATE ${I.box(raw)}`); await c.many([`SUBSCRIBE ${I.box(raw)}`])
    const b: Box = { name: raw, role: 'user', label: name }; st.list.push(b)
    return { box: b, st }
  }))
}
// Renames a mailbox (null deletes it, after its mail went to Archive: a folder is deleted, never the mail in it).
export async function imapEditFolder(db: SupabaseClient, a: Account, token: string, raw: string, name: string | null) {
  const { data: rows } = await db.from('mail_messages').select('id,provider_id,internet_id,folder,labels').eq('account_id', a.id).contains('labels', [raw]).limit(5000)
  if (name === null) {
    const done: string[] = [], failed: { id: string; error: string }[] = []
    for (const part of I.chunk(rows || [], 500)) await imapModify(db, a, token, part as Msg[], { move: 'archive', remove_labels: [raw] }, done, failed)
    if (failed.some((f) => f.error !== 'gone')) throw new HttpError(502, 'not_moved', 'Some mail couldn’t be moved out of this folder, so it wasn’t deleted. Try again.')
    return withImap(a, token, (c) => c.run(async () => {
      const st: State = await listBoxes(c), b = st.list!.find((x) => x.name === raw); if (!b) return st
      if ((await c.select(raw, true)).exists) await moveUids(c, await c.search('ALL'), (await boxFor(c, st, 'archive')).name)
      if ((await c.search('ALL')).length) throw new HttpError(502, 'not_moved', 'Some mail couldn’t be moved out of this folder, so it wasn’t deleted. Try again.')
      await c.cmd('CLOSE').catch(() => null); c.forget()
      await c.many([`UNSUBSCRIBE ${I.box(raw)}`]); await c.cmd(`DELETE ${I.box(raw)}`)
      st.list = st.list!.filter((x) => x.name !== raw); return st
    }))
  }
  return withImap(a, token, (c) => c.run(async () => {
    const st: State = await listBoxes(c), to = st.prefix! + I.utf7(name.split('/').map((s) => s.trim()).filter(Boolean).join(st.sep!))
    if (to === raw) return st
    await c.cmd(`RENAME ${I.box(raw)} ${I.box(to)}`); await c.many([`UNSUBSCRIBE ${I.box(raw)}`, `SUBSCRIBE ${I.box(to)}`])
    // Same mail under a new address. Folders inside it moved along.
    const v = (await c.select(to)).validity
    for (const part of I.chunk(rows || [], 20)) await Promise.all(part.map((m) => { const p = placeOf(m.provider_id); return p.box === raw ? db.from('mail_messages').update({ provider_id: idFor(to, v, p.uid), labels: [to] }).eq('id', m.id) : null }))
    return await listBoxes(c) as State
  }))
}
export async function saveList(db: SupabaseClient, a: Account, st: State) {
  const state = { ...(a.sync_state || {}), list: st.list, sep: st.sep, prefix: st.prefix, listAt: Date.now() }
  await db.from('mail_accounts').update({ sync_state: state }).eq('id', a.id)
  await saveFolders(db, a, st.list || [])
}

// ---------- Search beyond the 60 days ----------
export function imapSearch(a: Account, token: string, q: string, before: Date) {
  return withImap(a, token, (c) => c.run(async () => {
    const boxes: Box[] = a.sync_state?.list?.length ? a.sync_state.list : (await listBoxes(c)).list
    const crit: (string | { lit: Uint8Array })[] = [], add = (k: string, v: string) => crit.push(` ${k} `, { lit: enc.encode(v) })
    const plain = q.replace(/\b(from|to|subject):("[^"]+"|\S+)/gi, (_m, k, v) => { add(k.toUpperCase(), v.replace(/"/g, '')); return ' ' }).replace(/\b(has|is|in|label|account|before|after|newer_than|older_than|category):\S+/gi, ' ')
    for (const m of plain.matchAll(/"([^"]+)"|(\S+)/g)) { if (crit.length > 16) break; add('TEXT', m[1] || m[2]) }
    if (!crit.length) return []
    const rows: any[] = []
    for (const b of boxes.filter((x) => x.role !== 'spam' && x.role !== 'trash' && x.role !== 'drafts').slice(0, 15)) {
      if (rows.length >= 50) break
      try {
        const s = await c.select(b.name); if (!s.exists) continue
        const uids = (await c.search([`CHARSET UTF-8 BEFORE ${I.imapDay(before)}`, ...crit])).sort((x, y) => y - x).slice(0, 50 - rows.length)
        if (uids.length) rows.push(...(await I.readRows(c, uids, (u) => idFor(b.name, s.validity, u))).map((r) => ({ ...r, ...place(b) })))
      } catch (e) { if (c.dead) throw e }
    }
    return rows
  }))
}

// ---------- The sent copy ----------
// Some services file it themselves. Letter looks first, so there is never a second one.
export function imapFileSent(a: Account, token: string, raw: Uint8Array, messageId: string) {
  return withImap(a, token, (c) => c.run(async () => {
    const st: State = a.sync_state?.list?.length ? { ...a.sync_state } : await listBoxes(c), b = await boxFor(c, st, 'sent')
    await c.select(b.name)
    if ((await c.search(['HEADER Message-ID ', { lit: enc.encode(messageId) }])).length) return
    await c.cmd([`APPEND ${I.box(b.name)} (\\Seen) `, { lit: raw }])
  }))
}
