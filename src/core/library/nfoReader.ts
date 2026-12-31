import { readFile } from 'node:fs/promises'
import { isPlexmoNfoContent } from '../metadata/kodiNfo.ts'
import { yearFromDate } from '../metadata/mediaMetadata.ts'
import { decodeXmlText } from '../metadata/xml.ts'
import { hasErrorCode } from '../paths.ts'
import type { NfoIds, NfoState } from './libraryTypes.ts'

const KODI_ROOT_PATTERN = /<(movie|tvshow|episodedetails)[\s>/]/
const IMDB_ID_PATTERN = /^tt\d+$/
const NOT_KODI_REASON = 'Nie je to Kodi .nfo (chýba <movie>, <tvshow> alebo <episodedetails>).'

export function parseNfoContent(content: string): NfoState {
  if (!KODI_ROOT_PATTERN.test(content)) return { kind: 'unreadable', reason: NOT_KODI_REASON }
  return {
    kind: 'read',
    own: isPlexmoNfoContent(content),
    title: element(content, 'title'),
    year: yearOf(content),
    plot: element(content, 'plot'),
    ids: idsOf(content),
  }
}

export async function readNfo(path: string): Promise<NfoState> {
  let bytes: Buffer
  try {
    bytes = await readFile(path)
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return { kind: 'missing' }
    return { kind: 'unreadable', reason: `Súbor sa nepodarilo prečítať: ${String(error)}` }
  }
  if (bytes.includes(0)) return { kind: 'unreadable', reason: 'Súbor nie je textový (obsahuje NUL bajty).' }
  try {
    return parseNfoContent(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return { kind: 'unreadable', reason: 'Súbor nie je platné UTF-8 text.' }
  }
}

function element(content: string, name: string): string | null {
  return elements(content, name)[0]?.value ?? null
}

function elements(content: string, name: string): Array<{ attributes: string; value: string }> {
  const pattern = new RegExp(`<${name}(\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'gi')
  return [...content.matchAll(pattern)].flatMap((match) => {
    const value = decodeXmlText(match[2] ?? '').trim()
    return value === '' ? [] : [{ attributes: match[1] ?? '', value }]
  })
}

function yearOf(content: string): number | null {
  const explicit = element(content, 'year')
  const fromYear = explicit === null ? null : yearFromDate(explicit)
  return fromYear ?? yearFromDate(element(content, 'premiered')) ?? yearFromDate(element(content, 'aired'))
}

function idsOf(content: string): NfoIds {
  const ids: NfoIds = {}
  for (const { attributes, value } of elements(content, 'uniqueid')) {
    const type = /type\s*=\s*["']([^"']*)["']/i.exec(attributes)?.[1]?.toLowerCase()
    if (type === 'tmdb' || type === 'tvdb' || type === 'imdb') ids[type] ??= value
  }
  ids.tmdb ??= element(content, 'tmdbid') ?? undefined
  ids.imdb ??= [element(content, 'imdbid'), element(content, 'id')].find((id) => id !== null && IMDB_ID_PATTERN.test(id)) ?? undefined
  return ids
}
