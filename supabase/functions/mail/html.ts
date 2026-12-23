// Cleans HTML an assistant wrote (a signature or a message): ordinary formatting only. The output is rebuilt tag by
// tag from an allow list and everything else is escaped, so nothing unexpected can ride along.
const TAGS = /^(a|b|strong|i|em|u|s|strike|br|div|p|span|font|ul|ol|li|img|blockquote|h1|h2|h3|table|tbody|tr|td|hr|sub|sup)$/
const VOID = /^(br|img|hr)$/
const ATTR: Record<string, string[]> = { a: ['href'], img: ['src', 'alt', 'width', 'height'], font: ['size', 'color', 'face'], td: ['colspan', 'rowspan'] }
const STYLE = /^(color|background-color|font-size|font-family|font-weight|font-style|text-decoration|text-decoration-line|text-align|max-width|width|height)$/
const escText = (s: string) => s.replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escAttr = (s: string) => s.replace(/&(?!(amp|lt|gt|quot|#39);)/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const TOKEN = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^\s"'<>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>`=]+))?)*)\s*\/?>/g
const ATTRS = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`=]+)))?/g

export function cleanHtml(input: string): string {
  const src = String(input || '').replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|iframe|object|svg|math|template|title|head)\b[\s\S]*?<\/\1\s*>/gi, '')
  let out = '', last = 0
  const open: string[] = []
  for (const m of src.matchAll(TOKEN)) {
    out += escText(src.slice(last, m.index)); last = m.index! + m[0].length
    const closing = !!m[1], tag = m[2].toLowerCase()
    if (!TAGS.test(tag)) continue
    if (closing) {
      const i = open.lastIndexOf(tag)
      if (i >= 0) while (open.length > i) out += `</${open.pop()}>`
      continue
    }
    let attrs = '', ok = tag !== 'img'
    for (const a of (m[3] || '').matchAll(ATTRS)) {
      const name = a[1].toLowerCase(), value = a[2] ?? a[3] ?? a[4] ?? ''
      if (name === 'style') {
        const style = value.split(';').map((d) => d.split(':')).filter((d) => d.length === 2 && STYLE.test(d[0].trim().toLowerCase()) && !/url|expression|[\\<>&]/i.test(d[1])).map((d) => `${d[0].trim().toLowerCase()}: ${d[1].trim()}`).join('; ')
        if (style) attrs += ` style="${escAttr(style)}"`
        continue
      }
      if (!(ATTR[tag] || []).includes(name)) continue
      if (name === 'href' && !/^(https?:|mailto:|tel:)/i.test(value)) continue
      if (name === 'src') { if (!/^https:\/\//i.test(value)) continue; ok = true }
      attrs += ` ${name}="${escAttr(value)}"`
    }
    if (!ok) continue
    out += `<${tag}${attrs}>`
    if (!VOID.test(tag)) open.push(tag)
  }
  out += escText(src.slice(last))
  while (open.length) out += `</${open.pop()}>`
  return out.trim()
}
