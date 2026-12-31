/* Letter — finding a verification code in a message. One pure function, so it can be checked on its own (tests/codes.mjs).
   A wrong banner is worse than a missing one: every sign has to agree, and anything unsure returns ''.
     1. the message says it is about signing in or verifying, and
     2. something shaped like a code sits exactly where that wording puts it, and
     3. nothing around it says order, tracking, booking, discount, price, phone, date… */
(() => {
'use strict';
// "verification code", "one-time passcode", "sign-in code"…: names that only a sign-in code goes by.
const NAME = '(?:(?:verification|verify|security|authentication|authenticator|authorization|log[- ]?in|sign[- ]?in|sign[- ]?up|2fa|mfa|otp|two[- ](?:factor|step)(?: (?:authentication|verification))?|2[- ]step(?: verification)?|one[- ]time|single[- ]use|temporary|device|account|identity|email)(?: (?:verification|security|authentication|login|sign[- ]in|access))? (?:pass)?(?:code|pin|password|number)|passcode|otp(?: code)?)';
const named = new RegExp(`\\b${NAME}\\b`, 'i');
// Weaker names ("your code", "confirmation code", "access code") count only when the message is plainly about signing in.
const LOOSE = '(?:(?:confirmation|access|activation|unique|\\d-digit|(?:four|six|eight)-digit)? ?(?:code|pin))';
const ABOUT = /\b(?:sign(?:ing)?[- ]?in(?:to)?|log(?:ging)?[- ]?in(?:to)?|verify(?:ing)? (?:your|the|this|that|it)\b|verification|two[- ](?:factor|step)|2[- ]step|authenticat\w+|one[- ]time|passcode|reset(?:ting)? your password|password reset|new device|confirm (?:your|it[’']s) (?:identity|email|account|you)|finish (?:signing|creating|setting) (?:up|your)|create your account)\b/i;
// Said by almost every real code email, and by few others.
const PROOF = /\b(?:(?:code|it|this|pin|password)\b[^.\n]{0,30}\b(?:expires?|valid|good) (?:in|for|within|after)|expires? (?:in|after) \d+ ?(?:min|hour|sec)|valid for (?:the next )?\d+ ?(?:min|hour|sec)|(?:don[’']?t|do not|never) share|(?:didn[’']?t|did not|weren[’']?t|haven[’']?t) (?:request|ask|try|make|attempt|sign|log|you)|(?:enter|use|type|copy|paste) (?:it|(?:this|the|your|that)(?: \S+){0,3} (?:code|pin|password|passcode)))\b/i;
// Words that make a nearby number something else.
const OTHER = /\b(?:orders?|tracking|track|shipments?|shipping|shipped|parcel|package|deliver\w*|invoice|receipt|statement|booking|reservation|itinerary|flight|record locator|confirmation (?:number|no)|reference|ref|case|ticket|member(?:ship)?|customer|promo(?:tion(?:al)?)?|coupon|discount|voucher|gift ?cards?|redeem|referral|checkout|off|save|sale|deals?|sku|item|model|serial|zip|postal|area code|dress code|source code|qr code|country code|total|amount|balance|price|ending in|phone|call|tel|fax|text us|gate|door|meeting id|dial)\b/i;
const ELSEWHERE = /\b(?:meeting id|join (?:the |this )?(?:zoom|meeting|webinar)|(?:order|tracking|invoice|booking|reservation) (?:number|no\.?|id|code|confirmation)\b|order (?:#|total)|shipped with|out for delivery)/i;
// Numbers that are never a code, blanked out before looking.
const NOISE = [
  /\bhttps?:\/\/\S+|\bwww\.\S+/gi, /\S+@\S+\.\S+/g,
  /[$€£¥]\s?\d[\d,]*(?:\.\d+)?|\b\d[\d,]*(?:\.\d+)?\s?(?:usd|eur|gbp|dollars?)\b/gi, /\b\d+(?:\.\d+)?\s?%/g,
  /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?\b/gi, /\b\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?,?(?:\s+\d{4})?\b/gi,
  /\b\d{1,4}[/.]\d{1,2}[/.]\d{2,4}\b|\b\d{4}-\d{2}-\d{2}\b/g, /\b\d{1,2}:\d{2}(?::\d{2})?(?:\s?[ap]\.?m\.?)?/gi,
  /(?:\+\d{1,3}[ .-]?)?\(\d{3}\)[ .-]?\d{3}[ .-]?\d{4}|(?<![\w-])(?:\+?\d{1,3}[ .-])?\d{3}[ .-]\d{3}[ .-]\d{4}\b/g, /\b1-8\d\d-[\w-]+/gi,
  /\b[A-Z]{2}[ ,]+\d{5}(?:-\d{4})?\b/g, /(?:©|\(c\)|copyright)\s*\d{4}(?:\s*[-–]\s*\d{4})?/gi, /#\s?[A-Z0-9-]+/gi, /\b\d{9,}\b/g,
];
const YEAR = /^(?:19|20)\d\d$/;
// 482913 · 482 913 · 482-913 · G-482913 · R7K2D · WDJB-MJHT
const TOKEN = '(?:[A-Z]{1,3}-\\d{4,8}|\\d{3,4}[ -]\\d{3,4}|\\d{4,8}|(?=[A-Z0-9]*\\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{5,8}|[A-Z0-9]{3,4}-[A-Z0-9]{3,4})';
const EDGE_L = '(?<![\\w$€£#/.,:+-])', EDGE_R = '(?![\\w%/:+-]|[.,]\\d)';
const clean = (t) => t.replace(/^(\d{3,4}) (\d{3,4})$/, '$1$2');
const lineOf = (s, i) => s.slice(s.lastIndexOf('\n', i - 1) + 1, i);

function findCode(subject, body) {
  // Invisible padding out, odd spaces to plain ones, digits set in separate boxes joined up.
  let text = `${subject || ''}\n${body || ''}`.replace(/&(?:zwnj|zwj|shy);|&#(?:8203|847|173);|[\u00AD\u034F\u061C\u200B-\u200F\u2060-\u2064\uFEFF]/g, '').replace(/&nbsp;|&#160;|[^\S\n]/g, ' ')
    .replace(/(^|\n)[ ]*((?:\d\s+){3,7}\d)[ ]*(?=\n|$)/g, (m, a, d) => a + d.replace(/\s+/g, ''))
    .replace(/[*_`“”"]/g, '').replace(/ +/g, ' ').slice(0, 20000);
  if (!ABOUT.test(text) && !named.test(text)) return '';
  for (const re of NOISE) text = text.replace(re, (m) => '\u25a0'.repeat(Math.min(m.length, 3)));
  // A meeting's passcode, or anything with an order or tracking number of its own, is not a sign-in email.
  if (ELSEWHERE.test(text)) return '';
  const strong = named.test(text), about = ABOUT.test(text), proof = PROOF.test(text);
  if (!strong && !(about && proof)) return '';
  const names = strong ? `(?:${NAME}|${LOOSE})` : LOOSE;
  const found = new Map();
  const add = (raw, at, len, direct, from = at) => {
    const code = clean(raw.trim());
    // A year or a plain word is only a code when the sentence says so outright.
    if (YEAR.test(code) && !direct) return;
    const near = (lineOf(text, from) + text.slice(from, at)).slice(-100) + ' ' + text.slice(at + len).split('\n')[0].slice(0, 50);
    if (OTHER.test(near)) return;
    found.set(code, (found.get(code) || 0) + (direct ? 2 : 1));
  };
  const each = (src, flags, fn) => { const re = new RegExp(src, flags); let m; while ((m = re.exec(text))) { fn(m); if (!m[0]) re.lastIndex++; } };
  // "Your verification code is 482913" · "Sign-in code: 482 913" · "Your code to sign in to Acme is\n482913"
  each(`\\b${names}\\b(?: (?:for|to)\\b[^.:\\n\\u25a0\\d]{1,60}?)?\\s*(?:is|:|=|–|—|-)?\\s*:?\\s*${EDGE_L}(${TOKEN})${EDGE_R}`, 'gid', (m) => { if (tokenOk(m[1])) add(m[1], m.indices[1][0], m[1].length, true, m.index); });
  // "482913 is your Acme verification code"
  each(`${EDGE_L}(${TOKEN})${EDGE_R}\\s*(?:is|:|–|—|-)\\s*(?:your|the)\\b[^.\\n\\u25a0\\d]{0,40}?${names}\\b`, 'gi', (m) => { if (tokenOk(m[1])) add(m[1], m.index, m[1].length, true); });
  // "Enter 482913 to sign in"
  each(`\\b(?:enter|use|type)(?: (?:the )?(?:code|pin))?:? ${EDGE_L}(${TOKEN})${EDGE_R} (?:to|when|on|in)\\b[^.\\n]{0,30}\\b(?:sign|log|verify|confirm|finish|continue|authenticate|reset)`, 'gid', (m) => { if (tokenOk(m[1])) add(m[1], m.indices[1][0], m[1].length, true); });
  // Alone on its own line, soon after the wording that introduces it: how most of these emails are laid out
  if (proof || named.test(String(subject || ''))) {
    const nameRe = new RegExp(`\\b${names}\\b`, 'gi'), spots = []; let n; while ((n = nameRe.exec(text))) spots.push(n.index + n[0].length);
    each(`(?:^|\\n) *(${TOKEN}) *(?=\\n|$)`, 'gd', (m) => {
      const at = m.indices[1][0], before = spots.filter((i) => i <= at && at - i < 420), after = spots.filter((i) => i > at && i - at < 160);
      if (!before.length && !after.length) return;
      // What introduces it: the nearest line above with words in it
      const above = text.slice(0, at).split('\n').map((x) => x.trim()).filter((x) => /[a-z]{2}/i.test(x)).pop() || '';
      if (!OTHER.test(above.slice(-90))) add(m[1], at, m[1].length, false);
    });
  }
  // Two different answers are no answer.
  if (!found.size) return '';
  const best = [...found].sort((a, b) => b[1] - a[1]);
  if (best.length > 1 && best[1][1] >= 2 || (best.length > 1 && best[0][1] < 2)) return '';
  return best[0][0];
}
// The patterns above ignore case for the words around a code; the code itself is digits or capitals.
function tokenOk(t) { return /\d/.test(t) ? !/[a-z]/.test(t) : /^[A-Z]{4}-[A-Z]{4}$/.test(t); }
// The code in a message, for hiding it in a preview. A preview is one flat line, so a code that stood on its own line is
// looked for with its line breaks put back.
const SPLIT = /(^|\s)((?:[A-Z]{1,3}-)?\d{4,8}|\d{3,4}[ -]\d{3,4}|(?=[A-Z0-9-]*\d)[A-Z0-9]{3,8}(?:-[A-Z0-9]{3,4})?|[A-Z]{4}-[A-Z]{4}|(?:\d ){3,7}\d)(?=\s|$)/g;
const PROMO = /\b(?:promo\w*|coupon|discount|voucher|redeem|checkout)\b|% off/i;
const KEPT = new Map();
const spaced = (code) => new RegExp('(?<![A-Za-z0-9])' + [...code.replace(/[^A-Za-z0-9]/g, '')].join('[ -]?') + '(?![A-Za-z0-9])', 'g');
function codeIn(subject, snippet) {
  const k = (subject || '') + '\n' + (snippet || ''); if (KEPT.has(k)) return KEPT.get(k);
  const s = String(snippet || ''), sub = String(subject || '');
  let code = findCode(sub, s);
  if (!code && !PROMO.test(`${sub} ${s}`)) code = findCode(sub, s.replace(/([.!?]) (?=[A-Z©])/g, '$1\n'));
  if (!code && !PROMO.test(`${sub} ${s}`)) {
    const c = findCode(sub, s.replace(SPLIT, '$1\n$2\n')) || findCode(sub.replace(SPLIT, '$1\n$2\n'), '');
    const flat = `${sub} ${s}`, i = c ? flat.search(spaced(c)) : -1;
    if (i >= 0 && PROOF.test(flat) && !OTHER.test(sub) && !OTHER.test(flat.slice(Math.max(0, i - 60), i) + ' ' + flat.slice(i + c.length, i + c.length + 25))) code = c;
  }
  if (KEPT.size > 4000) KEPT.clear(); KEPT.set(k, code); return code;
}
// The same text with that code as dots. Every other number stays.
function maskCode(text, m) {
  const code = codeIn(m.subject, m.snippet); if (!code) return String(text || '');
  return String(text || '').replace(spaced(code), (x) => '•'.repeat(x.replace(/[ -]/g, '').length));
}
// How long the message says its code lasts, in minutes. 0 when it doesn't say.
function findTtl(text) {
  const t = String(text || '').replace(/[*_`]/g, '').replace(/\s+/g, ' ');
  const m = /\b(?:expires?|expiring|valid|good|active|usable)\b[^.\n\d]{0,25}?\b(?:in|for|after|within)\b(?: the)?(?: next)? (\d{1,3}|one|two|five|ten|fifteen|thirty) ?(minutes?|mins?|hours?|hrs?|days?|seconds?)\b/i.exec(t)
    || /\b(\d{1,3}) ?-?(minute|hour)s? (?:expiry|expiration|time limit)\b/i.exec(t);
  if (!m) return 0;
  const n = +m[1] || { one: 1, two: 2, five: 5, ten: 10, fifteen: 15, thirty: 30 }[m[1].toLowerCase()];
  const u = m[2][0].toLowerCase();
  return u === 'h' ? n * 60 : u === 'd' ? n * 1440 : u === 's' ? Math.ceil(n / 60) : n;
}
// What the code is for, in the card's words. Only asked once a code has been found.
function findPurpose(subject, body) {
  const text = `${subject || ''}\n${body || ''}`.replace(/\s+/g, ' ').slice(0, 4000);
  const kinds = [
    [/\b(?:reset(?:ting)?|forgot(?:ten)?|change) (?:your |the )?password\b|\bpassword (?:reset|change|recovery)\b/i, 'Password reset code'],
    [/\b(?:sign(?:ing)?[- ]?up|creat(?:e|ing) (?:your |an )?account|finish (?:creating|setting up|signing up)|complete (?:your )?registration)\b/i, 'Account sign-up code'],
    [/\b(?:sign(?:ing)?[- ]?in|log(?:ging)?[- ]?in|login|two[- ](?:factor|step)|2[- ]step|2fa|new device)\b/i, 'Sign-in code'],
    [/\b(?:verify|confirm)(?:ing)? (?:your |this |the )?(?:new )?e-?mail\b|\bemail verification\b/i, 'Email verification code'],
  ];
  const at = (s) => { const k = kinds.find(([re]) => re.test(s)); return k && k[1]; };
  // The subject says it best; the body's small print often mentions passwords and sign-in in passing.
  return at(String(subject || '')) || at(text) || 'Verification code';
}
const out = typeof window !== 'undefined' ? window.R : globalThis;
out.findCode = findCode; out.codeIn = codeIn; out.maskCode = maskCode; out.findTtl = findTtl; out.findPurpose = findPurpose;
})();
