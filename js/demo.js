/* Letter — local preview with sample data. Loaded only on localhost with ?demo=1 (see index.html), never on the live
   site. Every person, address and message below is made up (.example domains). Used for screenshots and UI checks
   before any real account is connected. */
(() => {
'use strict';
const R = window.R;
R.demo = true;
R.demoSignedOut = new URLSearchParams(location.search).get('demo') === 'signin';
R.demoUser = { id: '00000000-0000-4000-8000-000000000001', email: 'joey@letter.example', user_metadata: { full_name: 'Joey Natale' } };
const H = 3600e3, D = 864e5, now = Date.now();
const ago = (ms) => new Date(now - ms).toISOString();
const okSync = ago(40e3);
const accounts = [
  { id: 'a1', provider: 'gmail', email: 'joey.personal@gmail.example', label: 'Personal', color: '#4C8DFF', position: 0, status: 'active', account_kind: 'consumer', last_sync_at: okSync, last_sync_ok_at: okSync, created_at: ago(9 * D), signature_html: '' },
  { id: 'a2', provider: 'gmail', email: 'joey@studio.example', label: 'Studio', color: '#E0AE57', position: 1, status: 'active', account_kind: 'workspace', last_sync_at: okSync, last_sync_ok_at: okSync, created_at: ago(8 * D), signature_html: '' },
  { id: 'a3', provider: 'outlook', email: 'joey.natale@outlook.example', label: 'Outlook', color: '#4DBDB3', position: 2, status: 'active', account_kind: 'personal', last_sync_at: okSync, last_sync_ok_at: okSync, created_at: ago(7 * D), signature_html: '' },
];
const EMPTY_STATE = new URLSearchParams(location.search).get('state') === 'empty';
if (new URLSearchParams(location.search).get('state') === 'reauth') { accounts[2].status = 'reauth'; accounts[2].status_detail = 'Microsoft stopped accepting Letter’s access.'; }
const labels = [
  { id: 'l1', account_id: 'a1', provider_id: 'Label_1', name: 'Receipts', kind: 'user' },
  { id: 'l2', account_id: 'a2', provider_id: 'Label_2', name: 'Clients', kind: 'user' },
  { id: 'l3', account_id: 'a1', provider_id: 'Label_3', name: 'Travel', kind: 'user' },
];
let n = 0;
const me = (a) => ({ name: 'Joey Natale', email: accounts.find((x) => x.id === a).email });
function msg(a, thread, t, from, subject, snippet, o = {}) {
  n++; return { id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, account_id: a, thread_key: thread, folder: o.folder || 'inbox', labels: o.labels || [], subject, from_name: from[0], from_email: from[1],
    to_addrs: o.to || [me(a)], cc_addrs: o.cc || [], reply_to: [], snippet, received_at: ago(t), is_read: !!o.read, is_starred: !!o.star, has_attachments: !!o.att, is_invite: !!o.invite, snoozed_until: o.snz || null,
    attachments: o.atts || [], body: o.body };
}
const P = (...xs) => xs.map((x) => `<p>${x}</p>`).join('');
const rows = [
  msg('a2', 't1', 0.3 * H, ['Maya Chen', 'maya@northstudio.example'], 'Homepage review, final round', 'Round four is up. We tightened the hero, swapped the photo and fixed the footer spacing you flagged.', { att: true, atts: [{ id: 'x1', name: 'homepage-v4.pdf', mime: 'application/pdf', size: 2.4e6 }, { id: 'x2', name: 'hero-photo.jpg', mime: 'image/jpeg', size: 860e3 }],
    body: P('Hi Joey,', 'Round four is up. We tightened the hero, swapped the photo and fixed the footer spacing you flagged on Tuesday.', 'Two things for you: is the new headline too long on mobile, and do you want the testimonials above or below the pricing table?', 'The PDF has every page side by side with the last round.', 'Thanks,<br>Maya') }),
  msg('a1', 't2', 1.2 * H, ['Northwind Air', 'trips@northwind.example'], 'Your trip to Lisbon is confirmed', 'Confirmation NW4H2K · Fri, Jan 9 · Newark (EWR) to Lisbon (LIS) · Seat 14C', { labels: ['Label_3'], star: true, body: P('<b>You’re all set.</b>', 'Confirmation <b>NW4H2K</b>', 'Fri, Jan 9 · Newark (EWR) 6:40 PM → Lisbon (LIS) 6:55 AM +1', 'Seat 14C · 1 checked bag') }),
  msg('a3', 't3', 2.5 * H, ['Sam Ortiz', 'sam.ortiz@mail.example'], 'Notes from Thursday', 'Here are the notes. The big one: we push the launch to the 14th and keep the beta list small.', { read: true, body: P('Hey,', 'Here are the notes from Thursday. The big one: we push the launch to the 14th and keep the beta list small (40 people max).', 'I put the open questions at the bottom.', 'Sam') }),
  msg('a3', 't3', 1.9 * H, ['Joey Natale', 'joey.natale@outlook.example'], 'Re: Notes from Thursday', 'Works for me. Can you send the beta list when it’s ready?', { read: true, folder: 'sent', to: [{ name: 'Sam Ortiz', email: 'sam.ortiz@mail.example' }] }),
  msg('a3', 't3', 1.6 * H, ['Sam Ortiz', 'sam.ortiz@mail.example'], 'Re: Notes from Thursday', 'Attached. 38 names, sorted by sign-up date.', { att: true, atts: [{ id: 'x3', name: 'beta-list.csv', mime: 'text/csv', size: 4200 }], body: P('Attached. 38 names, sorted by sign-up date.', '— Sam') }),
  msg('a2', 't4', 5 * H, ['Studio North Billing', 'billing@northstudio.example'], 'Invoice 0412 for December', 'Your invoice for December is ready. Amount due $2,400.00, due January 15.', { read: true, att: true, labels: ['Label_2'], atts: [{ id: 'x4', name: 'invoice-0412.pdf', mime: 'application/pdf', size: 182e3 }] }),
  msg('a1', 't5', 9 * H, ['Priya Raman', 'priya@family.example'], 'Dinner on Sunday?', 'Mom wants to do dinner at 6. Can you bring the dessert this time?', { body: P('Mom wants to do dinner at 6 on Sunday. Can you bring dessert this time?', 'Love, P') }),
  msg('a3', 't6', 22 * H, ['Calendar', 'calendar@mail.example'], 'Invitation: Design sync @ Tue Dec 23, 10am', 'Sam Ortiz has invited you to Design sync. Tuesday, December 23 · 10:00 – 10:30am', { invite: true, read: true, atts: [{ id: 'x5', name: 'invite.ics', mime: 'text/calendar', size: 2100, calendar: true }] }),
  msg('a1', 't7', 1.3 * D, ['Bank of the Coast', 'alerts@coastbank.example'], 'Your statement is ready', 'Your December statement for checking ending 4410 is ready to view.', { read: true, labels: ['Label_1'] }),
  msg('a2', 't8', 1.6 * D, ['Leo Park', 'leo@clientco.example'], 'Contract signed', 'Signed and sent back. Looking forward to kicking off in January.', { read: true, star: true, labels: ['Label_2'] }),
  msg('a1', 't9', 2.2 * D, ['Readwise', 'hello@readwise.example'], 'Your weekly highlights', 'Your weekly highlights: 5 highlights from the books you’re reading this week.', { read: true, body: '<table width="100%" bgcolor="#F2F2F2" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 0"><table width="560" bgcolor="#FFFFFF" cellpadding="0" cellspacing="0" style="border-radius:8px"><tr><td style="padding:28px 32px;font-family:Georgia,serif;color:#222"><h2 style="margin:0 0 12px;font-size:22px">This week in your books</h2><p style="font-size:15px;line-height:1.6">“The impediment to action advances action. What stands in the way becomes the way.”</p><p style="color:#888;font-size:13px">Meditations · Marcus Aurelius</p><p><a href="https://readwise.example" style="display:inline-block;background:#3B5BDB;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">Review all 5</a></p></td></tr></table></td></tr></table>' }),
  msg('a3', 't10', 3.1 * D, ['GitHub', 'noreply@github.example'], '[letter] New sign-in to your account', 'A new device signed in to your account from Newark, NJ.', { read: true }),
  msg('a1', 't11', 4 * D, ['Alex Rivera', 'alex@friends.example'], 'Photos from the lake', 'Finally went through them. A few really good ones of you and the dog.', { read: true, att: true, atts: [{ id: 'x6', name: 'lake-1.jpg', mime: 'image/jpeg', size: 1.2e6 }, { id: 'x7', name: 'lake-2.jpg', mime: 'image/jpeg', size: 1.4e6 }] }),
  msg('a2', 't12', 5 * D, ['Figma', 'no-reply@figma.example'], 'Maya Chen commented on Homepage v4', '“Can we try the headline one size smaller?”', { read: true }),
  msg('a1', 't13', 6 * D, ['Coastline Gym', 'hello@coastline.example'], 'Holiday hours', 'We’re open 6am to 2pm on Dec 24 and closed Dec 25.', { read: true, folder: 'archive' }),
  msg('a2', 't14', 8 * D, ['Joey Natale', 'joey@studio.example'], 'Proposal for Q1', 'Hi Leo, attached is the proposal we talked about.', { read: true, folder: 'sent', to: [{ name: 'Leo Park', email: 'leo@clientco.example' }] }),
  msg('a2', 't16', 2 * D, ['Leo Park', 'leo@clientco.example'], 'Kickoff agenda', 'Draft agenda for the January kickoff. Add anything you want to cover.', { snz: ago(0.5 * H) }),
  msg('a1', 't15', 3 * H, ['Dentist Office', 'front@smiles.example'], 'Appointment reminder', 'Your cleaning is on Monday at 9:30am.', { read: true, snz: new Date(now + 20 * H).toISOString() }),
];
// Older than Letter's 60-day copy: only "Search older mail" brings these in (stands in for Gmail q= / Outlook $search)
const OLDER = [
  msg('a2', 'o1', 94 * D, ['Studio North Billing', 'billing@northstudio.example'], 'Invoice 0388 for September', 'Your invoice for September is ready. Amount due $2,400.00.', { read: true, att: true, folder: 'archive', labels: ['Label_2'] }),
  msg('a1', 'o2', 140 * D, ['Northwind Air', 'trips@northwind.example'], 'Your trip to Denver is confirmed', 'Confirmation NW2P9A · Sat, Aug 2 · Newark (EWR) to Denver (DEN)', { read: true, folder: 'archive', labels: ['Label_3'] }),
  msg('a3', 'o3', 210 * D, ['Sam Ortiz', 'sam.ortiz@mail.example'], 'Invoice question', 'Quick one: which invoice number should I put on the reimbursement form?', { read: true, folder: 'archive' }),
];
if (EMPTY_STATE) rows.length = 0;
const BODIES = Object.fromEntries([...rows, ...OLDER].map((m) => [m.id, { html: m.body || P(m.snippet), text: '', attachments: m.attachments }]));
[...rows, ...OLDER].forEach((m) => { delete m.body; });
const nowIso = () => new Date().toISOString();
const visibleInbox = (m) => m.folder === 'inbox' && (!m.snoozed_until || m.snoozed_until < nowIso());
R.demoApi = async (path, b) => {
  await new Promise((r) => setTimeout(r, 120));
  if (path === '/oauth/start') throw new R.ApiError('demo', 'This is the local preview with sample data. Connecting a real account works on the live site.');
  if (b.action === 'config') return { gmail: { ready: true, missing: [] }, outlook: { ready: true, missing: [] }, scheduled_sync: { ready: true, missing: [] } };
  if (b.action === 'body') { await new Promise((r) => setTimeout(r, 250)); return BODIES[b.id] || { html: '', text: '(empty)', attachments: [] }; }
  if (b.action === 'attachment') throw new R.ApiError('demo', 'Sample attachments can’t be downloaded.');
  if (b.action === 'sync') { await new Promise((r) => setTimeout(r, 600)); accounts.forEach((a) => { if (a.status === 'active') a.last_sync_at = a.last_sync_ok_at = nowIso(); }); return { ok: true, results: accounts.map(() => ({ ok: true })) }; }
  if (b.action === 'modify') { rows.forEach((m) => { if (!b.ids.includes(m.id)) return; if ('read' in b) m.is_read = b.read; if ('starred' in b) m.is_starred = b.starred; if (b.move) { m.folder = b.move; if (b.move !== 'spam') m.snoozed_until = null; } if (b.add_labels || b.remove_labels) m.labels = [...new Set([...m.labels.filter((l) => !(b.remove_labels || []).includes(l)), ...(b.add_labels || [])])]; }); return { done: b.ids, failed: [] }; }
  if (b.action === 'create_label') { const a = accounts.find((x) => x.id === b.account_id); const l = { id: 'l' + (labels.length + 1) + Date.now() % 1000, account_id: a.id, provider_id: a.provider === 'gmail' ? 'Label_' + Date.now() % 100000 : b.name, name: b.name, color: null, kind: 'user' }; labels.push(l); return l; }
  if (b.action === 'search_remote') { await new Promise((r) => setTimeout(r, 900)); const pq = R.parseQuery(b.q); const add = OLDER.filter((m) => R.matchesQuery(m, pq, true) && !rows.includes(m)); rows.push(...add); return { found: add.length, results: accounts.map((a) => ({ account_id: a.id, found: add.filter((m) => m.account_id === a.id).length })) }; }
  if (b.action === 'remove_account') { const i = accounts.findIndex((a) => a.id === b.account_id); accounts.splice(i, 1); return { removed: true }; }
  return {};
};
R.D = Object.assign(R.D || {}, {
  async accounts() { return accounts.map((a) => ({ ...a })); },
  async labels() { return labels.map((l) => ({ ...l })); },
  async settings() { return null; },
  async unread(id) { return rows.filter((m) => (!id || m.account_id === id) && visibleInbox(m) && !m.is_read).length; },
  async drafts() { return rows.filter((m) => m.folder === 'drafts').length; },
  async list(v) {
    await new Promise((r) => setTimeout(r, 300));
    const pq = v.q ? R.parseQuery(v.q) : null; const lab = v.label && labels.find((l) => l.id === v.label);
    const f = pq ? R.searchFolder(pq) : v.folder;
    return rows.filter((m) => (!v.account || m.account_id === v.account) && (!lab || m.labels.includes(lab.provider_id)) && (!pq || R.matchesQuery(m, pq, true))
      && (f === 'inbox' ? visibleInbox(m) : f === 'starred' ? m.is_starred && m.folder !== 'trash' : f === 'snoozed' ? m.snoozed_until > nowIso() : f === 'all' ? m.folder !== 'trash' && m.folder !== 'spam' : f === 'any' ? true : m.folder === f))
      .sort((x, y) => (x.received_at < y.received_at ? 1 : -1)).map((m) => ({ ...m }));
  },
  async thread(a, k, inTrash) { return rows.filter((m) => m.account_id === a && m.thread_key === k && (inTrash || m.folder !== 'trash')).sort((x, y) => (x.received_at > y.received_at ? 1 : -1)).map((m) => ({ ...m })); },
  async message(id) { return rows.find((m) => m.id === id) || null; },
  async nextWake() { const n = rows.filter((m) => m.snoozed_until > nowIso()).map((m) => m.snoozed_until).sort()[0]; return n || null; },
  async snooze(ids, until) { rows.forEach((m) => { if (ids.includes(m.id)) m.snoozed_until = until; }); },
});
R.saveSettingsRow = async () => {};
})();
