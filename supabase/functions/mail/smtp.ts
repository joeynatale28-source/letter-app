// Sends one message through an account's own SMTP server. Always encrypted: TLS from the start (465) or STARTTLS.
import { ProviderError, clip } from './util.ts'
import { Wire, dial, timed, toB64, type Host } from './imap.ts'

const enc = new TextEncoder()
async function answer(w: Wire, ok: number[], ms = 25_000) {
  const lines: string[] = []
  for (;;) {
    const l = await timed(w.line(), ms, () => w.close()); lines.push(l.slice(4))
    if (l[3] !== '-') { const code = Number(l.slice(0, 3)); if (ok.includes(code)) return { code, lines }; throw new ProviderError(code, clip(lines.join(' '), 300), code === 535 || code === 534) }
  }
}
async function hello(h: Host, ms: number) {
  const name = 'letter.local'
  let conn: Deno.Conn = h.security === 'ssl' ? await dial(() => Deno.connectTls({ hostname: h.host, port: h.port }), ms) : await dial(() => Deno.connect({ hostname: h.host, port: h.port }), ms)
  let w = new Wire(conn)
  try {
    await answer(w, [220], ms)
    await w.write(`EHLO ${name}\r\n`); let caps = (await answer(w, [250], ms)).lines.map((x) => x.toUpperCase())
    if (h.security === 'starttls') {
      if (!caps.some((c) => c.startsWith('STARTTLS'))) throw new ProviderError(503, 'The server doesn’t offer an encrypted connection here')
      await w.write('STARTTLS\r\n'); await answer(w, [220], ms)
      conn = await dial(() => Deno.startTls(conn as Deno.TcpConn, { hostname: h.host }), ms); w = new Wire(conn)
      await w.write(`EHLO ${name}\r\n`); caps = (await answer(w, [250], ms)).lines.map((x) => x.toUpperCase())
    }
    return { w, caps }
  } catch (e) { w.close(); throw e }
}
async function auth(w: Wire, caps: string[], user: string, pass: string) {
  const how = caps.find((c) => /^AUTH[ =]/.test(c)) || ''
  try {
    if (/\bPLAIN\b/.test(how) || !/\bLOGIN\b/.test(how)) { await w.write(`AUTH PLAIN ${toB64(enc.encode(`\0${user}\0${pass}`))}\r\n`); await answer(w, [235]) }
    else { await w.write('AUTH LOGIN\r\n'); await answer(w, [334]); await w.write(toB64(enc.encode(user)) + '\r\n'); await answer(w, [334]); await w.write(toB64(enc.encode(pass)) + '\r\n'); await answer(w, [235]) }
  } catch (e) { if (e instanceof ProviderError && e.status >= 530 && e.status < 540) throw new ProviderError(401, e.body, true); throw e }
}
export async function smtpReach(h: Host, ms: number) { const { w } = await hello(h, ms); await w.write('QUIT\r\n').catch(() => null); w.close() }
// Signs in and leaves: is this server usable from here, with this password?
export async function smtpCheck(h: Host, user: string, pass: string, ms = 8000) {
  const { w, caps } = await hello(h, ms)
  try { await auth(w, caps, user, pass); await w.write('QUIT\r\n').catch(() => null) } finally { w.close() }
}
export async function smtpSend(h: Host, user: string, pass: string, from: string, to: string[], raw: Uint8Array) {
  const { w, caps } = await hello(h, 12_000)
  try {
    const max = Number((caps.find((c) => c.startsWith('SIZE')) || '').split(' ')[1]) || 0
    if (max && raw.length > max) throw new ProviderError(552, `This message is larger than ${h.host} accepts (${Math.floor(max / 1048576)} MB).`)
    await auth(w, caps, user, pass)
    await w.write(`MAIL FROM:<${from}>\r\n`); await answer(w, [250])
    for (const t of to) { await w.write(`RCPT TO:<${t}>\r\n`); await answer(w, [250, 251]) }
    await w.write('DATA\r\n'); await answer(w, [354])
    // A line that starts with a dot gets a second one, so it isn't read as the end.
    let from0 = 0
    for (let i = 0; i < raw.length; i++) if (raw[i] === 46 && (i === 0 || raw[i - 1] === 10)) { await w.write(raw.subarray(from0, i)); await w.write('.'); from0 = i }
    await w.write(raw.subarray(from0))
    await w.write(raw[raw.length - 1] === 10 ? '.\r\n' : '\r\n.\r\n')
    await answer(w, [250], 60_000)
    await w.write('QUIT\r\n').catch(() => null)
  } finally { w.close() }
}
