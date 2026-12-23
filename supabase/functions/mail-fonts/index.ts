// The Google Fonts family list for Letter's font picker. The Developer API key stays here (GOOGLE_FONTS_API_KEY);
// the browser only ever gets names, categories and which weights exist. Signed-in users only. The list is large and
// rarely changes, so it is kept in memory for a day and the browser keeps its own copy for a week.
import { createClient } from 'npm:@supabase/supabase-js@2'

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, apikey, content-type', 'access-control-allow-methods': 'GET, POST, OPTIONS' }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json' } })
const CATS = ['sans-serif', 'serif', 'display', 'handwriting', 'monospace']
let cache: { at: number; fonts: unknown[] } | null = null

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })
  if (req.method !== 'POST' && req.method !== 'GET') return json({ error: 'method' }, 405)
  // GET is a health check anyone may call: whether the list loads and how many families, nothing else.
  const check = req.method === 'GET'
  if (!check) {
    const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
    const { data, error } = await db.auth.getUser(token)
    if (error || !data?.user) return json({ error: 'auth', message: 'Sign in again to load fonts.' }, 401)
  }
  const reply = (fonts: unknown[]) => json(check ? { ok: true, families: fonts.length } : { fonts })
  const key = Deno.env.get('GOOGLE_FONTS_API_KEY')
  if (!key) return json({ setup: true, missing: 'GOOGLE_FONTS_API_KEY' })
  if (cache && Date.now() - cache.at < 86_400_000) return reply(cache.fonts)
  try {
    const r = await fetch(`https://www.googleapis.com/webfonts/v1/webfonts?sort=popularity&key=${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(15_000) })
    // Google's error text can repeat the request, so only the status goes out.
    if (!r.ok) return json({ setup: true, missing: 'GOOGLE_FONTS_API_KEY', refused: r.status })
    const body = await r.json()
    // [name, category, flags (1 regular, 2 bold, 4 italic, 8 bold italic), first weight]
    const fonts = (body.items || []).map((f: any) => {
      const v: string[] = f.variants || []
      const flags = (v.includes('regular') ? 1 : 0) | (v.includes('700') ? 2 : 0) | (v.includes('italic') ? 4 : 0) | (v.includes('700italic') ? 8 : 0)
      return [f.family, Math.max(0, CATS.indexOf(f.category)), flags, parseInt(v[0], 10) || 400]
    })
    cache = { at: Date.now(), fonts }
    return reply(fonts)
  } catch {
    return json({ error: 'unreachable', message: 'Couldn’t reach Google Fonts. Try again in a moment.' }, 502)
  }
})
