import { describe, expect, test } from 'bun:test'
import { matrixMetadata, thronesEpisodeMetadata } from '../testing/metadataFakes.ts'
import { buildExplorerFields } from './explorerFields.ts'
import type { MediaMetadata } from './mediaMetadata.ts'
import { buildMatroskaTagsXml } from './matroskaTags.ts'

function xmlFor(metadata: MediaMetadata): string {
  return buildMatroskaTagsXml(metadata, buildExplorerFields(metadata))
}

function tagGroups(xml: string): Array<{ level: string; body: string }> {
  return xml
    .split('<Tag>')
    .slice(1)
    .map((body) => ({ level: /<TargetTypeValue>(\d+)<\/TargetTypeValue>/.exec(body)?.[1] ?? '', body }))
}

function simple(name: string, value: string): string {
  return `<Name>${name}</Name>\n      <String>${value}</String>`
}

describe('buildMatroskaTagsXml for a movie', () => {
  const xml = xmlFor(matrixMetadata())

  test('starts with the XML declaration and one level-50 tag', () => {
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<Tags>')).toBe(true)
    expect(tagGroups(xml).map((group) => group.level)).toEqual(['50'])
  })

  test('writes each Explorer field once, joining multiple values with "; "', () => {
    expect(xml).toContain(simple('TITLE', 'The Matrix'))
    expect(xml).toContain(simple('SUBTITLE', 'Welcome to the Real World.'))
    expect(xml).toContain(simple('DATE_RELEASED', '1999-03-31'))
    expect(xml).toContain(simple('GENRE', 'Action / Science Fiction'))
    expect(xml).toContain(simple('DIRECTOR', 'Lana Wachowski; Lilly Wachowski'))
    expect(xml).toContain(simple('WRITTEN_BY', 'Lana Wachowski; Lilly Wachowski'))
    expect(xml).toContain(simple('ARTIST', 'Keanu Reeves; Laurence Fishburne; Carrie-Anne Moss'))
    expect(xml).toContain(simple('LAW_RATING', 'R'))
    expect(xml).toContain(simple('RATING', '4'))
    expect(xml).toContain(simple('URL', 'https://www.themoviedb.org/movie/603'))
    expect(xml.match(/<Name>DIRECTOR<\/Name>/g)).toHaveLength(1)
  })

  test('adds actors with nested characters and external ids', () => {
    expect(xml).toContain(
      '<Name>ACTOR</Name>\n      <String>Keanu Reeves</String>\n      <Simple>\n        <Name>CHARACTER</Name>\n        <String>Thomas A. Anderson / Neo</String>\n      </Simple>',
    )
    expect(xml).toContain(simple('IMDB', 'tt0133093'))
    expect(xml).toContain(simple('TMDB', 'movie/603'))
    expect(xml).toContain(simple('PRODUCTION_STUDIO', 'Warner Bros. Pictures'))
    expect(xml).toContain(simple('SUMMARY', matrixMetadata().overview))
  })

  test('omits empty values and an original title equal to the title', () => {
    const bare = xmlFor({ ...matrixMetadata(), tagline: '', imdbId: null, cast: [] })
    expect(bare).not.toContain('<Name>SUBTITLE</Name>')
    expect(bare).not.toContain('<Name>IMDB</Name>')
    expect(bare).not.toContain('<Name>ACTOR</Name>')
    expect(bare).not.toContain('<Name>ORIGINAL_TITLE</Name>')
    expect(bare).not.toContain('<String></String>')
  })

  test('writes a differing original title and escapes special characters', () => {
    const escaped = xmlFor({ ...matrixMetadata(), title: 'Tom & Jerry', originalTitle: 'Tom <und> Jerry' })
    expect(escaped).toContain(simple('TITLE', 'Tom &amp; Jerry'))
    expect(escaped).toContain(simple('ORIGINAL_TITLE', 'Tom &lt;und&gt; Jerry'))
  })
})

describe('buildMatroskaTagsXml for an episode', () => {
  const groups = tagGroups(xmlFor(thronesEpisodeMetadata(1)))

  test('writes show, season and episode levels in that order', () => {
    expect(groups.map((group) => group.level)).toEqual(['70', '60', '50'])
  })

  test('puts show data on level 70', () => {
    const show = groups[0]!.body
    expect(show).toContain(simple('TITLE', 'Game of Thrones'))
    expect(show).toContain(simple('DATE_RELEASED', '2011'))
    expect(show).toContain(simple('TMDB', 'tv/1399'))
    expect(show).toContain(simple('TVDB2', 'series/121361'))
    expect(show).toContain(simple('IMDB', 'tt0944947'))
    expect(show).toContain('<String>Emilia Clarke</String>')
  })

  test('puts the season number on level 60', () => {
    expect(groups[1]!.body).toContain(simple('PART_NUMBER', '1'))
  })

  test('puts the Explorer fields and guest stars on level 50', () => {
    const episode = groups[2]!.body
    expect(episode).toContain(simple('TITLE', 'Winter Is Coming'))
    expect(episode).toContain(simple('SUBTITLE', 'Game of Thrones'))
    expect(episode).toContain(simple('PART_NUMBER', '1'))
    expect(episode).toContain(simple('DATE_RELEASED', '2011-04-17'))
    expect(episode).toContain('<String>Jamie Sives</String>')
  })

  test('falls back to the show year on level 50 when the air date is unknown', () => {
    const episode = tagGroups(xmlFor(thronesEpisodeMetadata(3)))[2]!.body
    expect(episode).toContain(simple('DATE_RELEASED', '2011'))
  })
})
