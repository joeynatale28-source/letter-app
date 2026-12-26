/* Letter — Proton. The free plan can't connect to any other mail app (no IMAP, no forwarding), and Letter says so.
   Paid plans have two ways in: Proton Mail Bridge with Letter's connector on your Mac (connector/bridge.ts), or
   forwarding to a Gmail or Outlook account that is already in Letter. */
(() => {
const R = window.R;
const { S, esc, ic, openDialog, toast } = R;
const PROTON = /@(proton\.me|protonmail\.com|protonmail\.ch|pm\.me)$/i;
const CMD = 'brew install deno\ndeno run --allow-net --allow-env --allow-read --allow-write --unsafely-ignore-certificate-errors=127.0.0.1 https://raw.githubusercontent.com/joeynatale28-source/letter-app/main/connector/bridge.ts';

R.isBridge = (a) => !!(a && a.provider === 'imap' && a.server && a.server.bridge);
// 'none' until the Mac has ever spoken; 'ok' only while it is speaking now.
R.bridgeState = (a) => {
  const b = a.server.bridge;
  return !b.seen_at ? 'none' : b.state === 'ok' && Date.now() - Date.parse(b.seen_at) < 300_000 ? 'ok' : 'off';
};
R.bridgeLine = (a) => ({ none: 'Not configured', ok: 'Connected', off: 'Bridge offline' })[R.bridgeState(a)];
R.bridgeProblem = (a) => {
  const s = R.bridgeState(a), b = a.server.bridge;
  return s === 'ok' ? '' : s === 'none' ? 'Proton Bridge isn’t set up on your Mac yet'
    : `Bridge offline${b.detail ? ': ' + b.detail : ''}. Last heard from ${R.fmtAgo(b.seen_at)}`;
};

// A message that reached a Gmail or Outlook account by being forwarded from Proton: addressed to a Proton address
// (or one you named here), not to the account it arrived in. Returns that address.
R.protonSeen = new Map();   // message id -> address, for the note in compose
R.protonVia = (m) => {
  const a = S.accounts.find((x) => x.id === m.account_id);
  if (!a || R.isBridge(a) || m.folder === 'sent' || m.folder === 'drafts' || PROTON.test(a.email)) return '';
  const to = [...(m.to_addrs || []), ...(m.cc_addrs || [])].map((x) => String((x && x.email) || '').toLowerCase());
  const mine = (S.cfg.protonAddresses || []).map((x) => String(x).toLowerCase());
  const hit = to.includes(a.email.toLowerCase()) ? '' : to.find((e) => mine.includes(e)) || (mine.length ? '' : to.find((e) => PROTON.test(e))) || '';
  if (hit && m.id) R.protonSeen.set(m.id, hit);
  return hit;
};
async function saveForwarded(list) {
  S.cfg = { ...S.cfg, protonAddresses: list };
  R.saveLocal();
  await R.saveSettingsRow(S.cfg, 'protonAddresses');
  R.paintMail && R.paintMail();
}

function showCode(email, code) {
  openDialog({ title: 'Set up Bridge on your Mac', cls: 'connect-dlg proton-dlg',
    body: `<ol class="steps">
      <li><span class="num">1</span><div>Install <a href="https://proton.me/mail/bridge" target="_blank" rel="noopener noreferrer">Proton Mail Bridge</a>, sign in as ${esc(email)} and leave it running.</div></li>
      <li><span class="num">2</span><div>In Terminal, run these two lines. It asks for this pairing code, shown only now:<pre class="code-box" id="pt-code">${esc(code)}</pre><button type="button" class="btn sm outline" data-copy="pt-code">${ic('copy', 'sm')}Copy code</button><pre class="code-box" id="pt-cmd">${esc(CMD)}</pre><button type="button" class="btn sm outline" data-copy="pt-cmd">${ic('copy', 'sm')}Copy commands</button></div></li>
      <li><span class="num">3</span><div>Answer its questions from Bridge’s “Mailbox details”. Use the Bridge password, not your Proton password. It stays on your Mac.</div></li></ol>
      <p class="dlg-note">Letter shows Connected only once your Mac has actually reached it.</p>`,
    foot: '<button class="btn primary" data-cancel>Done</button>',
    onMount: (d) => { d.querySelectorAll('[data-copy]').forEach((b) => { b.onclick = () => navigator.clipboard.writeText(d.querySelector('#' + b.dataset.copy).textContent).then(() => toast('Copied'), () => toast('Couldn’t copy. Select the text instead.')); }); } });
}
R.protonPair = async (email, name, before) => {
  const r = await R.mailApi('bridge_pair', { email, name });
  if (before) before();
  await R.reloadAccounts(); R.renderSide();
  setTimeout(() => showCode(email, r.code), 180);
};

R.protonDialog = (typed = '') => {
  const saved = (S.cfg.protonAddresses || []).join(', ');
  openDialog({ title: 'Add Proton', cls: 'connect-dlg proton-dlg',
    body: `<p class="dlg-lede"><b>Proton’s free plan can’t connect.</b> It has no IMAP and no forwarding, so no other mail app can read it. With a paid Proton plan there are two ways in.</p>
      <div class="of-sv"><b>Proton Mail Bridge on your Mac</b><p class="dlg-note">Needs Mail Plus or higher. Mail syncs while your Mac is on and awake.</p>
        <div class="of"><label for="pt-email">Proton address</label><input class="inp" id="pt-email" type="email" value="${esc(typed)}" placeholder="name@proton.me" autocapitalize="off" spellcheck="false" maxlength="300"></div>
        <button type="button" class="btn sm primary" data-pair>Set up Bridge</button></div>
      <div class="of-sv"><b>Forwarding to Gmail or Outlook</b><p class="dlg-note">In Proton’s settings, turn on auto-forwarding to an account that is in Letter. Letter marks that mail “Proton”. Replies are sent from the account that received it, not from your Proton address.</p>
        <div class="of"><label for="pt-fwd">Your Proton addresses (only needed for your own domain)</label><input class="inp" id="pt-fwd" value="${esc(saved)}" placeholder="name@proton.me" autocapitalize="off" spellcheck="false" maxlength="600"></div>
        <button type="button" class="btn sm outline" data-fwd>Save</button></div>
      <p class="err" role="alert" hidden></p>`,
    foot: '<button class="btn ghost" data-cancel>Close</button>',
    onMount: (d, close) => {
      const err = d.querySelector('.err'), show = (m) => { err.textContent = m; err.hidden = !m; };
      d.querySelector('[data-pair]').onclick = async (e) => {
        const email = d.querySelector('#pt-email').value.trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return show('Enter your Proton address, like name@proton.me.');
        e.target.disabled = true; show('');
        try { await R.protonPair(email, S.me.name, close); }
        catch (x) { e.target.disabled = false; show(R.errMsg(x)); }
      };
      d.querySelector('[data-fwd]').onclick = async () => {
        const list = d.querySelector('#pt-fwd').value.split(/[\s,;]+/).map((x) => x.toLowerCase()).filter((x) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x)).slice(0, 10);
        try { await saveForwarded(list); show(''); toast(list.length ? 'Saved' : 'Cleared'); } catch (x) { show(R.errMsg(x)); }
      };
    } });
};
})();
