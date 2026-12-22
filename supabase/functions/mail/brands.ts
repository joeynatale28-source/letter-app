// Companies Letter knows by their own domains. Mail from one of these that passes DMARC gets the blue checkmark.
// A domain that only contains a company's name (amazon-help.example) is a lookalike: no logo, no checkmark.
export const OFFICIAL = new Set(`openai.com chatgpt.com anthropic.com claude.ai google.com youtube.com googlemail.com amazon.com amazon.co.uk amazonaws.com audible.com
microsoft.com microsoftonline.com office.com github.com linkedin.com apple.com icloud.com paypal.com venmo.com zellepay.com chase.com bankofamerica.com wellsfargo.com citi.com capitalone.com
americanexpress.com discover.com coinbase.com stripe.com squareup.com square.com cash.app usps.com usps.gov ups.com fedex.com dhl.com irs.gov netflix.com spotify.com disneyplus.com hulu.com
facebook.com facebookmail.com instagram.com meta.com x.com twitter.com tiktok.com snapchat.com pinterest.com reddit.com redditmail.com discord.com slack.com zoom.us dropbox.com notion.so
figma.com adobe.com canva.com vercel.com supabase.com supabase.io cloudflare.com netlify.com docusign.com docusign.net intuit.com turbotax.com uber.com lyft.com doordash.com instacart.com
airbnb.com booking.com expedia.com delta.com united.com aa.com southwest.com jetblue.com walmart.com target.com bestbuy.com ebay.com etsy.com shopify.com nike.com costco.com homedepot.com
verizon.com att.com t-mobile.com xfinity.com comcast.com mlb.com nba.com nfl.com steampowered.com nintendo.com playstation.com xbox.com duolingo.com gumroad.com mobbin.com`.split(/\s+/).filter(Boolean))
export const FREEMAIL_DOMAIN = /^(gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|aol|proton|protonmail|gmx|mail|zoho)\.[a-z.]+$/i
export function orgDomain(d: string) {
  const p = String(d || '').toLowerCase().split('.')
  const n = p.length > 2 && /^(co|com|org|net|gov|ac|edu)$/.test(p[p.length - 2]) && p[p.length - 1].length === 2 ? 3 : 2
  return p.slice(-n).join('.')
}
const NAMES = ['paypal', 'apple', 'amazon', 'microsoft', 'google', 'openai', 'chatgpt', 'netflix', 'chase', 'wellsfargo', 'docusign', 'fedex', 'usps', 'coinbase', 'venmo', 'zelle', 'instagram', 'facebook']
export function lookalike(domain: string) {
  const org = orgDomain(domain)
  if (OFFICIAL.has(org)) return false
  const parts = org.split('.')[0].replace(/1/g, 'l').replace(/0/g, 'o').split('-')
  return NAMES.some((n) => parts.includes(n) || parts.join('') === n || parts.some((x) => x.startsWith(n) && /(secure|support|help|login|account|alert|verify|pay|mail)/.test(x)))
}
