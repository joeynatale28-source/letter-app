/* Letter — local preview with sample data. Loaded only on localhost with ?demo=1 (see index.html), never on the live
   site. Every person, address and message below is made up (.example domains). Used for screenshots and UI checks
   before any real account is connected. */
(() => {
'use strict';
const R = window.R;
R.demo = true; R.store.on = false;
R.demoSignedOut = new URLSearchParams(location.search).get('demo') === 'signin';
R.demoUser = { id: '00000000-0000-4000-8000-000000000001', email: 'joey@letter.example', user_metadata: { full_name: 'Joey Natale' } };
const H = 3600e3, D = 864e5, now = Date.now();
const ago = (ms) => new Date(now - ms).toISOString();
const okSync = ago(40e3);
const accounts = [
  { id: 'a1', provider: 'gmail', email: 'joey.personal@gmail.example', label: 'alexmorgan28', color: '#7089AE', position: 0, status: 'active', account_kind: 'consumer', last_sync_at: okSync, last_sync_ok_at: okSync, created_at: ago(9 * D), signature_html: '' },
  { id: 'a2', provider: 'gmail', email: 'joey@studio.example', label: 'amorgan28x', color: '#AE945C', position: 1, status: 'active', account_kind: 'workspace', last_sync_at: okSync, last_sync_ok_at: okSync, created_at: ago(8 * D), signature_html: '' },
  { id: 'a3', provider: 'outlook', email: 'joey.natale@outlook.example', label: 'alexandrmorgan14', color: '#769A7C', position: 2, status: 'active', account_kind: 'personal', last_sync_at: okSync, last_sync_ok_at: okSync, created_at: ago(7 * D), signature_html: '' },
  { id: 'a4', provider: 'imap', email: 'joey.personal@icloud.example', label: 'alexmorgan28', color: '#A284AD', position: 3, status: 'active', account_kind: 'personal', scopes: ['smtp'], server: { imap: { host: 'imap.mail.me.com' } }, last_sync_at: okSync, last_sync_ok_at: okSync, created_at: ago(6 * D), signature_html: '' },
];
const NONE_ASIDE = new URLSearchParams(location.search).get('state') === 'noaside';
const EMPTY_STATE = new URLSearchParams(location.search).get('state') === 'empty';
if (new URLSearchParams(location.search).get('state') === 'reauth') { accounts[2].status = 'reauth'; accounts[2].status_detail = 'Microsoft stopped accepting Letter’s access.'; }
const labels = [
  { id: 'l1', account_id: 'a1', provider_id: 'Label_1', name: 'Receipts', kind: 'user' },
  { id: 'l2', account_id: 'a2', provider_id: 'Label_2', name: 'Clients', kind: 'user' },
  { id: 'l3', account_id: 'a1', provider_id: 'Label_3', name: 'Travel', kind: 'user' },
];
let n = 0;
const PEOPLE = new Set(['maya@northstudio.example', 'sam.ortiz@mail.example', 'priya@family.example', 'leo@clientco.example', 'lena@werkraum.example']);
const me = (a) => ({ name: 'Joey Natale', email: accounts.find((x) => x.id === a).email });
function msg(a, thread, t, from, subject, snippet, o = {}) {
  n++; return { id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, account_id: a, thread_key: thread, folder: o.folder || 'inbox', labels: o.labels || [], subject, from_name: from[0], from_email: from[1],
    to_addrs: o.to || [me(a)], cc_addrs: o.cc || [], reply_to: [], snippet, received_at: ago(t), is_read: !!o.read, is_starred: !!o.star, has_attachments: !!o.att, is_invite: !!o.invite, snoozed_until: o.snz || null,
    attachments: o.atts || [], body: o.body, category: o.cat || (o.folder === 'spam' ? null : 'primary'), risk: o.risk || null, list_unsub: o.unsub || null, list_unsub_post: !!o.post, person: !!o.person || PEOPLE.has(from[1]), reply_dismissed: false, needs_reply: false, set_aside_at: (!NONE_ASIDE && o.aside) || null };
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
  msg('a3', 't6', 22 * H, ['Calendar', 'calendar@mail.example'], 'Invitation: Design sync @ Wed Dec 23, 10am', 'Sam Ortiz has invited you to Design sync. Wednesday, December 23 · 10:00 – 10:30am', { invite: true, read: true, atts: [{ id: 'x5', name: 'invite.ics', mime: 'text/calendar', size: 2100, calendar: true }] }),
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
  msg('a1', 't20', 0.8 * H, ['PayPaI Security', 'security-alert@paypa1-support.example'], 'Your account will be suspended', 'Unusual sign-in activity. Verify your account within 24 hours or it will be suspended.', { risk: { score: 0.75, why: ['Says it’s from PayPal, but was sent from paypa1-support.example', 'Pressure or money language (“account will be suspended”)'] },
    body: P('Dear customer,', 'We noticed unusual sign-in activity on your account. <b>Verify your account within 24 hours</b> or it will be suspended.', '<a href="https://paypa1-support.example/verify">Verify now</a>') }),
  msg('a1', 't21', 1.5 * H, ['Acme Login', 'no-reply@acme.example'], 'Your Acme verification code', 'Your verification code is 482913. It expires in 10 minutes.', { cat: 'updates', body: P('Your verification code is <b>482913</b>.', 'It expires in 10 minutes. If you didn’t ask for it, ignore this email.') }),
  msg('a2', 't22', 4 * H, ['Parcel Post', 'track@parcelpost.example'], 'Your package is out for delivery', 'Tracking 1Z999AA10123456784 · Arriving today by 8pm', { cat: 'updates', read: true, body: P('Good news: your order is out for delivery.', 'UPS tracking number <b>1Z999AA10123456784</b>', 'Arriving today by 8pm.') }),
  msg('a1', 't23', 7 * H, ['Bloom & Co', 'news@bloomco.example'], 'Winter sale: 30% off everything', 'Our biggest sale of the season. Free shipping on orders over $50, this weekend only.', { cat: 'promotions', unsub: '<https://bloomco.example/u/1>', post: true, body: P('<b>30% off everything</b>, this weekend only.', 'Free shipping on orders over $50.', '<a href="https://bloomco.example/u/1">Unsubscribe</a>') }),
  msg('a1', 't24', 1.1 * D, ['Bloom & Co', 'news@bloomco.example'], 'New arrivals you’ll love', 'Fresh picks for the week, plus a coupon inside.', { cat: 'promotions', read: true, unsub: '<https://bloomco.example/u/1>', post: true }),
  msg('a3', 't25', 1.4 * D, ['The Weekly Brief', 'hello@brief.example'], 'Five things to know this week', 'A short read on design, tools and the web.', { cat: 'updates', read: true, unsub: '<mailto:leave@brief.example>' }),
  msg('a3', 't30', 6 * H, ['Lena Hoffmann', 'lena@werkraum.example'], 'Termin für die Werkstatt', 'Guten Tag Joey, vielen Dank für deine Nachricht. Wir haben am Donnerstag um 10 Uhr noch einen Platz frei.', { read: true,
    body: P('Guten Tag Joey,', 'vielen Dank für deine Nachricht. Wir haben am <b>Donnerstag um 10 Uhr</b> noch einen Platz in der Werkstatt frei. Passt das für dich?', 'Bitte bring die Zeichnungen mit, wenn sie schon fertig sind. Den Rest haben wir hier.', 'Viele Grüße<br>Lena') + '<img src="https://track.werkraum.example/r/?id=h8f3a2b1c9d8e7" width="1" height="1">' }),
  msg('a1', 't31', 8 * H, ['Trailhead Outfitters', 'hello@trailhead.example'], 'Your winter gear guide', 'Boots, layers and the one jacket our staff keeps buying.', { read: true, unsub: '<https://trailhead.example/u/1>', post: true,
    body: P('<b>Your winter gear guide</b>', 'Boots, layers and the one jacket our staff keeps buying. Everything in here has been through at least one bad February.', 'Read it with something warm.') + '<img src="https://u1.ct.sendgrid.net/wf/open?upn=u001.aBcD1234efGh5678ijKL" width="1" height="1"><img src="https://x.us1.list-manage.com/track/open.php?u=1&amp;id=2" width="1" height="1">' }),
  msg('a2', 't32', 1.8 * D, ['Leo Park', 'leo@clientco.example'], 'Brand guidelines, second draft', 'No rush on this one. Have a look when you have a quiet hour.', { read: true, aside: ago(20 * H) }),
  msg('a1', 't33', 2.6 * D, ['Coastline Gym', 'hello@coastline.example'], 'Your membership renews in February', 'Nothing to do now. Here is what changes with the new plan.', { read: true, aside: ago(30 * H) }),
  msg('a2', 't35', 5.2 * H, ['Nora Bell', 'nora.bell@gmail.example'], 'Fwd: [Event Deadline Approaching] - Spring Cup', 'Begin forwarded message: From: Club App <notifications@club.example> Register before Friday to keep your place.', { cat: 'promotions', body: P('Begin forwarded message:', '<b>From:</b> Club App &lt;notifications@club.example&gt;<br><b>Subject:</b> [Event Deadline Approaching] - Spring Cup', 'Register before Friday to keep your place.', '<a href="https://club.example/unsubscribe?u=1">Unsubscribe</a>') }),
  msg('a1', 't34', 3.4 * H, ['Café Lumbre', 'hola@lumbre.example'], 'El café de enero ya está aquí', 'Tres orígenes nuevos, tostados esta semana. Envío gratis para los pedidos de más de 40 €.', { cat: 'promotions', unsub: '<https://lumbre.example/u/1>', post: true,
    body: `<table width="100%" cellpadding="0" cellspacing="0" style="max-width:600px"><tr><td style="background:#22382F;color:#F3EFE4;padding:44px 36px;border-radius:6px"><p style="margin:0 0 14px;font-size:12px;letter-spacing:1.5px;color:#B9CBBE">CAFÉ LUMBRE</p><h1 style="margin:0 0 12px;font-size:34px;line-height:1.15;color:#F3EFE4">El café de enero ya está aquí</h1><p style="margin:0;font-size:16px;color:#D9E0D6">Tres orígenes nuevos, tostados esta semana.</p></td></tr><tr><td style="padding:26px 4px 8px"><p>Hola Joey,</p><p>Este mes tenemos un café de Huehuetenango con notas de cacao, uno de Nariño más ligero y una mezcla para la cafetera de siempre.</p><p>El envío es gratis para los pedidos de más de 40 € hasta el domingo.</p><p>Gracias por estar con nosotros.</p></td></tr></table><img src="https://email.lumbre.example/e/o/eyJlbWFpbF9pZCI6ImFiYzEyMyJ9" width="1" height="1"><img src="https://u1.ct.sendgrid.net/wf/open?upn=u001.aBcD1234efGh5678ijKL" width="1" height="1"><img src="https://ctrk.klclick.com/o/01MAPXT2DCE7G9YQADM36JMK9Q" width="1" height="1">` }),
  msg('a4', 't35', 10 * H, ['Nora Bell', 'nora@people.example'], 'Photos from the lake', 'I put them all in one album. The one of the dog is the best by far.', { read: true, body: P('I put them all in one album. The one of the dog is the best by far.', 'Nora') }),
  msg('a1', 't36', 12 * H, ['Linkline', 'updates@linkline.example'], 'Maya Chen and 2 others viewed your profile', 'See who has been looking at your work this week.', { cat: 'social', read: true, unsub: '<https://linkline.example/u/1>', post: true }),
  msg('a1', 't26', 2 * D, ['Win Big Promotions', 'prize@winbig.example'], 'You have won a $500 gift card', 'Claim your prize today. Reply with your details.', { folder: 'spam', read: true, risk: { score: 0.5, why: ['Pressure or money language (“You have won”)', 'Replies go to claims@other.example, not to winbig.example'] } }),
];
// Older than Letter's 60-day copy: only "Search older mail" brings these in (stands in for Gmail q= / Outlook $search)
const OLDER = [
  msg('a2', 'o1', 94 * D, ['Studio North Billing', 'billing@northstudio.example'], 'Invoice 0388 for September', 'Your invoice for September is ready. Amount due $2,400.00.', { read: true, att: true, folder: 'archive', labels: ['Label_2'] }),
  msg('a1', 'o2', 140 * D, ['Northwind Air', 'trips@northwind.example'], 'Your trip to Denver is confirmed', 'Confirmation NW2P9A · Sat, Aug 2 · Newark (EWR) to Denver (DEN)', { read: true, folder: 'archive', labels: ['Label_3'] }),
  msg('a3', 'o3', 210 * D, ['Sam Ortiz', 'sam.ortiz@mail.example'], 'Invoice question', 'Quick one: which invoice number should I put on the reimbursement form?', { read: true, folder: 'archive' }),
];
if (EMPTY_STATE) { rows.length = 0; labels.length = 0; }
// Sender checks: everything passes except the two scams. Sample logos are plain shapes, not the companies' marks.
[...rows, ...OLDER].forEach((m) => { m.auth = { dmarc: m.risk ? 'fail' : 'pass', spf: 'pass', dkim: 'pass', domain: (m.from_email.split('@')[1] || '') }; });
const BODIES = Object.fromEntries([...rows, ...OLDER].map((m) => [m.id, { html: m.body || P(m.snippet), text: '', attachments: m.attachments }]));
[...rows, ...OLDER].forEach((m) => { delete m.body; });
const nowIso = () => new Date().toISOString();
// What the database works out for each conversation: the last message is a person's, and nothing has gone back.
function think() {
  const by = new Map(); for (const m of rows) if (m.folder !== 'drafts') { const k = m.account_id + '|' + m.thread_key, l = by.get(k); if (!l || m.received_at > l.received_at) by.set(k, m); }
  for (const m of rows) { const l = by.get(m.account_id + '|' + m.thread_key); m.needs_reply = m === l && m.person && m.folder !== 'sent' && !m.reply_dismissed; if (l && l.folder === 'sent' && m.set_aside_at && l.received_at > m.set_aside_at) m.set_aside_at = null; }
}
think();
const threadIds = (ids) => { const ks = new Set(rows.filter((m) => ids.includes(m.id)).map((m) => m.account_id + '|' + m.thread_key)); return rows.filter((m) => ks.has(m.account_id + '|' + m.thread_key)); };
const visibleInbox = (m) => m.folder === 'inbox' && !m.set_aside_at && (!m.snoozed_until || m.snoozed_until < nowIso());
R.demoApi = async (path, b) => {
  await new Promise((r) => setTimeout(r, 120));
  // A short stand-in for the Google Fonts list; ?fonts=setup shows the state before the key is added.
  if (path === '/fonts') return /[?&]fonts=setup/.test(location.search) ? { setup: true, missing: 'GOOGLE_FONTS_API_KEY' } : { fonts: ['Roboto', 'Open Sans', 'Lato', 'Montserrat', 'Poppins', 'Playfair Display', 'Merriweather', 'Lora', 'Raleway', 'Nunito', 'Work Sans', 'Source Serif 4', 'DM Sans', 'Libre Baskerville', 'Caveat', 'Dancing Script', 'Pacifico', 'Bebas Neue', 'JetBrains Mono', 'Fira Code'].map((n) => [n, /Playfair|Merri|Lora|Serif|Baskerville/.test(n) ? 1 : /Caveat|Dancing|Pacifico/.test(n) ? 3 : /Mono|Code/.test(n) ? 4 : 0, /Pacifico|Bebas/.test(n) ? 1 : /Mono|Code|Caveat|Dancing/.test(n) ? 3 : 15, 400]) };
  if (path === '/oauth/start') throw new R.ApiError('demo', 'This is the local preview with sample data. Connecting a real account works on the live site.');
  if (b.action === 'config') return { gmail: { ready: true, missing: [] }, outlook: { ready: true, missing: [] }, scheduled_sync: { ready: true, missing: [] } };
  if (b.action === 'body') { await new Promise((r) => setTimeout(r, 250)); return BODIES[b.id] || { html: '', text: '(empty)', attachments: [] }; }
  if (b.action === 'attachment') throw new R.ApiError('demo', 'Sample attachments can’t be downloaded.');
  if (b.action === 'sync') { await new Promise((r) => setTimeout(r, 600)); accounts.forEach((a) => { if (a.status === 'active') a.last_sync_at = a.last_sync_ok_at = nowIso(); }); return { ok: true, results: accounts.map(() => ({ ok: true })) }; }
  if (b.action === 'modify') { rows.forEach((m) => { if (!b.ids.includes(m.id)) return; if ('read' in b) m.is_read = b.read; if ('starred' in b) m.is_starred = b.starred; if (b.move) { m.folder = b.move; m.set_aside_at = null; if (b.move !== 'spam') m.snoozed_until = null; } if (b.add_labels || b.remove_labels) m.labels = [...new Set([...m.labels.filter((l) => !(b.remove_labels || []).includes(l)), ...(b.add_labels || [])])]; }); return { done: b.ids, failed: [] }; }
  if (b.action === 'imap_detect') return /gmail/.test(b.email) ? { oauth: 'gmail', found: false } : /icloud/.test(b.email) ? { found: true, imap: { host: 'imap.mail.me.com', port: 993 }, note: 'iCloud needs an app password here, not your usual one.', help: 'https://account.apple.com/account/manage' } : { found: true, imap: { host: 'imap.' + b.email.split('@')[1], port: 993 } };
  if (b.action === 'imap_test') { if (b.password === 'wrong') throw new R.ApiError('bad_login', 'The mail server didn’t accept this email and password.'); return { ok: true, folders: 7, can_send: true, note: null }; }
  if (b.action === 'imap_connect') { if (b.password === 'wrong') throw new R.ApiError('bad_login', 'The mail server didn’t accept this email and password.'); const n = accounts.length + 1; if (!b.account_id) accounts.push({ ...accounts[0], id: 'a' + n, provider: 'imap', email: b.email, label: '', color: '#A58BEF', position: n, account_kind: 'imap', scopes: /nosend/.test(b.email) ? ['imap'] : ['imap', 'smtp'], server: { imap: { host: 'imap.' + b.email.split('@')[1], port: 993 }, send_note: /nosend/.test(b.email) ? 'Mail comes in, but sending from this address isn’t possible in Letter.' : null }, signature_html: '' }); return { ok: true, account_id: 'a' + n, email: b.email, can_send: true, note: null }; }
  if (b.action === 'create_label') { const a = accounts.find((x) => x.id === b.account_id); const l = { id: 'l' + (labels.length + 1) + Date.now() % 1000, account_id: a.id, provider_id: a.provider === 'gmail' ? 'Label_' + Date.now() % 100000 : b.name, name: b.name, color: null, kind: 'user' }; labels.push(l); return l; }
  if (b.action === 'search_remote') { await new Promise((r) => setTimeout(r, 900)); const pq = R.parseQuery(b.q); const add = OLDER.filter((m) => R.matchesQuery(m, pq, true) && !rows.includes(m)); add.forEach((m) => { m.older = true; }); rows.push(...add); return { found: add.length, results: accounts.map((a) => ({ account_id: a.id, found: add.filter((m) => m.account_id === a.id).length })) }; }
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
    const pq = v.q ? R.parseQuery(v.q) : null; const lab = v.label && labels.find((l) => l.id === v.label), pids = lab ? labels.filter((l) => l.name.toLowerCase() === lab.name.toLowerCase()).map((l) => l.provider_id) : [];
    const f = pq ? R.searchFolder(pq, v) : v.folder; think(); const asks = R.withThreads(rows);
    return rows.filter((m) => (!m.older || (pq && R.MAIL.remote && R.MAIL.remote.q === v.q)) && (!v.account || m.account_id === v.account) && (!lab || m.labels.some((x) => pids.includes(x))) && (!pq || R.matchesQuery(m, pq, true))
      && (f === 'inbox' ? visibleInbox(m) : f === 'reply' ? asks(m) : f === 'aside' ? !!m.set_aside_at && m.folder !== 'trash' && m.folder !== 'spam' : f === 'starred' ? m.is_starred && m.folder !== 'trash' : f === 'snoozed' ? m.snoozed_until > nowIso() : f === 'all' ? m.folder !== 'trash' && m.folder !== 'spam' : f === 'any' ? true : m.folder === f))
      .sort((x, y) => (x.received_at < y.received_at ? 1 : -1)).map((m) => ({ ...m }));
  },
  async threads(keys) { return rows.filter((m) => keys.includes(m.thread_key)).sort((x, y) => (x.received_at > y.received_at ? 1 : -1)).map((m) => ({ ...m })); },
  async thread(a, k, inTrash) { return rows.filter((m) => m.account_id === a && m.thread_key === k && (inTrash || m.folder !== 'trash')).sort((x, y) => (x.received_at > y.received_at ? 1 : -1)).map((m) => ({ ...m })); },
  async message(id) { return rows.find((m) => m.id === id) || null; },
  async setAside(ids, on) { threadIds(ids).forEach((m) => { m.set_aside_at = on ? nowIso() : null; if (on) m.snoozed_until = null; }); },
  async dismissReply(ids, on) { rows.forEach((m) => { if (ids.includes(m.id)) m.reply_dismissed = on; }); think(); },
  async nextWake() { const n = rows.filter((m) => m.snoozed_until > nowIso()).map((m) => m.snoozed_until).sort()[0]; return n || null; },
  async snooze(ids, until) { rows.forEach((m) => { if (ids.includes(m.id)) { m.snoozed_until = until; if (until) m.set_aside_at = null; } }); },
});

// ---------- Phase 3 fixtures: drafts, rules, senders, contacts, AI access, Shelf ----------
const uid = () => '00000000-0000-4000-9000-' + String(Math.floor(Math.random() * 1e12)).padStart(12, '0');
const drafts = EMPTY_STATE ? [] : [
  { id: uid(), account_id: 'a2', mode: 'reply', ref_message_id: rows[0].id, to_addrs: [{ name: 'Maya Chen', email: 'maya@northstudio.example' }], cc_addrs: [], bcc_addrs: [], subject: 'Re: Homepage review, final round', html: '<p>Hi Maya, the headline works on mobile. Let’s keep testimonials above pricing.</p>', attachments: [], status: 'draft', source: 'muse', source_name: 'Muse', updated_at: ago(0.2 * H) },
];
const senders = [{ id: uid(), address: 'deals@spammy.example', kind: 'block', name: 'Spammy Deals', created_at: ago(3 * D) }];
const rules = [{ id: uid(), name: 'Receipts', match: { from: '@northstudio.example', subject: 'invoice' }, actions: { label: 'Receipts', read: true }, enabled: true, created_by: 'user', hits: 4, created_at: ago(5 * D) }];
const dismissals = [];
const iso = (days) => { const d = new Date(now + days * D); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const parcel = rows.find((m) => m.thread_key === 't22') || { id: '' };
const demoOrders = [{ shipped_at: ago(30 * H), ship_to: 'Arlington, VA 22201', id: 'o1', order_no: '1040', tracking: '1Z999AA10123456784', carrier: 'ups', track_url: 'https://www.ups.com/track?tracknum=1Z999AA10123456784', status: 'out', delayed: false, eta: iso(0), eta_note: 'by 8pm',
  product: 'United Stream Hoodie (Warmer Fleece)', items: 1, image_url: '', merchant: 'Parcel Post', merchant_email: 'track@parcelpost.example', platform: 'Shopify', message_ids: [parcel.id], source_id: parcel.id, last_at: ago(4 * H) }];
const contacts = [];
const merged = [];
{ const seen = new Map(); rows.forEach((m) => { const e = m.from_email; if (!e || /joey/.test(e)) return; const c = seen.get(e) || { id: uid(), email: e, name: m.from_name, custom_name: null, last_at: m.received_at, count: 0 }; c.count++; if (m.received_at > c.last_at) c.last_at = m.received_at; seen.set(e, c); }); contacts.push(...[...seen.values()].sort((a, b) => (a.last_at < b.last_at ? 1 : -1))); }
const grants = [{ client_id: 'muse-demo', client_name: 'Muse', can_read: true, can_write: true, can_triage: true, can_draft: true, can_organize: false, can_delete: false, granted_at: ago(2 * D), last_used_at: ago(0.3 * H), revoked_at: null }, { client_id: 'claude-demo', client_name: 'Claude', can_read: true, can_write: true, can_triage: true, can_draft: true, can_organize: true, can_delete: false, can_send: true, granted_at: ago(D), last_used_at: ago(2 * H), revoked_at: null }];
const audit = [
  { id: 'au-send', client_name: 'Claude', tool: 'send_email', target: 'From joey.personal@gmail.example to maya@studio.example', result: 'Sent “Friday works”', created_at: ago(1.2 * H), undo: null },
  { id: uid(), client_name: 'Muse', tool: 'draft_reply', target: 'Re: Homepage review, final round', result: 'Drafted a reply (not sent)', undo: { draft: drafts[0] && drafts[0].id }, created_at: ago(0.2 * H), undone_at: null },
  { id: uid(), client_name: 'Muse', tool: 'archive', target: '3 message(s)', result: 'Archived 3', undo: { moves: [] }, created_at: ago(3 * H), undone_at: null },
  { id: uid(), client_name: 'Muse', tool: 'label', target: '2 message(s)', result: 'Added label “Travel” on 2', undo: { label: {} }, created_at: ago(1.2 * D), undone_at: null },
];
const thumb = (c, t) => 'data:image/svg+xml;utf8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120"><rect width="160" height="120" fill="${c}"/><text x="80" y="68" font-family="Inter,sans-serif" font-size="14" fill="#fff" text-anchor="middle">${t}</text></svg>`);
const SHELF = [
  { id: 's1', name: 'Lisbon itinerary.pdf', mime: 'application/pdf', size: 320e3, library: 'drive', updated_at: ago(2 * D), thumb: thumb('#7a5c46', 'PDF') },
  { id: 's2', name: 'Lake sunset.jpg', mime: 'image/jpeg', size: 2.1e6, library: 'photos', updated_at: ago(4 * D), thumb: thumb('#c2703f', 'Sunset') },
  { id: 's3', name: 'Studio contract.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 88e3, library: 'drive', updated_at: ago(6 * D) },
  { id: 's4', name: 'Dog on the dock.jpg', mime: 'image/jpeg', size: 1.6e6, library: 'photos', updated_at: ago(9 * D), thumb: thumb('#4d7a8c', 'Dock') },
  { id: 's5', name: 'Budget 2027.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size: 41e3, library: 'drive', updated_at: ago(12 * D) },
];
R.demoShelf = async (qs) => { await new Promise((r) => setTimeout(r, 200)); return SHELF.filter((f) => !qs || f.name.toLowerCase().includes(qs.toLowerCase())).map((f) => ({ ...f })); };
R.demoSent = [];
const baseApi = R.demoApi;
R.demoApi = async (path, b) => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  if (b.action === 'send') {
    await wait(700); const d = drafts.find((x) => x.id === b.draft_id);
    if (!d) throw new R.ApiError('no_draft', 'That draft is gone.');
    if ((d.to_addrs || []).some((t) => /fail/.test(t.email))) { d.status = 'failed'; d.error = 'Gmail refused the message: sample failure'; throw new R.ApiError('provider', 'Your mail service refused the message: sample failure (address contains “fail”).'); }
    d.status = 'sent'; drafts.splice(drafts.indexOf(d), 1); R.demoSent.push(d);
    const a = accounts.find((x) => x.id === d.account_id);
    const ref = rows.find((m) => m.id === d.ref_message_id);
    const m = msg(d.account_id, ref && d.mode !== 'forward' ? ref.thread_key : 'sent' + Date.now(), 0, ['Joey Natale', a.email], d.subject, String(d.html || '').replace(/<[^>]+>/g, ' ').slice(0, 200), { folder: 'sent', read: true, to: d.to_addrs });
    BODIES[m.id] = { html: d.html, text: '', attachments: [] }; delete m.body; rows.push(m); think();
    return { ok: true, id: 'demo-' + m.id };
  }
  if (b.action === 'not_spam') { rows.forEach((m) => { if (b.ids.includes(m.id)) { m.folder = 'inbox'; m.risk = null; } }); return { done: b.ids, failed: [] }; }
  if (b.action === 'delete_forever') { for (let i = rows.length - 1; i >= 0; i--) if (b.ids.includes(rows[i].id)) rows.splice(i, 1); return { deleted: b.ids.length, failed: 0 }; }
  if (b.action === 'empty_trash') { let n = 0; for (let i = rows.length - 1; i >= 0; i--) if (rows[i].account_id === b.account_id && rows[i].folder === 'trash') { rows.splice(i, 1); n++; } return { deleted: n, more: false }; }
  if (b.action === 'block_sender') { const addr = String(b.address).toLowerCase(); const ids = rows.filter((m) => m.folder === 'inbox' && (addr.startsWith('@') ? m.from_email.endsWith(addr) : m.from_email === addr)); ids.forEach((m) => { m.folder = 'spam'; }); senders.unshift({ id: uid(), address: addr, kind: 'block', name: b.name || '', note: JSON.stringify({ undo: ids.map((m) => m.id) }), created_at: nowIso() }); return { ok: true, address: addr, moved: ids.length }; }
  if (b.action === 'unblock_sender') { const i = senders.findIndex((x) => x.address === b.address && x.kind === 'block'); let restored = 0; if (i >= 0) { try { const u = JSON.parse(senders[i].note || '{}').undo || []; rows.forEach((m) => { if (u.includes(m.id)) { m.folder = 'inbox'; restored++; } }); } catch (e) {} senders.splice(i, 1); } return { ok: true, restored }; }
  if (b.action === 'unsubscribe') {
    await wait(500); const m = rows.find((x) => x.id === b.message_id); const sender = m.from_email;
    (R.unsubLog = R.unsubLog || []).push(b);
    if (b.strict && !(m.list_unsub_post && /<https:/.test(m.list_unsub || '')) && !/<mailto:/.test(m.list_unsub || '')) return { ok: false, unsupported: true };
    if (/mailto/.test(m.list_unsub || '') && !b.send_mailto) return { needs_mailto: true, mailto: (m.list_unsub.match(/mailto:([^>?]+)/) || [])[1], from: accounts.find((a) => a.id === m.account_id).email };
    const target = b.scope === 'domain' ? '@' + sender.split('@')[1] : sender;
    const old = rows.filter((x) => (target.startsWith('@') ? x.from_email.endsWith(target) : x.from_email === target) && ['inbox', 'archive', 'spam'].includes(x.folder));
    const cleanup = b.cleanup || 'trash'; const undo = old.map((x) => ({ id: x.id, folder: x.folder }));
    if (cleanup !== 'keep') old.forEach((x) => { x.folder = cleanup; });
    const rule = b.future_spam !== false ? { id: uid(), name: 'Unsubscribed: ' + target, match: { from: target }, actions: { spam: true }, enabled: true, created_by: 'unsubscribe', hits: 0, created_at: nowIso() } : null; if (rule) rules.push(rule);
    senders.unshift({ id: uid(), address: target, kind: 'unsubscribed', name: m.from_name, rule_id: rule && rule.id, note: JSON.stringify({ method: m.list_unsub_post ? 'one_click' : /mailto/.test(m.list_unsub || '') ? 'mailto' : 'link', cleanup, undo, at: nowIso(), account_id: m.account_id, to: 'lists.example' }), created_at: nowIso() });
    return { ok: true, method: m.list_unsub_post ? 'one_click' : /mailto/.test(m.list_unsub || '') ? 'mailto' : 'link', open_url: m.list_unsub_post ? null : (b.link || null), sender: target, moved: cleanup === 'keep' ? 0 : old.length, cleanup, total: old.length, future_spam: !!rule };
  }
  if (b.action === 'undo_unsubscribe') { const i = senders.findIndex((x) => x.address === b.address && x.kind === 'unsubscribed'); if (i < 0) throw new R.ApiError('not_found', 'Not on the list'); const s = senders[i]; let restored = 0; try { (JSON.parse(s.note).undo || []).forEach((u) => { const m = rows.find((x) => x.id === u.id); if (m) { m.folder = u.folder; restored++; } }); } catch (e) {} const ri = rules.findIndex((r) => r.id === s.rule_id); if (ri >= 0) rules.splice(ri, 1); senders.splice(i, 1); return { ok: true, restored }; }
  if (b.action === 'undo_mcp') { const e = audit.find((x) => x.id === b.id); if (e) e.undone_at = nowIso(); if (e && e.undo && e.undo.draft) { const i = drafts.findIndex((d) => d.id === e.undo.draft); if (i >= 0) drafts.splice(i, 1); } return { ok: true }; }
  if (b.action === 'triage') return { triaged: 0, moved: 0 };
  if (b.action === 'raw') { const m = rows.find((x) => x.id === b.id); return { raw: btoa(`From: ${m.from_email}\r\nSubject: ${String(m.subject).replace(/[^\x20-\x7e]/g, '?')}\r\n\r\nFrom the sample mailbox.\r\n`) }; }
  if (b.action === 'ai') { await wait(300); if (!R.S.cfg.ai || !R.S.cfg.ai[b.kind === 'summarize' ? 'summarize' : 'write']) throw new R.ApiError('ai_off', 'That AI permission is off.'); return { text: b.kind === 'summarize' ? '• Sample summary of this conversation.\n• Nothing is sent to an AI on sample data.' : 'Sample draft. Nothing is sent to an AI on sample data.' }; }
  if (b.action === 'edit_label') { const l = labels.find((x) => x.id === b.label_id); if (!l) throw new R.ApiError('no_label', 'No such label'); if (b.delete) { rows.forEach((m) => { m.labels = (m.labels || []).filter((p) => p !== l.provider_id); }); labels.splice(labels.indexOf(l), 1); } else l.name = b.name; return { ok: true }; }
  return baseApi(path, b);
};
const mark = (bg, ch) => 'data:image/svg+xml;utf8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="${bg}"/><text x="32" y="43" font-family="Arial" font-size="32" font-weight="700" text-anchor="middle" fill="#fff">${ch}</text></svg>`);
const DOMAINS = [['northwind.example', '#1f4fa3', '✈', true], ['github.example', '#24292f', 'G', true], ['figma.example', '#7b4bd6', 'F', true], ['coastbank.example', '#0f766e', '◆', true], ['bloomco.example', '#c2557a', '✿', false]]
  .map(([domain, bg, ch, official]) => ({ domain, official, logo: mark(bg, ch), logo_source: 'icon' }));
const live = (m) => visibleInbox(m) && !m.is_read;
Object.assign(R.D, {
  async p4() { return true; },
  async exportList(id) { return rows.filter((m) => !id || m.account_id === id).map((m) => ({ ...m })); },
  async storage() { return accounts.map((a) => { const x = rows.filter((m) => m.account_id === a.id); return { account_id: a.id, messages: x.length, bytes: x.length * 4200 }; }); },
  async p5() { return true; },
  async domains() { return DOMAINS; },
  async countRows() { return rows.filter((m) => !m.older).map((m) => ({ ...m })); },
  async draftAccounts() { return drafts.filter((d) => ['draft', 'scheduled', 'failed'].includes(d.status)).map((d) => d.account_id); },
  async counts() {
    return Object.fromEntries(accounts.map((a) => { const x = rows.filter((m) => m.account_id === a.id), n = (f) => x.filter(f).length, cat = (m) => m.category || 'primary';
      return [a.id, { inbox: n(live), primary: n((m) => live(m) && cat(m) === 'primary'), updates: n((m) => live(m) && cat(m) === 'updates'), promotions: n((m) => live(m) && cat(m) === 'promotions'),
        starred: n((m) => m.is_starred && m.folder !== 'trash' && m.folder !== 'spam'), snoozed: n((m) => m.snoozed_until > nowIso()), spam: n((m) => m.folder === 'spam' && !m.is_read), trash: n((m) => m.folder === 'trash' && !m.is_read) }]; }));
  },
  async accountEmails(id) { return rows.filter((m) => m.account_id === id).flatMap((m) => [m.from_email, ...(m.folder === 'sent' ? m.to_addrs.map((x) => x.email) : [])]); },
  async p3() { return true; },
  async letterDrafts() { return drafts.filter((d) => d.status !== 'sent').map((d) => ({ ...d })); },
  async saveDraft(d) { await new Promise((r) => setTimeout(r, 120)); let x = d.id && drafts.find((y) => y.id === d.id); if (!x) { x = { id: d.id || uid(), status: 'draft', source: 'user', attachments: [] }; drafts.unshift(x); } Object.assign(x, d, { id: x.id, updated_at: nowIso() }); return { ...x }; },
  async setDraftStatus(ids, status) { drafts.filter((d) => ids.includes(d.id)).forEach((d) => Object.assign(d, { status, send_at: null, updated_at: nowIso() })); },
  async deleteDraft(id) { const i = drafts.findIndex((d) => d.id === id); if (i >= 0) drafts.splice(i, 1); },
  async drafts(id) { return drafts.filter((d) => ['draft', 'scheduled', 'failed'].includes(d.status) && (!id || d.account_id === id)).length; },
  async senders() { return senders.map((x) => ({ ...x })); },
  async allowImages(address, on) { const i = senders.findIndex((x) => x.address === address && x.kind === 'allow'); if (on && i < 0) senders.push({ id: uid(), address, kind: 'allow', created_at: nowIso() }); if (!on && i >= 0) senders.splice(i, 1); },
  async rules() { return rules.map((x) => ({ ...x })); },
  async saveRule(r) { let x = r.id && rules.find((y) => y.id === r.id); if (!x) { x = { id: uid(), enabled: true, hits: 0, created_by: 'user', created_at: nowIso() }; rules.push(x); } Object.assign(x, r, { id: x.id }); return { ...x }; },
  async deleteRule(id) { const i = rules.findIndex((r) => r.id === id); if (i >= 0) rules.splice(i, 1); },
  async orders() { return EMPTY_STATE ? [] : demoOrders.map((o) => ({ ...o })); },
  async dismissals() { return dismissals.slice(); },
  async dismiss(message_id, kind, answer) { dismissals.push({ message_id, kind, answer }); },
  async contacts() { return contacts.map((x) => ({ ...x })); },
  async mergeContact(id, into) { const i = contacts.findIndex((x) => x.id === id); if (into && i >= 0) { merged.push(contacts.splice(i, 1)[0]); } else if (!into) { const j = merged.findIndex((x) => x.id === id); if (j >= 0) contacts.push(merged.splice(j, 1)[0]); } },
  async saveContact(c) { let x = contacts.find((y) => y.email === c.email); if (!x) { x = { id: uid(), email: c.email, name: c.name || '', last_at: nowIso() }; contacts.unshift(x); } Object.assign(x, c); return { ...x }; },
  async grants() { return grants.map((x) => ({ ...x })); },
  async audit() { return audit.map((x) => ({ ...x })); },
  async shelfFiles(qs) { return R.demoShelf(qs); },
  async recentPeople() { return rows.map((m) => ({ from_name: m.from_name, from_email: m.from_email, to_addrs: m.to_addrs, folder: m.folder, received_at: m.received_at })); },
});
R.saveSettingsRow = async () => {};
})();
