// Letter's connector for Proton Mail Bridge. Runs on the computer where Bridge runs (Deno, one command: see README.md).
// It reads the mailbox from Bridge on 127.0.0.1, hands Letter the changes, and does what Letter asks (read, move,
// send, open an attachment). The Bridge password stays in a file on this computer; it is never sent anywhere else.
// It reuses the same mail code as Letter's server, so messages look and behave like every other account.
import { syncImap, imapModify, imapBody, imapHeaders, imapAttachment, withImap } from '../supabase/functions/mail/imap-mail.ts'
import { Imap, toB64, type Host } from '../supabase/functions/mail/imap.ts'
import { smtpSend } from '../supabase/functions/mail/smtp.ts'
import { localDb } from './store.ts'

const SERVER = Deno.env.get('LETTER_BRIDGE_URL') || 'https://pqnhcxtbaadzchtfufit.supabase.co/functions/v1/mail/bridge'
const HOME = Deno.env.get('LETTER_BRIDGE_HOME') || Deno.env.get('HOME') || '.'
const CONFIG = `${HOME}/.letter-bridge.json`, STATE = `${HOME}/.letter-bridge-state.json`
const POLL = Number(Deno.env.get('LETTER_BRIDGE_POLL')) || 30_000, SYNC_EVERY = Number(Deno.env.get('LETTER_BRIDGE_SYNC')) || 60_000, MAX_WAIT = 5 * 60_000

type Config = { code: string; email: string; user: string; pass: string; imapPort: number; smtpPort: number; security: 'starttls' | 'ssl' }
type Sent = { pid: string; read: boolean; star: boolean; folder: string; labels: string }
type State = { code: string; rows: any[]; labels: any[]; sync: any; pushed: Record<string, Sent>; folders: string }

const read = async <T>(f: string): Promise<T | null> => { try { return JSON.parse(await Deno.readTextFile(f)) } catch { return null } }
const write = async (f: string, v: unknown) => { await Deno.writeTextFile(f + '.tmp', JSON.stringify(v), { mode: 0o600 }); await Deno.rename(f + '.tmp', f) }
const say = (s: string) => console.log(`${new Date().toLocaleTimeString()}  ${s}`)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ---------- First run ----------
function secret(q: string) {
  if (!Deno.stdin.isTerminal()) return prompt(q) || ''
  Deno.stdout.writeSync(new TextEncoder().encode(q + ' '))
  Deno.stdin.setRaw(true)
  let out = ''; const b = new Uint8Array(256)
  for (;;) { const n = Deno.stdin.readSync(b); if (n === null) break; const s = new TextDecoder().decode(b.subarray(0, n)); if (s.includes('\u0003')) { Deno.stdin.setRaw(false); Deno.exit(1) } const end = s.search(/[\r\n]/); if (end >= 0) { out += s.slice(0, end); break } out = s === '\u007f' ? out.slice(0, -1) : out + s }
  Deno.stdin.setRaw(false); console.log()
  return out.trim()
}
async function setup(): Promise<Config> {
  console.log('Letter connector for Proton Mail Bridge. Open Bridge and keep its "Mailbox details" in view.\n')
  const ask = (q: string, d = '') => (prompt(q + (d ? ` [${d}]` : '') + ':') || d).trim()
  const code = secret('Pairing code from Letter (Settings, Accounts, Proton):')
  const email = ask('Your Proton address').toLowerCase()
  const user = ask('Bridge username', email)
  const pass = secret('Bridge password (from Bridge, NOT your Proton password):')
  const imapPort = Number(ask('IMAP port', '1143')), smtpPort = Number(ask('SMTP port', '1025'))
  const security = ask('Connection security, STARTTLS or SSL', 'STARTTLS').toUpperCase() === 'SSL' ? 'ssl' : 'starttls'
  const cfg: Config = { code, email, user, pass, imapPort, smtpPort, security }
  await write(CONFIG, cfg)
  console.log(`\nSaved to ${CONFIG} (readable only by you). Run with --forget to remove it.\n`)
  return cfg
}

class Unpaired extends Error {}
async function letter(cfg: Config, body: unknown): Promise<any> {
  const r = await fetch(SERVER, { method: 'POST', headers: { 'content-type': 'application/json', 'x-letter-bridge': cfg.code }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) })
  const j = await r.json().catch(() => ({}))
  if (r.status === 401) throw new Unpaired(j.message || 'This pairing code is no longer valid.')
  if (!r.ok) throw new Error(`Letter: ${j.message || r.status}`)
  return j
}

export async function main() {
  if (Deno.args.includes('--forget')) { for (const f of [CONFIG, STATE]) await Deno.remove(f).catch(() => null); console.log('Removed the saved sign-in and copy from this computer.'); return }
  const cfg = (await read<Config>(CONFIG)) || (await setup())
  let st = await read<State>(STATE)
  if (!st || st.code !== cfg.code) st = { code: cfg.code, rows: [], labels: [], sync: {}, pushed: {}, folders: '' }

  const imap: Host = { host: '127.0.0.1', port: cfg.imapPort, security: cfg.security }, smtp: Host = { host: '127.0.0.1', port: cfg.smtpPort, security: cfg.security }
  const token = JSON.stringify({ user: cfg.user, pass: cfg.pass })
  const db = localDb(st) as any
  const account = () => ({ id: 'local', user_id: 'local', provider: 'imap' as const, email: cfg.email, status: 'active', scopes: [], server: { imap }, sync_state: st!.sync })

  async function bridgeUp() { const c = await Imap.connect(imap, 8000); try { await c.login(cfg.user, cfg.pass) } finally { c.close() } }

  // What Letter hasn't been told yet, worked out from what it has: a push that fails is simply tried again.
  async function push() {
    const now = new Map(st!.rows.map((r) => [r.id, r]))
    const move: any[] = [], update: any[] = [], remove: string[] = [], add: any[] = []
    for (const [id, was] of Object.entries(st!.pushed)) {
      const r = now.get(id)
      if (!r) { remove.push(was.pid); continue }
      const v = { folder: r.folder, labels: r.labels, is_read: r.is_read, is_starred: r.is_starred }
      if (r.provider_id !== was.pid) move.push({ from: was.pid, to: r.provider_id, ...v })
      else if (r.is_read !== was.read || r.is_starred !== was.star || r.folder !== was.folder || JSON.stringify(r.labels) !== was.labels) update.push({ provider_id: r.provider_id, ...v })
    }
    for (const r of st!.rows) if (!st!.pushed[r.id]) add.push(r)
    const folders = (st!.sync.list || []).filter((b: any) => b.role === 'user').map((b: any) => ({ provider_id: b.name, name: b.label }))
    const changedFolders = JSON.stringify(folders) !== st!.folders
    const mark = (r: any) => { st!.pushed[r.id] = { pid: r.provider_id, read: r.is_read, star: r.is_starred, folder: r.folder, labels: JSON.stringify(r.labels) } }
    if (move.length || update.length || remove.length || changedFolders) {
      await letter(cfg, { op: 'push', move: move.slice(0, 500), update: update.slice(0, 2000), remove, ...(changedFolders ? { folders } : {}) })
      for (const [id, was] of Object.entries(st!.pushed)) { const r = now.get(id); if (!r) delete st!.pushed[id]; else if (move.slice(0, 500).some((m) => m.from === was.pid) || update.slice(0, 2000).some((u) => u.provider_id === r.provider_id)) mark(r) }
      st!.folders = JSON.stringify(folders)
    }
    if (!add.length) return
    add.sort((a, b) => a.received_at < b.received_at ? 1 : -1)
    for (let i = 0; i < add.length;) {
      const rows: any[] = [], bodies: any[] = []
      let size = 0
      await withImap(account(), token, async () => {
        for (; i < add.length && rows.length < 20 && size < 3_000_000; i++) {
          const r = add[i]
          try {
            const a = account()
            const headers = await imapHeaders(a, token, r.provider_id)
            const b = await imapBody(a, token, r.provider_id, 1024 * 1024)
            rows.push({ ...r, headers, attachments: b.atts, has_attachments: b.atts.length > 0, is_invite: b.invite })
            bodies.push({ provider_id: r.provider_id, html: b.html, text: b.text }); size += b.html.length + b.text.length
          } catch (e) { if ((e as { status?: number }).status !== 404) throw e }
        }
      })
      if (rows.length) { await letter(cfg, { op: 'push', add: rows, bodies }); rows.forEach(mark); await write(STATE, st); say(`Sent ${rows.length} message(s) to Letter`) }
    }
  }

  async function sync() {
    const r = await syncImap(db, account(), token, Date.now() + 120_000)
    st!.sync = r.st
  }
  const current = (pid: string) => { const id = Object.keys(st!.pushed).find((k) => st!.pushed[k].pid === pid); return st!.rows.find((r) => r.id === id) || st!.rows.find((r) => r.provider_id === pid) }

  async function run(c: { id: string; kind: string; payload: any }) {
    const p = c.payload
    try {
      let result: unknown = {}
      if (c.kind === 'send') {
        await smtpSend(smtp, cfg.user, cfg.pass, p.from, p.to, Uint8Array.from(atob(p.raw), (x) => x.charCodeAt(0)))
        say('Sent a message through Bridge')
      } else if (c.kind === 'attachment') {
        const r = current(p.provider_id); if (!r) throw new Error('That message isn’t in Proton any more')
        result = { data: toB64(await imapAttachment(account(), token, r.provider_id, p.num)) }
      } else if (c.kind === 'modify') {
        const list = (p.ids as string[]).map(current).filter(Boolean)
        const failed: { id: string; error: string }[] = []
        if (list.length) await imapModify(db, account(), token, list, p, [], failed)
        const real = failed.filter((f) => f.error !== 'gone'); if (real.length) throw new Error(real[0].error)
      }
      await letter(cfg, { op: 'result', id: c.id, ok: true, result })
    } catch (e) {
      say(`Couldn’t ${c.kind}: ${(e as Error).message}`)
      await letter(cfg, { op: 'result', id: c.id, ok: false, error: (e as Error).message })
    }
  }

  let wait = POLL, synced = 0, was = ''
  const status = (s: string) => { if (s !== was) { say(s); was = s } }
  for (;;) {
    try {
      let why = ''
      try { if (Date.now() - synced >= SYNC_EVERY) await bridgeUp() } catch (e) {
        why = (e as { auth?: boolean }).auth ? 'Bridge didn’t accept the Bridge password. Run the connector with --forget and set it up again.' : 'Proton Mail Bridge isn’t answering on this Mac'
      }
      if (why) {
        status(`Bridge offline: ${why}. Trying again with longer waits.`)
        synced = 0
        await letter(cfg, { op: 'hello', state: 'offline', detail: why })
        wait = Math.min(wait * 2, MAX_WAIT)
      } else {
        const { commands } = await letter(cfg, { op: 'hello', state: 'ok' })
        status('Connected')
        for (const c of commands || []) await run(c)
        if (commands?.length || Date.now() - synced >= SYNC_EVERY) { await sync(); await push(); await write(STATE, st); synced = Date.now() }
        wait = POLL
      }
    } catch (e) {
      if (e instanceof Unpaired) { console.log(`\n${(e as Error).message}\nRun with --forget, then pair again from Letter's Settings.`); Deno.exit(1) }
      status(`Problem: ${(e as Error).message}. Trying again.`)
      synced = 0
      wait = Math.min(wait * 2, MAX_WAIT)
    }
    await sleep(wait)
  }
}
if (import.meta.main) await main()
