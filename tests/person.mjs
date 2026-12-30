// Who counts as a person for Needs Reply. Run: node --experimental-strip-types tests/person.mjs
import { isPerson, classify } from '../supabase/functions/mail/classify.ts';
const own = new Set(['me@gmail.com']), wroteTo = new Set(['kia@plaid.com', 'desk-ccm@mail.example.com', 'lee@acme.com']);
const T = [
  ['dana@gmail.com', 'Dana Lopez', 'Fwd: tickets', 1], ['kia@plaid.com', 'Kia', 'Production access', 1], ['dana.lopez@acme.com', 'Dana Lopez', 'Lunch?', 1], ['dana@acme.com', 'Dana from Acme', 'Hi', 1],
  ['lee@acme.com', 'Lee', 'Re: your order', 1],
  ['me@gmail.com', 'Me', 'note', 0], ['noreply@email.apple.com', 'Apple', 'Ask to Buy', 0], ['support@rockstargames.com', 'Rockstar Support', 'Re: ticket', 0], ['joe@muse.ai', 'Muse Assistant', 'Report', 0],
  ['desk-ccm@mail.example.com', 'Client Case Management Service Desk', 'Perfetti case', 0], ['info@acme.com', 'Acme', 'Hello', 0], ['dana@gmail.com', 'Dana Lopez', 'Hi', 0, { list_unsub: '<x>' }],
  ['dana@gmail.com', 'Dana Lopez', 'Automatic reply: Hi', 0], ['calendar-notification@google.com', 'Dana Lopez', 'Invitation', 0], ['acme@acme.com', 'Acme', 'Hello', 0], ['messages-noreply@linkedin.com', 'Dana Lopez', 'Hi', 0],
  ['kia@plaid.com', 'Kia', 'Your invoice is ready', 0], ['dana@gmail.com', 'Dana Lopez', 'Hi', 0, {}, true],
];
let bad = 0;
for (const [from_email, from_name, subject, want, extra = {}, risky] of T) {
  const m = { from_email, from_name, subject, ...extra }, got = isPerson(m, { own, wroteTo }, classify(m, { own, wroteTo }), !!risky);
  if (got !== !!want) { bad++; console.log('WRONG', from_email, subject, got); }
}
console.log(bad ? `${bad} wrong` : `${T.length} right`); process.exit(bad ? 1 : 0);
