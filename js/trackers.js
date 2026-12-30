/* Letter — trackers in a message, and which language it is written in. Pure text functions with no page behind them, so
   they can be checked on their own (tests/trackers.mjs) and the iPhone app can run this same file.
     scrub(html)  -> { html, found: [{ name, host }] }   the message with its tracking pictures taken out
     langOf(text) -> { code, name } | null               null for English, and whenever it isn't sure */
(() => {
'use strict';
// Who runs the "was this opened?" address. The first match names it.
const KNOWN = [
  ['SendGrid', /\/wf\/open\b|\/ss\/o\/[^"']+\.gif|sendgrid\.net\/.*open/i],
  ['Amazon SES', /awstrack\.me\/|\/CI0\/|\/I0\/[0-9a-f-]{20,}/],
  ['Klaviyo', /ctrk\.klclick\d*\.com\/o\/|trk\.klclick\d*\.com|k-trk\.com\/ktrack|klaviyomail\.com\/.*open/i],
  ['Mailchimp', /list-manage\d*\.com\/track\/open|mandrillapp\.com\/track\/open/i],
  ['HubSpot', /hubspotlinks\.com\/Cto\/|\/Cto\/|hubspot(?:email)?\.\w+\/__ptq|track\.hubspot\.com/i],
  ['Customer.io', /customeriomail\.com|\/e\/o\/[\w=-]{12,}/i],
  ['Salesforce', /\/open\.aspx\b|exct\.net\/open|\/_ri_\/.*open/i],
  ['SparkPost', /\/q\/[\w-]{10,}~~\//],
  ['Mailgun', /mailgun\.\w+\/o\/|email\.[\w.-]+\/o\/[\w=-]{20,}/i],
  ['Postmark', /pstmrk\.it\/open/i],
  ['Braze', /braze\.\w+\/.*open|\/s\/eo\//i],
  ['Iterable', /links\.iterable\.com|\/e\/v2\/open/i],
  ['Google', /notifications\.googleapis\.com\/email\/t\/|notifications\.google\.com\/g\/img\/|\/gen_204\b|google-analytics\.com\/|doubleclick\.net\//i],
  ['Meta', /facebook\.com\/(?:email_open|tr\b|[\w/]+\.php)/i],
  ['LinkedIn', /linkedin\.com\/emimp\//i],
  ['Discord', /discord\.com\/api\/science/i],
  ['PayPal', /t\.paypal\.com\/ts/i],
  ['Mixpanel', /api\.mixpanel\.com\/track/i],
  ['Superhuman', /superhuman\.com\/.*(?:pixel|read)/i],
  ['Mailtrack', /mailtrack\.io\/trace|mltrk\.io/i],
  ['Yesware', /yesware\.com\/t/i],
  ['Streak', /mailfoogae\.appspot\.com/i],
  ['Litmus', /emltrk\.com/i],
  ['', /\/(?:track|tracking|trk|email|emails|e|t|messages)\/(?:[\w=-]+\/)?open(?:ed|s)?(?:[/.?]|$)|\/open(?:_tracking|-tracking|\.gif|\.php|\.png)|\/track(?:er)?\.(?:gif|png|php)|\/pixel\.(?:gif|png|php)|\/beacon(?:\.gif|\/)|\/trk\?/i],
];
const IMG = /<img\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const attr = (tag, name) => { const m = new RegExp(`[\\s"']${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag); return m ? (m[1] ?? m[2] ?? m[3] ?? '').trim() : null; };
const plain = (u) => u.replace(/&amp;/gi, '&').replace(/&#0*38;/g, '&').replace(/&#x0*26;/gi, '&');
const hostOf = (u) => ((/^(?:https?:)?\/\/([^/?#:]+)/i.exec(u) || [])[1] || '').toLowerCase();
const px = (v) => { const m = /^\s*(\d*\.?\d+)\s*(?:px)?\s*(?:!important)?\s*$/i.exec(v || ''); return m ? +m[1] : null; };
function shape(tag) {
  const st = attr(tag, 'style') || '', css = (k) => (new RegExp(`(?:^|;)\\s*${k}\\s*:\\s*([^;]+)`, 'i').exec(st) || [])[1];
  const w = px(css('width')) ?? px(attr(tag, 'width')), h = px(css('height')) ?? px(attr(tag, 'height'));
  const gone = /display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?\s*(?:;|!|$)|max-height\s*:\s*0/i.test(st) || attr(tag, 'hidden') !== null;
  return { w, h, dot: w !== null && h !== null && w <= 2 && h <= 2, hidden: gone || (w !== null && h !== null ? w <= 2 && h <= 2 : w === 0 || h === 0 || (w !== null && w <= 1) || (h !== null && h <= 1 && w === null)), big: w !== null && h !== null && w > 24 && h > 24 };
}
const SPACER = /(?:spacer|blank|clear|transparent|shim|1x1|dot|empty|S)\.(?:gif|png)$/;
// Something in the address that tells one reader from another: a long mixed run, or a query with a value of its own.
const personal = (u) => {
  const rest = u.replace(/^(?:https?:)?\/\/[^/?#]+/i, ''), [path, query = ''] = rest.split('?');
  if (/=[^&]{6,}/.test(query)) return true;
  if (/\.(?:png|jpe?g|svg|webp)$/i.test(path)) return false;
  return (path.match(/[\w=~-]{16,}/g) || []).some((x) => /\d/.test(x) && /[a-z]/i.test(x));
};
function trackerIn(src, box) {
  const u = plain(src), host = hostOf(u); if (!host) return null;
  const path = u.split(/[?#]/)[0], k = KNOWN.find(([, re]) => re.test(u));
  if (k && !box.big && !(SPACER.test(path) && !personal(u))) return { name: k[0], host };
  // A picture one dot in size with a long number in its address has no other purpose, whatever its file type.
  if (box.hidden && !SPACER.test(path) && (personal(u) || (box.dot && /[0-9]{8,}/.test(path.slice(path.indexOf(host) + host.length))))) return { name: '', host };
  return null;
}
function scrub(html) {
  const s = String(html || ''), found = [];
  if (!/<img|url\(/i.test(s)) return { html: s, found };
  let out = s.replace(IMG, (tag) => { const src = attr(tag, 'src'), t = src && trackerIn(src, shape(tag)); if (!t) return tag; found.push(t); return ''; });
  // The same addresses, asked for as a background picture.
  out = out.replace(/url\(\s*(&quot;|["']?)\s*((?:https?:)?\/\/[^"')\s]+?)\s*\1\s*\)/gi, (all, _q, u) => { const x = plain(u), k = KNOWN.find(([n, re]) => n && re.test(x)); if (!k) return all; found.push({ name: k[0], host: hostOf(x) }); return 'none'; });
  return { html: out, found };
}

// ---------- Which language ----------
const NAMES = { ar: 'Arabic', bg: 'Bulgarian', bn: 'Bengali', cs: 'Czech', da: 'Danish', de: 'German', el: 'Greek', es: 'Spanish', fi: 'Finnish', fr: 'French', he: 'Hebrew', hi: 'Hindi', hr: 'Croatian', hu: 'Hungarian', id: 'Indonesian', it: 'Italian', ja: 'Japanese', kn: 'Kannada', ko: 'Korean', lt: 'Lithuanian', nl: 'Dutch', no: 'Norwegian', pl: 'Polish', pt: 'Portuguese', ro: 'Romanian', ru: 'Russian', sk: 'Slovak', sl: 'Slovenian', sv: 'Swedish', ta: 'Tamil', te: 'Telugu', th: 'Thai', tr: 'Turkish', uk: 'Ukrainian', vi: 'Vietnamese', zh: 'Chinese' };
const SCRIPTS = [['ja', /[\u3040-\u30ff]/g], ['ko', /[\uac00-\ud7af\u1100-\u11ff]/g], ['zh', /[\u4e00-\u9fff]/g], ['ru', /[\u0400-\u04ff]/g], ['el', /[\u0370-\u03ff]/g], ['he', /[\u0590-\u05ff]/g], ['ar', /[\u0600-\u06ff]/g], ['hi', /[\u0900-\u097f]/g], ['bn', /[\u0980-\u09ff]/g], ['ta', /[\u0b80-\u0bff]/g], ['te', /[\u0c00-\u0c7f]/g], ['kn', /[\u0c80-\u0cff]/g], ['th', /[\u0e00-\u0e7f]/g]];
// The small words every sentence needs. Ones that are also English words are left out, or count for English only.
const WORDS = {
  en: 'the and to of you your is for this that with are we on it be have in at will can from our not an if or please has was as by thanks all here now more any up out what how get they but when which about would there their just new like time my so',
  es: 'el la los las de que y en un una por con para su del se no es más este esta tu como pero gracias hola nos si te lo está son al sus ya muy usted',
  fr: 'le la les de des et en un une pour vous votre que est dans sur avec nous ce cette pas du au aux vos par bonjour merci sont ne qui plus je',
  de: 'der die das und ist sie ihr ihre für mit nicht ein eine einen auf von zu den dem im wir sich auch bei wird haben sind ihnen ich es werden oder hallo vielen dank',
  it: 'il lo la gli le di che e un una per con non del della è sono nel questo questa ti si tuo tua al alla grazie ciao come più ai dei',
  pt: 'o os as de que e um uma para com não do da em no na seu sua por você mais ao dos das foi é está obrigado olá são ou se',
  nl: 'de het een en van is je dat voor niet met op zijn te we er uw jouw om bij ook naar maar wij deze dit heeft worden bedankt hallo kunt',
  pl: 'w i na z do nie się że to jest dla o od przez jak po ale twoje jesteś dziękujemy są oraz czy za co ma będzie',
  sv: 'och att det som en på är av för med den till inte om ett har de du din vi från hej tack kan ditt eller',
  da: 'og at det som en på er af for med den til ikke om et har de du din vi fra hej tak kan dit eller blev',
  no: 'og at det som en på er av for med den til ikke om et har de du din vi fra hei takk kan ditt eller ble',
  fi: 'ja on ei se että hän oli ovat mutta tämä kun voit sinun myös kiitos hei sekä tai olet jos nyt',
  cs: 'a je se na že to v s z do pro jsou by ale jako není jste vás váš děkujeme nebo když již při',
  sk: 'a je sa na že to v s z do pre sú by ale ako nie ste vás váš ďakujeme alebo keď už pri',
  sl: 'in je se na da to v s z za so bi ali kot ni ste vas vaš hvala pri ki tudi',
  hr: 'i je se na da to u s za su bi ali kao nije ste vas vaš hvala pri koji ili od',
  ro: 'și în de la cu pe este nu un o pentru care din sau mai vă dumneavoastră mulțumim ce sunt prin',
  hu: 'a az és hogy nem egy is van meg ez de csak vagy már el kell köszönjük önnek ha lesz',
  tr: 've bir bu için ile da de çok daha ne olarak sizin merhaba teşekkürler veya gibi olan değil var',
  vi: 'và của là có cho không với một được các bạn trong này để đã những người khi tôi',
  id: 'dan yang di ini untuk dengan anda tidak dari pada adalah ke akan kami atau juga telah bisa terima kasih',
  lt: 'ir yra į kad su jūsų iš tai ar kaip bet už nuo per ačiū būti',
};
const SETS = Object.fromEntries(Object.entries(WORDS).map(([k, v]) => [k, new Set(v.split(' '))]));
// What someone wrote now, without the older message quoted under it.
const own = (t) => { const i = t.search(/\n\s*(?:On .{5,200}wrote:|-{3,} ?Original Message|>)|-{5,} ?Forwarded message/i); return i > 40 ? t.slice(0, i) : t; };
function langOf(text) {
  const t = own(String(text || '').normalize('NFC')).replace(/https?:\/\/\S+|\S+@\S+/g, ' ').slice(0, 6000);
  const letters = (t.match(/\p{L}/gu) || []).length; if (letters < 12) return null;
  const hit = (code) => ({ code, name: NAMES[code] });
  const counts = SCRIPTS.map(([k, re]) => [k, (t.match(re) || []).length]).sort((x, y) => y[1] - x[1]);
  // Kana beside Chinese characters is Japanese.
  const kana = (counts.find(([k]) => k === 'ja') || [])[1], han = (counts.find(([k]) => k === 'zh') || [])[1];
  if ((kana + han) / letters > 0.3) return hit(kana / (kana + han) > 0.08 ? 'ja' : 'zh');
  if (counts[0][1] / letters > 0.3) return hit(counts[0][0] !== 'ru' ? counts[0][0] : /[іїєґ]/i.test(t) ? 'uk' : /ъ/i.test(t) && !/[ыэё]/i.test(t) ? 'bg' : 'ru');
  if (counts[0][1] / letters > 0.1) return null;
  const words = t.toLowerCase().match(/\p{L}+/gu) || []; if (words.length < 4) return null;
  const score = Object.entries(SETS).map(([k, set]) => [k, words.filter((w) => set.has(w)).length]).sort((x, y) => y[1] - x[1]);
  const en = score.find(([k]) => k === 'en')[1], [best, n] = score[0];
  if (best === 'en' || n < 3 || n / words.length < 0.12 || n < en * 2) return null;
  return hit(best);
}
const out = typeof window !== 'undefined' && window.R ? window.R : globalThis;
out.scrub = scrub; out.langOf = langOf; out.LANGS = NAMES;
})();
