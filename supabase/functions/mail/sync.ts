// Access tokens and sync. Polling is the guarantee: the scheduled job runs every 2 minutes, every run is logged in
// mail_sync_runs, and every account records when it last synced and the last error, so the app can always say
// how fresh the inbox is. Push (Gmail Pub/Sub, Graph subscriptions) can be added later on top of this.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { open, seal, ProviderError, clip } from './util.ts'
import * as P from './providers.ts'
import { scanOrders } from './order-sync.ts'
import { syncImap, withImap } from './imap-mail.ts'

export type Account = { id: string; user_id: string; provider: 'gmail' | 'outlook' | 'imap'; email: string; status: string; sync_state: any; scopes: string[]; created_at?: string; server?: any; token?: any }
const WINDOW_DAYS = 60          // the first sync brings in the last 60 days of every folder
const BACKFILL_PAGES = 3        // Gmail: 3 × 100 messages per run until the window is in
const OUTLOOK_PAGES = 4         // Outlook: 4 × 50 per folder per run

// ---------- Access tokens ----------
// Returns a valid access token, refreshing (and re-sealing a rotated refresh token) when needed. If the provider
// refuses the refresh token, the account is marked "reauth" with the reason, so it never fails silently.
export async function accessToken(db: SupabaseClient, acct: Account): Promise<string> {
  // A claimed account (mail_sync_claim) already carries its saved sign-in.
  let tok = acct.token
  if (tok === undefined) {
    const { data, error } = await db.from('mail_account_tokens').select('*').eq('account_id', acct.id).maybeSingle()
    if (error) throw error
    tok = data
  }
  if (!tok) { await markReauth(db, acct, 'No saved sign-in for this account. Connect it again.'); throw new ProviderError(401, 'no token', true) }
  // An account on its own mail server: the saved sign-in is used as it is, there is nothing to refresh.
  if (acct.provider === 'imap') return open(tok.refresh_enc)
  if (tok.access_enc && tok.access_expires_at && new Date(tok.access_expires_at).getTime() - Date.now() > 90_000) return open(tok.access_enc)
  const refresh = await open(tok.refresh_enc)
  let t: P.TokenSet
  try { t = acct.provider === 'gmail' ? await P.googleRefresh(refresh) : await P.msRefresh(refresh) }
  catch (e) {
    if (e instanceof ProviderError && e.auth) await markReauth(db, acct, acct.provider === 'gmail'
      ? 'Google stopped accepting Letter’s access to this account (it was revoked, expired or the password changed). Sign in again to resume.'
      : 'Microsoft stopped accepting Letter’s access to this account (it was revoked, expired, or your organization requires a new sign-in). Sign in again to resume.')
    throw e
  }
  const upd: Record<string, unknown> = { access_enc: await seal(t.access_token), access_expires_at: new Date(Date.now() + (t.expires_in || 3600) * 1000).toISOString(), updated_at: new Date().toISOString() }
  if (t.refresh_token) upd.refresh_enc = await seal(t.refresh_token)
  await db.from('mail_account_tokens').update(upd).eq('account_id', acct.id)
  return t.access_token
}
async function markReauth(db: SupabaseClient, acct: Account, why: string) {
  await db.from('mail_accounts').update({ status: 'reauth', status_detail: why, last_error: why, last_sync_at: new Date().toISOString() }).eq('id', acct.id)
}

// ---------- Writing rows ----------
async function upsertRows(db: SupabaseClient, acct: Account, rows: any[]) {
  if (!rows.length) return 0
  const now = new Date().toISOString()
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200).map(({ category: _hint, ...r }) => ({ ...r, user_id: acct.user_id, account_id: acct.id, synced_at: now }))
    const { error } = await db.from('mail_messages').upsert(chunk, { onConflict: 'account_id,provider_id' })
    if (error) throw error
  }
  return rows.length
}
async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length); let i = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]) } }))
  return out
}

// ---------- Gmail ----------
async function gmailFetchRows(token: string, ids: string[]) {
  const gone: string[] = []
  const rows = (await pool(ids, 8, async (id) => {
    try { return P.gmailRow(await P.gmailMeta(token, id)) }
    catch (e) { if (e instanceof ProviderError && e.status === 404) { gone.push(id); return null } throw e }
  })).filter(Boolean)
  return { rows, gone }
}
async function syncLabels(db: SupabaseClient, acct: Account, token: string) {
  const res = await P.gmailLabels(token)
  const rows = (res.labels || []).filter((l: any) => l.type === 'user').map((l: any) => ({ user_id: acct.user_id, account_id: acct.id, provider_id: l.id, name: clip(l.name, 200), color: l.color?.backgroundColor || null, kind: 'user' }))
  if (rows.length) await db.from('mail_labels').upsert(rows, { onConflict: 'account_id,provider_id' })
  const keep = rows.map((r: any) => r.provider_id)
  await db.from('mail_labels').delete().eq('account_id', acct.id).not('provider_id', 'in', `(${keep.map((k: string) => '"' + k + '"').join(',') || '""'})`)
}
async function syncGmail(db: SupabaseClient, acct: Account, token: string, deadline: number) {
  const st = { ...(acct.sync_state || {}) }
  let added = 0, changed = 0, removed = 0
  if (!st.historyId) {
    // First sync: remember where history starts, then bring in the window page by page.
    const prof = await P.gmailProfile(token)
    st.historyId = String(prof.historyId); st.backfill = { pageToken: null, done: false }
    await syncLabels(db, acct, token).catch(() => {})
  }
  if (st.backfill && !st.backfill.done) {
    for (let page = 0; page < BACKFILL_PAGES && Date.now() < deadline; page++) {
      const list = await P.gmailList(token, `newer_than:${WINDOW_DAYS}d -in:chats`, st.backfill.pageToken || undefined)
      const ids = (list.messages || []).map((m: any) => m.id)
      const { rows } = await gmailFetchRows(token, ids)
      added += await upsertRows(db, acct, rows)
      st.backfill.pageToken = list.nextPageToken || null
      if (!list.nextPageToken) st.backfill.done = true
      // Kept after every page, so a failure later in the run doesn't start the window over.
      await db.from('mail_accounts').update({ sync_state: st }).eq('id', acct.id)
      if (st.backfill.done) break
    }
  }
  // Changes since the last run.
  let pageToken: string | undefined, newest = st.historyId, reached = st.historyId
  const touched = new Set<string>(), deleted = new Set<string>()
  try {
    do {
      const h = await P.gmailHistory(token, st.historyId, pageToken)
      newest = h.historyId || newest
      if (h.history?.length) reached = h.history[h.history.length - 1].id
      for (const rec of h.history || []) {
        for (const a of rec.messagesAdded || []) touched.add(a.message.id)
        for (const a of rec.labelsAdded || []) touched.add(a.message.id)
        for (const a of rec.labelsRemoved || []) touched.add(a.message.id)
        for (const a of rec.messagesDeleted || []) deleted.add(a.message.id)
      }
      pageToken = h.nextPageToken
    } while (pageToken && Date.now() < deadline)
  } catch (e) {
    // History older than Gmail keeps (about a week): start over with a fresh window. Nothing is lost, rows are upserted.
    if (e instanceof ProviderError && e.status === 404) { acct.sync_state = {}; return syncGmail(db, acct, token, deadline) }
    throw e
  }
  for (const id of deleted) touched.delete(id)
  if (touched.size) {
    const { rows, gone } = await gmailFetchRows(token, [...touched])
    changed += await upsertRows(db, acct, rows)
    gone.forEach((g) => deleted.add(g))
  }
  if (deleted.size) {
    const { count } = await db.from('mail_messages').delete({ count: 'exact' }).eq('account_id', acct.id).in('provider_id', [...deleted])
    removed += count || 0
  }
  // Out of time part way through: carry on from the last change read, not from the start.
  st.historyId = String(pageToken ? reached : newest)
  // Labels change rarely; refresh them every ~30 minutes.
  if (!st.labelsAt || Date.now() - st.labelsAt > 30 * 60_000) { await syncLabels(db, acct, token).catch(() => {}); st.labelsAt = Date.now() }
  return { st, added, changed, removed }
}

// ---------- Outlook ----------
async function outlookWhole(token: string, id: string) {
  try { return await P.graphGet(token, `/me/messages/${id}?$select=${P.GSELECT}`) }
  catch (e) { if (e instanceof ProviderError && e.status === 404) return null; throw e }
}
async function syncOutlook(db: SupabaseClient, acct: Account, token: string, deadline: number) {
  const st = { ...(acct.sync_state || {}) }
  st.folders = st.folders || {}
  let added = 0, changed = 0, removed = 0
  const cats = new Set<string>()
  const since = new Date(Date.now() - WINDOW_DAYS * 864e5).toISOString().slice(0, 19) + 'Z'
  for (const [wk, folder] of P.OUTLOOK_FOLDERS) {
    if (Date.now() > deadline) break
    const f = st.folders[wk] || { link: P.graphDeltaStart(wk, since) }
    if (f.missing) continue
    let link: string | null = f.link
    for (let page = 0; page < OUTLOOK_PAGES && link && Date.now() < deadline; page++) {
      let res: any
      try { res = await P.graphGet(token, link) }
      catch (e) {
        if (e instanceof ProviderError && e.status === 404) { f.missing = true; link = null; break }  // e.g. no Archive folder
        if (e instanceof ProviderError && e.status === 410) { link = P.graphDeltaStart(wk, since); continue } // delta token expired: resync
        throw e
      }
      const items = res.value || []
      const gone = items.filter((m: any) => m['@removed']).map((m: any) => m.id)
      // An item about a small change (read, moved, flagged) can carry only what changed. Saved as it is, it would blank
      // the sender, subject and date, so the whole message is read instead.
      const live = (await pool(items.filter((m: any) => !m['@removed']), 6, async (m: any) => {
        if ('receivedDateTime' in m && 'subject' in m && ('from' in m || folder === 'drafts')) return m
        const x = await outlookWhole(token, m.id); if (!x) gone.push(m.id); return x
      })).filter(Boolean)
      const n = await upsertRows(db, acct, live.map((m: any) => P.graphRow(m, folder)))
      for (const m of live) for (const c of m.categories || []) cats.add(String(c).slice(0, 100))
      if (f.deltaDone) changed += n; else added += n
      // A message "removed" from this folder was deleted or moved. With immutable ids a moved message is upserted by
      // the other folder's delta, so only drop rows that still say they are in this folder.
      if (gone.length) { const { count } = await db.from('mail_messages').delete({ count: 'exact' }).eq('account_id', acct.id).eq('folder', folder).in('provider_id', gone); removed += count || 0 }
      if (res['@odata.nextLink']) link = res['@odata.nextLink']
      else if (res['@odata.deltaLink']) { link = res['@odata.deltaLink']; f.deltaDone = true; f.link = link; break }
      f.link = link
    }
    st.folders[wk] = f
  }
  // Outlook categories show up as Letter labels (a category is just a name on the message)
  if (cats.size) await db.from('mail_labels').upsert([...cats].map((c) => ({ user_id: acct.user_id, account_id: acct.id, provider_id: c, name: c, color: null, kind: 'user' })), { onConflict: 'account_id,provider_id', ignoreDuplicates: true })
  return { st, added, changed, removed }
}

// ---------- Does the Inbox match? ----------
// A missed change is never repeated, so every half hour (and until it matches) the provider's Inbox for the same 60
// days Letter keeps is listed and compared with ours. Older mail stays with the provider: it is never brought in.
const CHECK_EVERY = 30 * 60_000
const CHECK_BATCH = 150          // messages fetched per run, so a big Inbox arrives over a few runs
async function ourRows(db: SupabaseClient, acct: Account) {
  const out: { provider_id: string; folder: string; received_at: string; internet_id: string | null }[] = []
  for (let from = 0; from < 50_000; from += 1000) {
    const { data, error } = await db.from('mail_messages').select('provider_id,folder,received_at,internet_id').eq('account_id', acct.id).order('provider_id').range(from, from + 999)
    if (error) throw error
    out.push(...(data || []))
    if (!data || data.length < 1000) break
  }
  return out
}
async function checkInbox(db: SupabaseClient, acct: Account, token: string, st: any, deadline: number) {
  if (st.backfill && !st.backfill.done) return 0
  if (st.inboxCheck?.complete && Date.now() - st.inboxCheck.at < CHECK_EVERY) return 0
  const theirs = new Map<string, any>()       // provider id -> the message, when the listing already carries it
  let link: string | undefined, listed = false
  const since = new Date(Date.now() - WINDOW_DAYS * 864e5).toISOString().slice(0, 19) + 'Z'
  for (let page = 0; page < 100 && Date.now() < deadline; page++) {
    if (acct.provider === 'gmail') {
      const r = await P.gmailInboxIds(token, WINDOW_DAYS, link)
      for (const m of r.messages || []) theirs.set(m.id, null)
      link = r.nextPageToken
    } else {
      const r = await P.graphGet(token, link || `/me/mailFolders/inbox/messages?$select=${P.GSELECT}&$top=50&$filter=${encodeURIComponent('receivedDateTime ge ' + since)}`)
      for (const m of r.value || []) theirs.set(m.id, m)
      link = r['@odata.nextLink']
    }
    if (!link) { listed = true; break }
  }
  const ours = await ourRows(db, acct)
  const folderOf = new Map(ours.map((r) => [r.provider_id, r.folder]))
  const missing = [...theirs.keys()].filter((id) => folderOf.get(id) !== 'inbox')
  // Ours that the provider no longer has in its Inbox (only known once the whole Inbox was listed).
  const stale = listed ? ours.filter((r) => r.folder === 'inbox' && Date.parse(r.received_at) > Date.parse(since) + 864e5 && !theirs.has(r.provider_id)).map((r) => r.provider_id) : []
  let added = 0
  if (acct.provider === 'gmail') {
    const { rows, gone } = await gmailFetchRows(token, [...missing, ...stale].slice(0, CHECK_BATCH))
    added = await upsertRows(db, acct, rows)
    if (gone.length) await db.from('mail_messages').delete().eq('account_id', acct.id).in('provider_id', gone)
  } else {
    added = await upsertRows(db, acct, missing.map((id) => P.graphRow(theirs.get(id), 'inbox')))
    // Rows once saved from a partial change have no sender or subject: read again in full.
    for (const b of ours.filter((r) => !r.internet_id && r.folder !== 'drafts').slice(0, 10)) {
      const x = await outlookWhole(token, b.provider_id)
      if (x) { await upsertRows(db, acct, [P.graphRow(x, b.folder)]); await db.from('mail_messages').update({ auth: null, triaged: false, order_checked: false }).eq('account_id', acct.id).eq('provider_id', b.provider_id) }
    }
    if (stale.length) {
      const ids = await P.outlookFolderIds(token, st); st.folderIds = ids.map
      const nameOf = new Map(P.OUTLOOK_FOLDERS.map(([wk, f]) => [ids.map[wk], f]))
      for (const id of stale.slice(0, CHECK_BATCH)) {
        if (Date.now() > deadline) break
        try {
          const m = await P.graphGet(token, `/me/messages/${id}?$select=parentFolderId`)
          const folder = nameOf.get(m.parentFolderId) || 'archive'
          await db.from('mail_messages').update({ folder }).eq('account_id', acct.id).eq('provider_id', id)
        } catch (e) {
          if (!(e instanceof ProviderError && e.status === 404)) throw e
          await db.from('mail_messages').delete().eq('account_id', acct.id).eq('provider_id', id)
        }
      }
    }
  }
  const left = acct.provider === 'gmail' ? Math.max(0, missing.length + stale.length - CHECK_BATCH) : Math.max(0, stale.length - CHECK_BATCH)
  st.inboxCheck = { at: Date.now(), complete: listed && !left, theirs: theirs.size, missing: missing.length, stale: stale.length }
  return added
}

// ---------- Runs ----------
// A quiet run costs two database calls for all accounts together: one claims the accounts that are due (with their
// saved sign-ins), one saves how each went. `gapMs` above zero means "skip if a sync started that recently": the
// scheduled job and open tabs ask often, and two runs on one account at once would write over each other's position.
export type Result = { id: string; ok: boolean; added: number; changed: number; removed: number; error?: string; reauth?: boolean; skipped?: boolean }
export async function syncMany(db: SupabaseClient, o: { user?: string; account?: string; trigger: string; gapMs?: number; budgetMs?: number; limit?: number; sort?: (uid: string) => Promise<unknown> }): Promise<Result[]> {
  const { data, error } = await db.rpc('mail_sync_claim', { p_gap_ms: o.gapMs || 0, p_user: o.user || null, p_account: o.account || null, p_limit: o.limit || 50 })
  if (error) throw error
  const accts = (data || []) as Account[]
  if (!accts.length) return []
  const deadline = Date.now() + (o.budgetMs || 40_000)
  // New mail is sorted as soon as its account has it, one pass at a time, not after every account has finished.
  let chain: Promise<unknown> = Promise.resolve()
  const sort = o.sort && ((uid: string) => (chain = chain.then(() => o.sort!(uid)).catch((e) => console.error('sort', e))))
  const runs = await pool(accts, 6, (a) => runOne(db, a, o.trigger, deadline, sort))
  const { error: e2 } = await db.rpc('mail_sync_finish', { p_runs: runs })
  if (e2) throw e2
  return runs.map((r) => ({ id: r.account_id, ok: r.ok, added: r.added, changed: r.changed, removed: r.removed, error: r.error, reauth: r.reauth }))
}
export async function syncAccount(db: SupabaseClient, acct: Account, trigger: string, budgetMs = 45_000, gapMs = 0, sort?: (uid: string) => Promise<unknown>): Promise<Result> {
  const [r] = await syncMany(db, { account: acct.id, trigger, budgetMs, gapMs, limit: 1, sort })
  return r || { id: acct.id, ok: true, skipped: true, added: 0, changed: 0, removed: 0 }
}
async function runOne(db: SupabaseClient, acct: Account, trigger: string, deadline: number, sort?: (uid: string) => Promise<unknown>) {
  const base = { account_id: acct.id, trigger, started_at: new Date().toISOString() }
  try {
    const token = await accessToken(db, acct)
    // One connection for the whole run.
    if (acct.provider === 'imap') return await withImap(acct, token, async () => done(await syncImap(db, acct, token, deadline)))
    const r = acct.provider === 'gmail' ? await syncGmail(db, acct, token, deadline) : await syncOutlook(db, acct, token, deadline)
    // A problem here never fails the sync itself: it is tried again next time.
    try { r.added += await checkInbox(db, acct, token, r.st, deadline) } catch (e) { console.warn('inbox check', acct.id, (e as Error).message) }
    return await done(r)
    async function done(r: { st: any; added: number; changed: number; removed: number }) {
    // Sorting comes first: the app holds new mail back until it has a category.
    if (sort && (r.added > 0 || r.changed > 0)) await sort(acct.user_id)
    // Orders and parcels: read new order mail once. New mail after the first sync is counted as a change, so both
    // counts matter; a quiet run looks at nothing.
    if (r.added > 0 || r.changed > 0 || (r.st as any).orders !== 'done') {
      try { (r.st as any).orders = await scanOrders(db, acct, token, deadline) } catch (e) { console.warn('orders', acct.id, (e as Error).message) }
    }
    return { ...base, ok: true, added: r.added, changed: r.changed, removed: r.removed, state: r.st, error: undefined as string | undefined, reauth: undefined as boolean | undefined }
    }
  } catch (e) {
    if (acct.provider === 'imap' && e instanceof ProviderError && e.auth) await markReauth(db, acct, `${acct.server?.imap?.host || 'The mail server'} no longer accepts the saved password. Sign in again to resume.`)
    return { ...base, ok: false, error: clip(acct.provider === 'imap' && e instanceof ProviderError ? e.body : e instanceof Error ? e.message : String(e), 500), reauth: e instanceof ProviderError && e.auth, added: 0, changed: 0, removed: 0 }
  }
}

// Prune the run log (a week) and the list of deleted messages (30 days: a device away longer starts over).
export async function pruneRuns(db: SupabaseClient) {
  await db.from('mail_sync_runs').delete().lt('started_at', new Date(Date.now() - 7 * 864e5).toISOString())
  await db.from('mail_deleted').delete().lt('deleted_at', new Date(Date.now() - 30 * 864e5).toISOString())
  await db.from('mail_oauth_states').delete().lt('created_at', new Date(Date.now() - 3600_000).toISOString())
}
