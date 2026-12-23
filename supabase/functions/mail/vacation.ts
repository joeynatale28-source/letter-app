// The vacation reply. Off unless you turn it on in Settings. It answers a person once every four days at most, only mail
// that passed the sender check and was addressed to you directly: never lists, newsletters, no-reply addresses or spam.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { sendMail } from './send.ts'
import { clip } from './util.ts'

const AUTO = /^(no-?reply|do-?not-?reply|donotreply|notifications?|notify|alerts?|mailer(-daemon)?|postmaster|bounces?|auto[\w-]*|news(letter)?|info|support|billing|marketing|updates?)([+._-]|@)|no-?reply/i
const escHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as Record<string, string>)[c])

export function eligible(m: any, mine: string[], account: string) {
  const from = String(m.from_email || '').toLowerCase()
  if (!from || mine.includes(from) || AUTO.test(from)) return false
  if (m.folder !== 'inbox' || m.risk || m.list_unsub || m.older) return false
  if (m.category && m.category !== 'primary') return false
  if (!m.auth || m.auth.dmarc !== 'pass' || m.auth.bulk) return false
  if (/^(auto(matic)?[ -]?reply|out of office)/i.test(String(m.subject || ''))) return false
  return (m.to_addrs || []).some((t: any) => String(t.email || '').toLowerCase() === account)
}

export async function vacationReplies(db: SupabaseClient, deadline: number) {
  const { data: rows } = await db.from('mail_settings').select('user_id,prefs').eq('prefs->vacation->>on', 'true').limit(50)
  let sent = 0
  for (const row of rows || []) {
    const v = (row as any).prefs?.vacation
    if (!v?.on || !String(v.message || '').trim()) continue
    const today = new Date().toISOString().slice(0, 10)
    if ((v.from && today < v.from) || (v.until && today > v.until)) continue
    // Only mail that arrives after it was switched on.
    const floor = new Date(Math.max(Date.parse(v.since || '') || Date.now(), Date.now() - 864e5)).toISOString()
    const { data: accts } = await db.from('mail_accounts').select('id,email').eq('user_id', row.user_id).neq('status', 'reauth')
    const mine = (accts || []).map((a: any) => String(a.email).toLowerCase())
    for (const a of accts || []) {
      if (Array.isArray(v.accounts) && !v.accounts.includes(a.id)) continue
      const { data: msgs } = await db.from('mail_messages').select('id,folder,risk,list_unsub,older,category,auth,subject,from_name,from_email,to_addrs').eq('user_id', row.user_id).eq('account_id', a.id).eq('folder', 'inbox').gte('received_at', floor).order('received_at', { ascending: false }).limit(50)
      for (const m of msgs || []) {
        if (Date.now() > deadline || sent >= 20) return sent
        if (!eligible(m, mine, String(a.email).toLowerCase())) continue
        const sender = String(m.from_email).toLowerCase()
        // Claim the sender before sending, so two runs at once can't both answer.
        const { data: again } = await db.from('mail_vacation_log').update({ sent_at: new Date().toISOString() }).eq('user_id', row.user_id).eq('sender', sender).lt('sent_at', new Date(Date.now() - 4 * 864e5).toISOString()).select('sender')
        let claimed = !!again?.length
        if (!claimed) { const { error } = await db.from('mail_vacation_log').insert({ user_id: row.user_id, sender }); claimed = !error }
        if (!claimed) continue
        try {
          const subject = clip(v.subject || 'Out of office: ' + (m.subject || ''), 900)
          await sendMail(db, row.user_id, { account_id: a.id, mode: 'reply', ref_message_id: m.id, to: [{ name: m.from_name || '', email: sender }], subject, html: String(v.message).split(/\n{2,}/).map((p) => `<p>${escHtml(p).replace(/\n/g, '<br>')}</p>`).join(''), auto: true })
          sent++
        } catch (e) { console.error('vacation', (e as Error).message) }
      }
    }
  }
  return sent
}
