// Connecting a Gmail or Outlook account: start (from the signed-in app) and callback (from Google or Microsoft).
// Nothing is saved unless the account is fully usable: all scopes granted, a refresh token issued, and that refresh
// token not time-limited (Google "Testing" apps get 7-day tokens; Letter refuses those instead of shipping an inbox
// that disconnects every week).
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { need, seal, randomToken, pkceChallenge, allowedReturn, HttpError, clip, ProviderError } from './util.ts'
import * as P from './providers.ts'
import { syncAccount, type Account } from './sync.ts'

export const PALETTE = ['#4C8DFF', '#E5534B', '#4DBDB3', '#E0AE57', '#A58BEF', '#E57FA6', '#7CB86A', '#5FB7E5']
const MSA_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad'
const claims = (jwt?: string) => P.decodeIdToken(jwt)

export async function start(db: SupabaseClient, userId: string, body: any) {
  const provider = body.provider === 'outlook' ? 'outlook' : body.provider === 'gmail' ? 'gmail' : null
  if (!provider) throw new HttpError(400, 'bad_provider', 'provider must be gmail or outlook')
  need('core', provider)
  const returnTo = String(body.return_to || '')
  if (!allowedReturn(returnTo)) throw new HttpError(400, 'bad_return', 'That return address is not one of Letter’s addresses')
  let loginHint: string | undefined, accountId: string | null = null
  if (body.account_id) {
    const { data: a } = await db.from('mail_accounts').select('id,email,provider').eq('id', body.account_id).eq('user_id', userId).maybeSingle()
    if (!a || a.provider !== provider) throw new HttpError(404, 'no_account', 'No such account')
    accountId = a.id; loginHint = a.email
  }
  const state = randomToken(32), verifier = randomToken(48)
  const { error } = await db.from('mail_oauth_states').insert({ state, user_id: userId, provider, verifier, return_to: returnTo, account_id: accountId, login_hint: loginHint || null })
  if (error) throw error
  const challenge = await pkceChallenge(verifier)
  return { url: provider === 'gmail' ? P.googleAuthUrl(state, challenge, loginHint, body.full_delete === true) : P.msAuthUrl(state, challenge, loginHint) }
}

class ConnectError extends Error { code: string; constructor(code: string, message: string) { super(message); this.code = code } }
const back = (returnTo: string, params: Record<string, string>) => {
  const u = new URL(returnTo); for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v)
  return new Response(null, { status: 302, headers: { location: u.toString(), 'cache-control': 'no-store' } })
}
const page = (title: string, text: string) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font:15px/1.5 Inter,system-ui,sans-serif;background:#121212;color:#EDEDED;display:grid;place-items:center;min-height:100vh;margin:0"><div style="max-width:440px;padding:24px"><h1 style="font-size:22px;margin:0 0 8px">${title}</h1><p style="color:#ABABAB">${text}</p><p><a style="color:#8FB6FF" href="https://mail.joeynatale.com/">Back to Letter</a></p></div>`, { status: 400, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })

export async function callback(db: SupabaseClient, url: URL, waitUntil: (p: Promise<unknown>) => void) {
  const state = url.searchParams.get('state') || ''
  const { data: st } = state ? await db.from('mail_oauth_states').delete().eq('state', state).select('*').maybeSingle() : { data: null }
  if (!st) return page('This sign-in link has expired', 'Start connecting the account again from Letter → Settings → Accounts.')
  if (Date.now() - new Date(st.created_at).getTime() > 20 * 60_000) return back(st.return_to, { mail_error: 'expired', mail_msg: 'The sign-in took too long. Start again.' })
  try {
    const err = url.searchParams.get('error')
    if (err) {
      const desc = url.searchParams.get('error_description') || ''
      if (st.provider === 'outlook') { const m = P.msErrorText(err, desc); throw new ConnectError(m.code, m.message) }
      throw new ConnectError(err === 'access_denied' ? 'denied' : err, err === 'access_denied' ? 'Google sign-in was cancelled, so nothing was connected.' : 'Google didn’t finish the sign-in: ' + clip(desc || err, 300))
    }
    const code = url.searchParams.get('code'); if (!code) throw new ConnectError('no_code', 'The sign-in didn’t return an authorization code.')
    const id = st.provider === 'gmail' ? await connectGoogle(db, st, code) : await connectMicrosoft(db, st, code)
    // First sync starts right away in the background; the app shows it filling in live.
    const { data: acct } = await db.from('mail_accounts').select('id,user_id,provider,email,status,sync_state,scopes').eq('id', id).single()
    if (acct) waitUntil(syncAccount(db, acct as Account, 'connect', 100_000))
    return back(st.return_to, { mail_connected: id })
  } catch (e) {
    const ce = e instanceof ConnectError ? e : e instanceof ProviderError
      ? new ConnectError('provider', (st.provider === 'gmail' ? 'Google' : 'Microsoft') + ' refused the sign-in: ' + clip(e.body, 240))
      : new ConnectError('server', 'Letter couldn’t finish connecting: ' + clip(e instanceof Error ? e.message : String(e), 240))
    if (st.provider === 'outlook' && e instanceof ProviderError) { const m = P.msErrorText('', e.body); ce.code = m.code; ce.message = m.message }
    return back(st.return_to, { mail_error: ce.code, mail_msg: ce.message })
  }
}

async function saveAccount(db: SupabaseClient, st: any, info: { provider: string; email: string; name: string; kind: string; puid: string; scopes: string[] }, tokens: P.TokenSet) {
  const email = info.email.toLowerCase()
  if (st.account_id) {
    const { data: a } = await db.from('mail_accounts').select('email').eq('id', st.account_id).maybeSingle()
    if (a && a.email.toLowerCase() !== email) throw new ConnectError('wrong_account', `You signed in as ${email}, but this account is ${a.email}. Sign in with ${a.email} to reconnect it.`)
  }
  const { data: existing } = await db.from('mail_accounts').select('id').eq('user_id', st.user_id).eq('provider', info.provider).eq('email', email).maybeSingle()
  let id = existing?.id as string | undefined
  const base = { display_name: clip(info.name, 200) || null, account_kind: info.kind, provider_user_id: info.puid, scopes: info.scopes, status: 'active', status_detail: null, last_error: null }
  if (id) {
    const { error } = await db.from('mail_accounts').update(base).eq('id', id); if (error) throw error
  } else {
    const { count } = await db.from('mail_accounts').select('id', { count: 'exact', head: true }).eq('user_id', st.user_id)
    const n = count || 0
    const { data, error } = await db.from('mail_accounts').insert({ ...base, user_id: st.user_id, provider: info.provider, email, color: PALETTE[n % PALETTE.length], position: n }).select('id').single()
    if (error) throw error; id = data.id
  }
  const { error } = await db.from('mail_account_tokens').upsert({
    account_id: id, user_id: st.user_id, refresh_enc: await seal(tokens.refresh_token!), access_enc: await seal(tokens.access_token),
    access_expires_at: new Date(Date.now() + (tokens.expires_in || 3600) * 1000).toISOString(),
    refresh_expires_at: tokens.refresh_token_expires_in ? new Date(Date.now() + tokens.refresh_token_expires_in * 1000).toISOString() : null,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'account_id' })
  if (error) throw error
  return id!
}

async function connectGoogle(db: SupabaseClient, st: any, code: string) {
  const t = await P.googleExchange(code, st.verifier)
  const granted = String(t.scope || '').split(/\s+/)
  const lacking = P.GOOGLE_NEEDED.filter((s) => !granted.includes(s))
  if (lacking.length) {
    await P.googleRevoke(t.refresh_token || t.access_token)
    throw new ConnectError('scopes', 'Google didn’t give Letter all the access it needs, so nothing was saved. Connect again and, on Google’s screen, tick both Gmail boxes: “View and modify but not delete your email” and “Send email on your behalf”.')
  }
  if (!t.refresh_token) throw new ConnectError('no_refresh', 'Google didn’t issue a lasting sign-in (no refresh token), so nothing was saved. Remove Letter at myaccount.google.com → Security → Third-party connections, then connect again.')
  // Google returns refresh_token_expires_in only for time-limited tokens: an OAuth app still in "Testing" (7 days).
  if (t.refresh_token_expires_in && t.refresh_token_expires_in < 30 * 86400) {
    await P.googleRevoke(t.refresh_token)
    const days = Math.round(t.refresh_token_expires_in / 86400)
    throw new ConnectError('testing_mode', `Google issued a sign-in that expires in ${days} day${days === 1 ? '' : 's'}. That means Letter’s Google OAuth app is still in “Testing”, and the inbox would disconnect every week, so nothing was saved. In Google Cloud Console → Google Auth Platform → Audience, click “Publish app” so the status is “In production”, then connect again.`)
  }
  const id = P.decodeIdToken(t.id_token)
  const prof = await P.gmailProfile(t.access_token)
  return saveAccount(db, st, { provider: 'gmail', email: prof.emailAddress || id.email, name: id.name || '', kind: id.hd ? 'workspace' : 'consumer', puid: id.sub || '', scopes: granted }, t)
}

async function connectMicrosoft(db: SupabaseClient, st: any, code: string) {
  const t = await P.msExchange(code, st.verifier)
  if (!t.refresh_token) throw new ConnectError('no_refresh', 'Microsoft didn’t issue a lasting sign-in (offline access was not granted), so nothing was saved.')
  const granted = String(t.scope || '').split(/\s+/).map((s) => s.toLowerCase())
  const lacking = ['mail.readwrite', 'mail.send'].filter((s) => !granted.some((g) => g.endsWith(s)))
  if (lacking.length) throw new ConnectError('scopes', 'Microsoft didn’t grant Letter mail access (' + lacking.join(', ') + '). If this is a school or work account, your organization may block it. Nothing was saved.')
  const c = claims(t.id_token)
  const me = await P.graphMe(t.access_token)
  const email = String(me.mail || me.userPrincipalName || c.preferred_username || c.email || '')
  if (!email.includes('@')) throw new ConnectError('no_mailbox', 'This Microsoft account doesn’t have an Outlook mailbox Letter can open.')
  // A mailbox check: work/school accounts without an Exchange Online license fail here instead of later.
  try { await P.graphGet(t.access_token, '/me/mailFolders/inbox?$select=id') }
  catch (e) { throw new ConnectError('no_mailbox', 'Signed in, but Microsoft won’t open this account’s mailbox' + (e instanceof ProviderError ? ` (${e.status})` : '') + '. School and work accounts need an Exchange Online mailbox, and your organization must allow Letter. Nothing was saved.') }
  return saveAccount(db, st, { provider: 'outlook', email, name: me.displayName || c.name || '', kind: c.tid === MSA_TENANT ? 'personal' : 'work', puid: me.id || c.oid || '', scopes: granted }, t)
}
