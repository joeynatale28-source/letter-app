// Where mail is filed, on made-up mail. Run: node --experimental-strip-types tests/classify.mjs
import { classify, isPerson } from '../supabase/functions/mail/classify.ts';
const ctx = { own: new Set(['me@gmail.com']), wroteTo: new Set(['qreed@bank.example', 'support@games.example']) };
const P = { auth: { hint: 'primary' } }, F = { auth: { hint: 'focused' } }, L = { list_unsub: '<https://x.example/u>' };
const via = (who, addr) => `Sent from my iPhone Begin forwarded message: From: '${who}' via Club App <${addr}> Date: March 3, 2026`;
const T = [
  // people
  ['qreed@bank.example', 'Zoe', 'Access to the trial', 'primary', P], ['new.hire@acme.example', 'Dana Lopez', 'Hello', 'primary', P], ['dana.lopez@acme.example', 'Dana Lopez', 'Your invoice question', 'primary'],
  ['ana@gmail.com', 'Ana Ruiz', 'Hat', 'primary', F], ['ana@gmail.com', 'Ana Ruiz', '', 'primary'], ['me@gmail.com', 'Me', 'note', 'primary'],
  ['dana@danalopez.example', 'Dana Lopez', 'Hi', 'primary'], ['acme@acme.example', 'Acme', 'Hello', 'updates'],
  // forwards
  ['ana@gmail.com', 'Ana Ruiz', 'Fwd: [Event Deadline Approaching] - Spring Cup', 'promotions', { ...P, snippet: via('Sam Bell', 'notifications+abc@club.example') }],
  ['ana@gmail.com', 'Ana Ruiz', 'Fwd: Race Results', 'updates', { ...F, snippet: via('Lou Hart', 'notifications+abc@club.example').replace('Sent from my iPhone ', '') }],
  ['ana@gmail.com', 'Ana Ruiz', 'Fwd: Camera Order #10000001 Shipped', 'updates', { snippet: 'Begin forwarded message: From: C&A Photo <ord-status@caphotovideo.example> Date' }],
  ['ana@gmail.com', 'Ana Ruiz', 'Fwd: 40% off everything', 'promotions', { snippet: '---------- Forwarded message --------- From: Shop <deals@shop.example> Date' }],
  ['ana@gmail.com', 'Ana Ruiz', 'Fwd: New message from school', 'primary', { snippet: 'Have a look at this one tonight. Begin forwarded message: From: School <noreply@school.example>' }],
  ['ana@gmail.com', 'Ana Ruiz', 'Fwd: dinner', 'primary', { snippet: 'Begin forwarded message: From: Sam Reed <sam@gmail.com> Date' }],
  // machines, whatever Gmail or Outlook call them
  ['support@games.example', 'Games Support', '[Games Support] Re: Crash report', 'updates', P], ['donotreply@newsletter.games.example', 'Games News', 'Welcome to the new one', 'promotions', { ...P, ...L }],
  ['marketing1@track.example', 'Track Marketing', 'Tracking Solution', 'promotions', { ...P, ...L }], ['joe@muse.ai', 'Muse Assistant', 'Weekly plan', 'updates', P], ['onlineservice@parcels.example', 'Parcels Online Services', 'Your verification code: 1', 'updates', P],
  ['noreply@email.store.example', 'Store', 'Purchase approval is on for your account.', 'updates', F], ['no_reply@communications.pay.example', 'Pay Communications', "We're updating our terms and conditions", 'updates', F],
  ['1555.1555@txt.voice.google.com', '(555) 010-0100', 'New text message from (555) 010-0100', 'updates', P], ['login@scans.example', 'scans', 'Your sign-in link', 'updates', P],
  ['hello@lingo.example', 'Lingo', 'Your streak is waiting', 'promotions', L], ['noreply@arcade.example', 'Arcade Support', 'Thank you for your purchase!', 'updates'],
  ['messages-noreply@linkedin.com', 'Dana Lopez', 'You have 1 new message', 'social', P], ['friends@facebookmail.com', 'Facebook', 'New follower', 'social', { ...L }],
];
let bad = 0;
for (const [from_email, from_name, subject, want, extra = {}] of T) { const got = classify({ from_email, from_name, subject, ...extra }, ctx); if (got !== want) { bad++; console.log('WRONG', from_email, '|', subject, got, 'want', want); } }
const at = T.findIndex((t) => t[2].startsWith('Fwd: [Event')), fwd = { from_email: T[at][0], from_name: T[at][1], subject: T[at][2], ...T[at][4] };
if (isPerson(fwd, ctx, classify(fwd, ctx))) { bad++; console.log('WRONG forwarded advert asks for a reply'); }
console.log(bad ? `${bad} wrong` : `${T.length + 1} right`); process.exit(bad ? 1 : 0);
