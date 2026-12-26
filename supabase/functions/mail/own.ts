// Every address that is this account: its own, the aliases saved on it, and for iCloud the same name at
// icloud.com, me.com and mac.com. js/compose.js (R.ownAddresses) follows the same rule.
const APPLE = ['icloud.com', 'me.com', 'mac.com']
export function ownAddresses(a: { email: string; server?: any }): string[] {
  const email = a.email.toLowerCase(), [name, dom] = email.split('@')
  return [...new Set([email, ...((a.server?.aliases || []) as string[]), ...(APPLE.includes(dom) ? APPLE.map((d) => `${name}@${d}`) : [])])]
}
// The address a reply leaves from: the account's own if it was written to, else the alias that was.
export function replyFrom(a: { email: string; server?: any }, ref: { to_addrs?: any[] | null; cc_addrs?: any[] | null } | null): string {
  if (!ref) return a.email
  const to = [...(ref.to_addrs || []), ...(ref.cc_addrs || [])].map((x) => String(x?.email || '').toLowerCase()), own = ownAddresses(a)
  return to.includes(a.email.toLowerCase()) ? a.email : to.find((x) => own.includes(x)) || a.email
}
