/**
 * For tests: a browser's DOMParser for the small, well-formed XML files they
 * use. Node has none. Only what lib/transfer asks of a document is here.
 */
class El {
  children: El[] = []
  private text: (string | El)[] = []
  readonly localName: string
  private attrs: Record<string, string>
  constructor(tag: string, attrs: Record<string, string> = {}) {
    this.localName = tag.replace(/^.*:/, '')
    this.attrs = attrs
  }
  get documentElement() {
    return this.children[0]
  }
  get textContent(): string {
    return this.text.map((t) => (typeof t === 'string' ? t : t.textContent)).join('')
  }
  getAttribute(name: string): string | null {
    return this.attrs[name] ?? null
  }
  getElementsByTagNameNS(_: string, name: string): El[] {
    return this.children.flatMap((c) => [...(c.localName === name ? [c] : []), ...c.getElementsByTagNameNS(_, name)])
  }
  getElementsByTagName(name: string): El[] {
    return this.getElementsByTagNameNS('*', name)
  }
  add(x: string | El) {
    this.text.push(x)
    if (x instanceof El) this.children.push(x)
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const plain = (s: string) => s.replace(/&(\w+);/g, (_, e: string) => ENTITIES[e])

export class MiniDomParser {
  parseFromString(xml: string): El {
    const doc = new El('#document')
    const open = [doc]
    const token = /<\?[^]*?\?>|<!--[^]*?-->|<!\[CDATA\[([^]*?)\]\]>|<(\/?)([\w:]+)([^>]*?)(\/?)>|([^<]+)/g
    for (const [, asIs, closing, tag, attrs, alone, text] of xml.matchAll(token)) {
      const here = open[open.length - 1]
      if (asIs !== undefined) here.add(asIs)
      else if (text !== undefined) here.add(plain(text))
      else if (closing) {
        if (open.pop()!.localName !== tag.replace(/^.*:/, '')) return broken()
      } else if (tag) {
        const el = new El(tag, Object.fromEntries([...attrs.matchAll(/([\w:]+)\s*=\s*"([^"]*)"/g)].map((m) => [m[1], plain(m[2])])))
        here.add(el)
        if (!alone) open.push(el)
      }
    }
    return open.length === 1 ? doc : broken()
  }
}

function broken(): El {
  const doc = new El('#document')
  doc.add(new El('parsererror'))
  return doc
}
