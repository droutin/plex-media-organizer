const INVALID_FILENAME_CHARS = /[<>:"/\\|?*\x00-\x1f]/g

export function removeInvalidNameCharacters(text: string): string {
  const replaced = text.replace(INVALID_FILENAME_CHARS, ' ')
  const collapsed = replaced.replace(/\s+/g, ' ')
  const result = collapsed.replace(/^[ .]+|[ .]+$/g, '')
  return result === '' ? 'Unknown' : result
}

export function removeReleaseGroupPrefix(text: string): string {
  if (!text || text.trim() === '') return text
  return text.replace(/^\s*\[[^\]]{1,40}\][\s._-]*/, '')
}

const RELEASE_NOISE_PATTERN =
  /[\s._-]+(?:2160p|1080p|1080i|720p|576p|480p|uhd|bluray|blu-ray|bdrip|brrip|web[\s._-]?dl|webrip|web|hdtv|dvdrip|remux|x264|x265|h[\s._-]?264|h[\s._-]?265|hevc|av1|hdr10\+?|hdr|dolby[\s._-]?vision|dovi|proper|repack|internal|limited|aac(?:2\.0|5\.1|7\.1)?|dts(?:-hd)?|truehd|atmos|ddp?[\s._-]?\d(?:\.\d)?|eng|ita|fre|fra|ger|deu|spa|cz|cze|ces|multi|dual(?:[\s._-]?audio)?)(?:[\s._-].*)?$/i

export function removeReleaseNoise(text: string): string {
  if (!text || text.trim() === '') return ''
  let clean = removeReleaseGroupPrefix(text)
  clean = clean.replace(RELEASE_NOISE_PATTERN, '')
  clean = clean.replace(/[\s._]+-[A-Za-z0-9]{2,20}$/, '')
  clean = clean.replace(/[._]+/g, ' ')
  clean = clean.replace(/\s*-\s*$/, '')
  return removeInvalidNameCharacters(clean)
}

export function normalizeTitle(text: string): string {
  if (!text || text.trim() === '') return 'Unknown'
  let clean = removeReleaseGroupPrefix(text)
  clean = clean.replace(/[._]+/g, ' ')
  clean = clean.replace(/\s+/g, ' ')
  clean = clean.replace(/^[\s\-().]+|[\s\-().]+$/g, '')
  return removeInvalidNameCharacters(clean)
}

export interface YearMatch {
  year: number
  index: number
  length: number
}

const YEAR_PATTERN = /(?<!\d)(19\d{2}|20\d{2})(?!\d)/g

export function getYearMatch(text: string): YearMatch | null {
  if (!text || text.trim() === '') return null
  const matches = [...text.matchAll(YEAR_PATTERN)]
  if (matches.length === 0) return null
  const last = matches[matches.length - 1]!
  return { year: Number(last[1]), index: last.index!, length: last[0].length }
}

interface QualityRule {
  pattern: RegExp
  value: string
}

const QUALITY_RULES: QualityRule[] = [
  { pattern: /(?<!\d)2160p(?!\d)|\bUHD\b/i, value: '2160p' },
  { pattern: /(?<!\d)1080p(?!\d)/i, value: '1080p' },
  { pattern: /(?<!\d)1080i(?!\d)/i, value: '1080i' },
  { pattern: /(?<!\d)720p(?!\d)/i, value: '720p' },
  { pattern: /\bBlu[\s._-]?Ray\b|\bBDRip\b|\bBRRip\b/i, value: 'BluRay' },
  { pattern: /\bWEB[\s._-]?DL\b/i, value: 'WEB-DL' },
  { pattern: /\bWEBRip\b/i, value: 'WEBRip' },
  { pattern: /\bHDTV\b/i, value: 'HDTV' },
  { pattern: /\bREMUX\b/i, value: 'Remux' },
  { pattern: /\b(?:x265|H[\s._-]?265|HEVC)\b/i, value: 'x265' },
  { pattern: /\b(?:x264|H[\s._-]?264)\b/i, value: 'x264' },
  { pattern: /\bAV1\b/i, value: 'AV1' },
  { pattern: /\b(?:Dolby[\s._-]?Vision|DoVi|DV)\b/i, value: 'Dolby Vision' },
  { pattern: /\bHDR10\+\b/i, value: 'HDR10+' },
  { pattern: /\bHDR10\b|\bHDR\b/i, value: 'HDR' },
  { pattern: /\bAtmos\b/i, value: 'Atmos' },
]

export function getQualityTag(text: string, enabled: boolean): string {
  if (!enabled || !text || text.trim() === '') return ''
  const tags: string[] = []
  for (const rule of QUALITY_RULES) {
    if (rule.pattern.test(text) && !tags.includes(rule.value)) {
      tags.push(rule.value)
    }
  }
  return tags.length === 0 ? '' : ` [${tags.join(' ')}]`
}

const PLEX_TAG_PATTERN = /\{(?:tmdb-\d+|tvdb-\d+|imdb-tt\d+|edition-[^{}]+)\}/gi

export function getPlexTags(text: string): string {
  if (!text || text.trim() === '') return ''
  const found: string[] = []
  for (const match of text.matchAll(PLEX_TAG_PATTERN)) {
    if (!found.includes(match[0])) found.push(match[0])
  }
  return found.length === 0 ? '' : ' ' + found.join(' ')
}

export function isSidecarBaseName(sidecarBaseName: string, videoBaseName: string): boolean {
  return sidecarBaseName.toLowerCase().startsWith(videoBaseName.toLowerCase())
}
