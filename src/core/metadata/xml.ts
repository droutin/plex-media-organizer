export const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>'

export type XmlAttributes = Record<string, string | number>

export interface XmlElement {
  name: string
  attributes?: XmlAttributes
  text?: string
  children?: XmlElement[]
}

const INVALID_XML_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g
const INDENT = '  '
const TEXT_TOKEN_PATTERN = /<!\[CDATA\[([\s\S]*?)\]\]>|&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi
const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
// CDATA, comments and declarations come first so that the markup inside them is not read as elements
const MARKUP_PATTERN = /(<!\[CDATA\[[\s\S]*?\]\]>)|<!--[\s\S]*?-->|<[?!][^>]*>|<(\/?)([\w.:-]+)[^>]*?(\/?)>/g

export function escapeXml(text: string): string {
  return text
    .replace(INVALID_XML_CHARACTERS, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function renderXmlElement(element: XmlElement, indent = 0): string {
  const padding = INDENT.repeat(indent)
  const attributes = Object.entries(element.attributes ?? {})
    .map(([key, value]) => ` ${key}="${escapeXml(String(value))}"`)
    .join('')
  const open = `<${element.name}${attributes}>`
  const close = `</${element.name}>`
  const children = element.children ?? []
  const text = escapeXml(element.text ?? '')
  if (children.length === 0) return `${padding}${open}${text}${close}`
  const inner = children.map((child) => renderXmlElement(child, indent + 1)).join('\n')
  return `${padding}${open}${text}\n${inner}\n${padding}${close}`
}

/** Entities and CDATA sections of element content as plain text. */
export function decodeXmlText(raw: string): string {
  return raw.replace(TEXT_TOKEN_PATTERN, (token, cdata: string | undefined, entity: string | undefined) => {
    if (cdata !== undefined) return cdata
    if (entity === undefined) return token
    const named = NAMED_ENTITIES[entity.toLowerCase()]
    if (named !== undefined) return named
    const codePoint = entity[1] === 'x' || entity[1] === 'X' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1))
    return Number.isSafeInteger(codePoint) && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : token
  })
}

/** The element tree of a well-formed document without its attributes; null when there is no element. */
export function parseXml(xml: string): XmlElement | null {
  const document: XmlElement = { name: '', children: [] }
  const open = [document]
  let textStart = 0
  for (const match of xml.matchAll(MARKUP_PATTERN)) {
    const [markup, cdata, closing, name, selfClosing] = match
    if (cdata !== undefined) continue
    const current = open.at(-1) ?? document
    current.text = (current.text ?? '') + decodeXmlText(xml.slice(textStart, match.index))
    textStart = match.index + markup.length
    if (name === undefined) continue
    if (closing === '/') {
      open.pop()
      continue
    }
    const element: XmlElement = { name, children: [] }
    current.children?.push(element)
    if (selfClosing !== '/') open.push(element)
  }
  return document.children?.[0] ?? null
}
