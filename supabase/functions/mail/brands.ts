// Companies Letter knows by their own domains. Mail from one of these that passes DMARC gets the blue checkmark.
// A domain that only contains a company's name (amazon-help.example) is a lookalike: no logo, no checkmark.
export const OFFICIAL = new Set(`openai.com chatgpt.com anthropic.com claude.ai google.com youtube.com googlemail.com amazon.com amazon.co.uk amazonaws.com audible.com
microsoft.com microsoftonline.com office.com github.com linkedin.com apple.com icloud.com paypal.com venmo.com zellepay.com chase.com bankofamerica.com wellsfargo.com citi.com capitalone.com
americanexpress.com discover.com coinbase.com stripe.com squareup.com square.com cash.app usps.com usps.gov ups.com fedex.com dhl.com irs.gov netflix.com spotify.com disneyplus.com hulu.com
facebook.com facebookmail.com instagram.com meta.com x.com twitter.com tiktok.com snapchat.com pinterest.com reddit.com redditmail.com discord.com slack.com zoom.us dropbox.com notion.so
figma.com adobe.com canva.com vercel.com supabase.com supabase.io cloudflare.com netlify.com docusign.com docusign.net intuit.com turbotax.com uber.com lyft.com doordash.com instacart.com
airbnb.com booking.com expedia.com delta.com united.com aa.com southwest.com jetblue.com walmart.com target.com bestbuy.com ebay.com etsy.com shopify.com nike.com costco.com homedepot.com
verizon.com att.com t-mobile.com xfinity.com comcast.com mlb.com nba.com nfl.com steampowered.com nintendo.com playstation.com xbox.com duolingo.com gumroad.com mobbin.com
claude.com rockstargames.com namecheap.com shutterfly.com worldaquatics.com shop-worldaquatics.com dental-monitoring.com vanillagift.com trumpstore.com poweroutage.us betterstack.com
particle.news amazfit.com amie.so canopy.us jeep.com voiceos.com guinnessworldrecords.com youversion.com cannondale.com uptimerobot.com perplexity.ai grok.com mlbemail.com metamail.com
umusic-online.com documentation.ai patreon.com resend.com posthog.com tomtom.com mintlify.com roblox.com link.com swappa.com babbel.com`.split(/\s+/).filter(Boolean))
export const FREEMAIL_DOMAIN = /^(gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|aol|proton|protonmail|gmx|mail|zoho)\.(com|net|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/i
export function orgDomain(d: string) {
  const p = String(d || '').toLowerCase().split('.')
  // Public school systems: henrico.k12.va.us, not va.us.
  if (p.length > 3 && p[p.length - 1] === 'us' && p[p.length - 3] === 'k12') return p.slice(-4).join('.')
  const n = p.length > 2 && /^(co|com|org|net|gov|ac|edu)$/.test(p[p.length - 2]) && p[p.length - 1].length === 2 ? 3 : 2
  return p.slice(-n).join('.')
}
const NAMES = ['paypal', 'apple', 'amazon', 'microsoft', 'google', 'openai', 'chatgpt', 'netflix', 'chase', 'wellsfargo', 'docusign', 'fedex', 'usps', 'coinbase', 'venmo', 'zelle', 'instagram', 'facebook',
  'playstation', 'rockstargames', 'anthropic', 'claude', 'github', 'supabase', 'namecheap', 'doordash', 'shutterfly', 'worldaquatics']
export function lookalike(domain: string) {
  const org = orgDomain(domain)
  if (OFFICIAL.has(org)) return false
  const parts = org.split('.')[0].replace(/1/g, 'l').replace(/0/g, 'o').split('-')
  return NAMES.some((n) => parts.includes(n) || parts.join('') === n || parts.some((x) => x.startsWith(n) && /(secure|support|help|login|account|alert|verify|pay|mail)/.test(x)))
}

// Sending addresses that belong to one known shop on a shared service. The service signs the mail and assigns the number,
// so a pass for it names that shop: here, World Aquatics' store on Shopify.
export const SHOP_SENDERS: Record<string, string> = { 'store+79488909564@t.shopifyemail.com': 'shop-worldaquatics.com' }
// Names that are claimed by impostors, and the domains that may use them.
export const CLAIMS: [string, string[]][] = [
  ['playstation', ['playstation.com', 'sony.com']], ['rockstar games', ['rockstargames.com']], ['claude', ['claude.com', 'claude.ai', 'anthropic.com']], ['anthropic', ['anthropic.com', 'claude.com']],
  ['openai', ['openai.com', 'chatgpt.com']], ['chatgpt', ['openai.com', 'chatgpt.com']], ['github', ['github.com']], ['supabase', ['supabase.com', 'supabase.io']], ['namecheap', ['namecheap.com']],
  ['doordash', ['doordash.com']], ['shutterfly', ['shutterfly.com']], ['world aquatics', ['worldaquatics.com', 'shop-worldaquatics.com']],
]
