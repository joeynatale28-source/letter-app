// Verification-code detection, both ways. Run: node tests/codes.mjs
import '../js/codes.js';
const find = globalThis.findCode;
const YES = [
  ['Acme, sentence', 'Your Acme verification code', 'Your verification code is 482913. It expires in 10 minutes. If you didn’t ask for it, ignore this email.', '482913'],
  ['Google', 'Google Verification Code', 'Dear Google User,\nWe received a request to access your Google Account joey@gmail.com through your email address. Your Google verification code is:\n\n739204\n\nIf you did not request this code, it is possible that someone else is trying to access the Google Account.', '739204'],
  ['Code in the subject', '558210 is your Instagram code', 'Hi joey,\nSomeone tried to log in to your Instagram account.\nIf this was you, please use the following code to confirm your identity:\n558210', '558210'],
  ['Apple, spaced', 'Your Apple Account code is: 204 881', 'Your Apple Account Code is: 204 881. Don’t share it with anyone. Use it to sign in.', '204881'],
  ['Digits in separate boxes', 'Your sign-in code', 'Enter this code to sign in:\n 4 \n 0 \n 9 \n 1 \n 7 \n 7 \nThis code expires in 15 minutes.', '409177'],
  ['Slack, dash', 'Slack confirmation code: 7KD-92F', 'Confirm your email address\nYour confirmation code is below. Enter it in your open browser window and we’ll help you get signed in.\n7KD-92F\nIf you didn’t request this email, there’s nothing to worry about.', '7KD-92F'],
  ['Steam Guard', 'Your Steam account: Access from new computer', 'Here is the Steam Guard code you need to login to account joey:\nR7K2D\nThis email was generated because of a login attempt from a computer located in Newark, NJ. If you didn’t request it, do not share it.', 'R7K2D'],
  ['Microsoft', 'Microsoft account security code', 'Please use the following security code for the Microsoft account jo**e@outlook.com.\nSecurity code: 4471902\nIf you don’t recognize the account, click here to remove your email.', '4471902'],
  ['Google prefix', 'Sign in', 'G-482913 is your Google verification code. Don’t share it.', 'G-482913'],
  ['4 digits', 'Your login code', 'Your login code is 4821. It’s valid for 5 minutes.', '4821'],
  ['Bank, with year, price and phone near', 'Your one-time passcode', 'Your one-time passcode is 660154. It expires in 10 minutes.\nQuestions? Call 1-800-935-9935.\n© 2026 Bank of the Coast, New York, NY 10017. Limits up to $5,000.', '660154'],
  ['4 digits that look like a year, said outright', 'Verification code', 'Your verification code is 2026. Do not share it.', '2026'],
  ['A shop’s own sign-in code', 'Shop: your code is 381204', 'Your verification code is 381204. Use it to log in to Shop and check your orders. This code expires in 10 minutes.', '381204'],
  ['Device code', 'Sign in to GitHub', 'Enter the device code below to sign in.\nDevice verification code: WDJB-MJHT\nIt expires in 15 minutes.', 'WDJB-MJHT'],
  ['GeoGuessr layout', 'Your GeoGuessr verification code', 'Your verification code 104772 Enter this code to create your GeoGuessr account, or tap the button below. This code expires in 10 minutes. If you didn\'t request this, you can ignore it.', '104772'],
  ['Roblox layout', 'Roblox 2-Step Verification: someone', 'Do not reply to this email directly. You are receiving this email because 2-Step Verification was required to complete your desired action.\r\n\r\n2-Step Verification Code: 604419\r\n\r\nThis code will expire in 10 minutes.', '604419'],
  ['GitHub layout', '[GitHub] Please verify your device', 'Hey someone! A sign in attempt requires further verification because we did not recognize your device. To complete the sign in, enter the verification code on the unrecognized device.\n\nDevice: Chrome on macOS\nVerification code: 30811942\n\nIf you did not attempt to sign in to your account, your password may be compromised.', '30811942'],
];
const NO = [
  ['B&H order', 'Your B&H Order Confirmation - 1097342215', 'Thank you for your order! Order Number: 1097342215\nItem code: SOA7M4 \nQty 1 $2,498.00\nVerify your shipping address. B&H Photo, 420 9th Ave, New York, NY 10001. Call 800.606.6969. Order code 482913'],
  ['B&H shipped', 'Your B&H order has shipped', 'Order #109734 shipped with FedEx. Tracking number 794612345678. Sign in to your account to track it. Delivery by Dec 28, 2026. Security deposit code none.'],
  ['UPS', 'Your package is out for delivery', 'UPS tracking number 1Z999AA10123456784. Arriving today by 8pm. Delivery code 4821.'],
  ['USPS', 'USPS Expected Delivery', 'Your item 9400 1118 9922 3344 5566 77 will arrive Thursday, December 24, 2026. ZIP 07102.'],
  ['Receipt', 'Your receipt from Apple', 'Order ID: MSD8K2L9P\nDocument No. 482913772\nTotal $9.99. Sign in to manage your subscription. Verification of purchase attached.'],
  ['Promo code', '30% off everything', 'Use code WINTER30 at checkout. Your code: SAVE2026. This code expires in 24 hours. Sign in to shop.'],
  ['One-time promo code', 'Your one-time code inside', 'Your one-time code: 884213 for 20% off. Redeem at checkout. Expires in 24 hours. Log in to use it.'],
  ['Gift card', 'You got a gift card', 'Gift card number 6035 7100 1234 5678, PIN 4821. Redeem at checkout after you log in.'],
  ['Airline', 'Your trip to Lisbon is confirmed', 'Confirmation code NW4H2K · Fri, Jan 9 · Newark (EWR) to Lisbon (LIS) · Seat 14C. Log in to check in.'],
  ['Hotel', 'Reservation confirmed', 'Your confirmation code is HX82KD. Check-in January 9, 2027. Sign in to manage your reservation. Door access code 4821.'],
  ['Newsletter about security', 'The Weekly Brief: passcodes are over', 'Two-factor authentication and verification codes had a rough 2026. 482913 accounts were hit. Read more. In 2025, 5000 people signed in with passkeys.'],
  ['Sign-in alert', '[letter] New sign-in to your account', 'A new device signed in to your account from Newark, NJ 07102 on December 24, 2026 at 10:42 AM. If you didn’t sign in, reset your password. IP 73.112.40.9'],
  ['Password reset link', 'Reset your password', 'Click the link to reset your password. The link expires in 30 minutes. Request 482913. © 2026 Acme'],
  ['Phone numbers', 'Verify your account', 'Call us at (555) 482-9130 or 555-482-9130 to verify your account. If you didn’t request this, ignore it.'],
  ['Two different codes', 'Your codes', 'Your backup verification codes:\n482913\n558210\n660154\nDo not share them. Use one to sign in.'],
  ['Statement', 'Your statement is ready', 'Your December statement for checking ending 4410 is ready. Sign in to verify your balance of $1,204.55.'],
  ['Invoice', 'Invoice 0412 for December', 'Amount due $2,400.00, due January 15. Reference 482913. Log in to pay.'],
  ['Meeting', 'Design sync', 'Join Zoom. Meeting ID: 834 112 9023. Passcode: 482913. Dial 1 646 558 8656.'],
  ['Pull request', 'Fix verification code parsing (#4821)', 'Merged commit 8f3a2c1d into main. The sign-in code path was rewritten in 1204 lines.'],
  ['Person writing', 'Door', 'Hey, the gate code is 4821 and wifi password is swim2026. See you at 6.'],
  ['Shipping with verify wording', 'Verify your delivery', 'Give the driver this delivery PIN: 482913. Do not share it. Your package arrives today.'],
  ['Zoom, on separate lines', 'Design sync', 'Join Zoom Meeting\nMeeting ID: 834 112 9023\nPasscode: 482913'],
  ['Promo code on its own line', 'Verify your email for 20% off', 'Verify your email address. Your promo code is:\nSAVE2026\nThis code expires in 24 hours.'],
  ['Gift card sale', 'Save Now on Last-Minute Gifts', '100% Off Purchase Fees on eGift Card Orders* $100+ with Promo Code VGHURRY26\r\n\r\n*Valid Through 12/25/2026. Sign in to verify your card.'],
  ['Text message with a sale code', 'New text message from (844) 841-2584', 'Trump Store: Use code SMSTMP15 at checkout and save! To respond to this text message, reply to this email or visit Google Voice.'],
  ['Boarding pass', 'American Airlines mobile boarding pass', 'Your boarding pass\r\nConfirmation code: QSM5MI\r\nHere’s how to retrieve and store your boarding pass. Log in to the app.'],
  ['A law, not a code', 'Records request, Virginia Code § 22.1-287', 'Under Virginia Code 2232 I am asking you to verify your records. Case 482913.'],
  ['Order number', 'Order 482913 confirmed', 'Thanks for your order. Order number 482913. Sign in to see it.'],
  ['Team message', 'Numbers for Friday', 'We had 4821 visitors and 482913 page views. Can you verify the chart?'],
  ['Address', 'New place', 'We moved to 48291 Ridge Road, Suite 2100. Log in to update your records.'],
  ['Score', 'Meet results', 'Heat 3: 10482 points. Sign in to see the full verification of times.'],
  ['Ticket', 'Re: your request', 'Your support ticket 482913 is open. Sign in to reply.'],
  ['Prices', 'Price drop', 'Now $1,299. Was $1,499. Model 482913. Sign in to save.'],
];
let bad = 0;
for (const [n, s, b, want] of YES) { const got = find(s, b); if (got !== want) bad++; console.log(got === want ? 'ok  ' : 'FAIL', 'shows', n, '->', got || '(nothing)', got === want ? '' : `(want ${want})`); }
for (const [n, s, b] of NO) { const got = find(s, b); if (got) bad++; console.log(got ? 'FAIL' : 'ok  ', 'hidden', n, got ? '-> ' + got : ''); }
// How long a code lasts.
for (const [text, mins] of [['It expires in 10 minutes.', 10], ['This code is valid for the next 15 mins', 15], ['Code expires after 1 hour', 60], ['Your code will expire in 24 hours.', 1440], ['Do not share this code.', 0], ['Your plan expires in June. Code 482913', 0]]) {
  const got = globalThis.findTtl(text); if (got !== mins) { console.error('ttl', JSON.stringify(text), 'got', got, 'want', mins); bad++; }
}

// What the card says the code is for.
for (const [subject, body, want] of [
  ['Your Acme verification code', 'Use 482913 to sign in.', 'Sign-in code'],
  ['Reset your password', 'Your password reset code is 482913.', 'Password reset code'],
  ['Verify your email', 'Your code is 482913. If you want to change your password, sign in.', 'Email verification code'],
  ['482913 is your code', 'Enter it to finish creating your account.', 'Account sign-up code'],
  ['Your code', 'Your verification code is 482913.', 'Verification code'],
]) { const got = globalThis.findPurpose(subject, body); if (got !== want) { console.error('purpose', subject, 'got', got, 'want', want); bad++; } }

// A preview is one flat line of about 200 characters: the code must not show in it, and other numbers must.
const flat = (x) => x.replace(/\s+/g, ' ').slice(0, 200), bare = (x) => x.replace(/[ -]/g, '');
for (const [n, subject, b, code] of YES) { const m = { subject, snippet: flat(b) }, out = maskCode(m.subject, m) + '|' + maskCode(m.snippet, m); if (bare(out).includes(bare(code))) { console.error('preview shows the code:', n, out); bad++; } }
for (const [n, subject, b] of NO) { const m = { subject, snippet: flat(b) }; if (maskCode(m.subject + m.snippet, m) !== m.subject + m.snippet) { console.error('preview hides a plain number:', n); bad++; } }

console.log(`${YES.length + NO.length - bad}/${YES.length + NO.length} passed`); process.exit(bad ? 1 : 0);
