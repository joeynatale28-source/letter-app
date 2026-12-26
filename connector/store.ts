// A small stand-in for the database, holding the connector's copy of the mailbox in a local file, so that Letter's own
// mail code (supabase/functions/mail/imap-mail.ts) runs here unchanged. Only the calls that code makes.
export function localDb(st: { rows: any[]; labels: any[] }) {
  const table = (name: string) => (name === 'mail_labels' ? 'labels' : 'rows') as 'rows' | 'labels'
  return {
    from(name: string) {
      const key = table(name), tests: ((r: any) => boolean)[] = []
      let act: 'select' | 'update' | 'delete' | 'upsert' = 'select', arg: any, conflict: string[] = [], range: [number, number] | null = null, order = ''
      const run = () => {
        const hit = (r: any) => tests.every((t) => t(r))
        if (act === 'upsert') {
          for (const row of arg as any[]) {
            const old = st[key].find((r) => conflict.every((c) => r[c] === row[c]))
            if (old) Object.assign(old, row); else st[key].push({ id: crypto.randomUUID(), ...row })
          }
          return { data: null, error: null }
        }
        let found = st[key].filter(hit)
        if (act === 'update') { found.forEach((r) => Object.assign(r, arg)); return { data: null, error: null } }
        if (act === 'delete') { const gone = new Set(found); st[key] = st[key].filter((r) => !gone.has(r)); return { data: null, error: null, count: gone.size } }
        if (order) found = [...found].sort((a, b) => a[order] < b[order] ? -1 : 1)
        if (range) found = found.slice(range[0], range[1] + 1)
        return { data: found.map((r) => ({ ...r })), error: null }
      }
      const q: any = {
        select: () => q, update: (p: any) => { act = 'update'; arg = p; return q }, delete: () => { act = 'delete'; return q },
        upsert: (rows: any[], o: { onConflict: string }) => { act = 'upsert'; arg = rows; conflict = o.onConflict.split(','); return q },
        // account_id and user_id are the same for everything here.
        eq: (c: string, v: unknown) => { if (c !== 'account_id' && c !== 'user_id' && c !== 'kind') tests.push((r) => r[c] === v); return q },
        in: (c: string, v: unknown[]) => { const s = new Set(v); tests.push((r) => s.has(r[c])); return q },
        contains: (c: string, v: unknown[]) => { tests.push((r) => v.every((x) => (r[c] || []).includes(x))); return q },
        limit: () => q, order: (c: string) => { order = c; return q }, range: (a: number, b: number) => { range = [a, b]; return q },
        then: (ok: any, no: any) => Promise.resolve().then(run).then(ok, no),
      }
      return q
    },
  }
}
