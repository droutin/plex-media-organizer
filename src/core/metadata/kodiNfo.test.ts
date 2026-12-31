import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { matrixMetadata, thronesEpisodeMetadata, thronesShowMetadata } from '../testing/metadataFakes.ts'
import {
  buildEpisodeNfo,
  buildMovieNfo,
  buildTvShowNfo,
  isPlexmoNfoContent,
  isPlexmoNfoFile,
  PLEXMO_NFO_MARKER,
} from './kodiNfo.ts'

describe('buildMovieNfo', () => {
  const nfo = buildMovieNfo(matrixMetadata())

  test('starts with the declaration and the plexmo marker', () => {
    const [declaration, marker, root] = nfo.split('\n')
    expect(declaration).toBe('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>')
    expect(marker).toBe(PLEXMO_NFO_MARKER)
    expect(root).toBe('<movie>')
    expect(nfo.endsWith('</movie>\n')).toBe(true)
  })

  test('contains the Kodi movie fields', () => {
    for (const line of [
      '<title>The Matrix</title>',
      '<year>1999</year>',
      '<premiered>1999-03-31</premiered>',
      '<tagline>Welcome to the Real World.</tagline>',
      '<runtime>136</runtime>',
      '<mpaa>R</mpaa>',
      '<genre>Science Fiction</genre>',
      '<studio>Village Roadshow Pictures</studio>',
      '<country>United States of America</country>',
      '<director>Lilly Wachowski</director>',
      '<credits>Lana Wachowski</credits>',
      '<tag>dystopia</tag>',
      '<uniqueid type="tmdb" default="true">603</uniqueid>',
      '<uniqueid type="imdb">tt0133093</uniqueid>',
      '<thumb aspect="poster">https://image.tmdb.org/t/p/original/f89U3ADr1oiB1s9GkdPOEpXUk5H.jpg</thumb>',
    ]) {
      expect(nfo).toContain(line)
    }
  })

  test('nests collection, rating, fanart and actors', () => {
    expect(nfo).toContain('<set>\n    <name>The Matrix Collection</name>\n  </set>')
    expect(nfo).toContain('<rating name="themoviedb" max="10" default="true">\n      <value>8.2</value>\n      <votes>26143</votes>')
    expect(nfo).toContain('<fanart>\n    <thumb>https://image.tmdb.org/t/p/original/ncEsesgOJDNrTUED89hYbA117wo.jpg</thumb>\n  </fanart>')
    expect(nfo).toContain(
      '<actor>\n    <name>Keanu Reeves</name>\n    <role>Thomas A. Anderson / Neo</role>\n    <order>0</order>\n    <thumb>https://image.tmdb.org/t/p/original/4D0PpNI0kmP58hgrwGC3wCjxhnm.jpg</thumb>\n  </actor>',
    )
  })

  test('omits empty values, ratings without votes and a missing collection', () => {
    const bare = buildMovieNfo({ ...matrixMetadata(), tagline: '', voteCount: 0, collection: null, imdbId: null, cast: [] })
    expect(bare).not.toContain('<tagline>')
    expect(bare).not.toContain('<ratings>')
    expect(bare).not.toContain('<set>')
    expect(bare).not.toContain('type="imdb"')
    expect(bare).not.toContain('<actor>')
  })

  test('escapes text', () => {
    expect(buildMovieNfo({ ...matrixMetadata(), title: 'Fast & <Furious>' })).toContain(
      '<title>Fast &amp; &lt;Furious&gt;</title>',
    )
  })
})

describe('buildEpisodeNfo', () => {
  test('writes one episodedetails block per episode in the file', () => {
    const nfo = buildEpisodeNfo(thronesEpisodeMetadata(1, 2))
    expect(nfo.match(/<episodedetails>/g)).toHaveLength(2)
    expect(nfo.split('\n')[1]).toBe(PLEXMO_NFO_MARKER)
  })

  test('contains the Kodi episode fields', () => {
    const nfo = buildEpisodeNfo(thronesEpisodeMetadata(1))
    for (const line of [
      '<title>Winter Is Coming</title>',
      '<showtitle>Game of Thrones</showtitle>',
      '<season>1</season>',
      '<episode>1</episode>',
      '<aired>2011-04-17</aired>',
      '<director>Tim Van Patten</director>',
      '<credits>D. B. Weiss</credits>',
      '<mpaa>TV-MA</mpaa>',
      '<uniqueid type="tmdb" default="true">63056</uniqueid>',
      '<thumb>https://image.tmdb.org/t/p/original/9hGF3WUkBf7cSjMg0cdMDHJkByd.jpg</thumb>',
      '<name>Jamie Sives</name>',
    ]) {
      expect(nfo).toContain(line)
    }
  })

  test('omits the title of a placeholder episode', () => {
    const nfo = buildEpisodeNfo(thronesEpisodeMetadata(3))
    expect(nfo).not.toContain('<title>')
    expect(nfo).toContain('<episode>3</episode>')
    expect(nfo).not.toContain('<ratings>')
  })
})

describe('buildTvShowNfo', () => {
  const nfo = buildTvShowNfo(thronesShowMetadata())

  test('contains show ids, creators, networks and season posters', () => {
    for (const line of [
      '<tvshow>',
      '<title>Game of Thrones</title>',
      '<year>2011</year>',
      '<premiered>2011-04-17</premiered>',
      '<studio>HBO</studio>',
      '<credits>David Benioff</credits>',
      '<uniqueid type="tmdb" default="true">1399</uniqueid>',
      '<uniqueid type="imdb">tt0944947</uniqueid>',
      '<uniqueid type="tvdb">121361</uniqueid>',
      '<thumb aspect="poster" type="season" season="0">https://image.tmdb.org/t/p/original/kMTcwNRfFKCZ0O2OaBZGSgGNfnF.jpg</thumb>',
      '<thumb aspect="poster" type="season" season="1">https://image.tmdb.org/t/p/original/wgfKiqzuMrFIkU1M68DDDY8kGC1.jpg</thumb>',
      '<name>Emilia Clarke</name>',
    ]) {
      expect(nfo).toContain(line)
    }
  })

  test('omits a missing tvdb id', () => {
    expect(buildTvShowNfo({ ...thronesShowMetadata(), tvdbId: null })).not.toContain('type="tvdb"')
  })
})

describe('plexmo marker detection', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexmo-nfo-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  test('recognizes generated content and rejects foreign content', () => {
    expect(isPlexmoNfoContent(buildMovieNfo(matrixMetadata()))).toBe(true)
    expect(isPlexmoNfoContent('<?xml version="1.0"?>\n<!-- plexorg -->\n<movie/>')).toBe(true)
    expect(isPlexmoNfoContent('https://www.imdb.com/title/tt0133093/')).toBe(false)
    expect(isPlexmoNfoContent(`${' '.repeat(300)}${PLEXMO_NFO_MARKER}`)).toBe(false)
  })

  test('reads the marker from disk', async () => {
    const ours = join(dir, 'ours.nfo')
    const foreign = join(dir, 'foreign.nfo')
    await writeFile(ours, buildMovieNfo(matrixMetadata()), 'utf8')
    await writeFile(foreign, 'RELEASE INFO\nhttps://www.imdb.com/title/tt0133093/', 'utf8')
    expect(isPlexmoNfoFile(ours)).toBe(true)
    expect(isPlexmoNfoFile(foreign)).toBe(false)
    expect(isPlexmoNfoFile(join(dir, 'missing.nfo'))).toBe(false)
  })
})
