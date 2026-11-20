import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildEpisodeNfo, buildMovieNfo } from '../metadata/kodiNfo.ts'
import { matrixMetadata, thronesEpisodeMetadata } from '../testing/metadataFakes.ts'
import { parseNfoContent, readNfo } from './nfoReader.ts'

describe('parseNfoContent', () => {
  test('reads tmdb id and title from a plexorg episode nfo', () => {
    const episode = thronesEpisodeMetadata().episodes[0]
    if (!episode) throw new Error('fixture has no episode')
    const state = parseNfoContent(buildEpisodeNfo(thronesEpisodeMetadata()))
    expect(state).toEqual({
      kind: 'read',
      own: true,
      title: episode.title,
      year: Number(episode.airDate?.slice(0, 4)),
      plot: episode.overview,
      ids: { tmdb: String(episode.tmdbId) },
    })
  })

  test('reads title, year and ids from a plexorg movie nfo', () => {
    const state = parseNfoContent(buildMovieNfo(matrixMetadata()))
    expect(state).toMatchObject({ kind: 'read', own: true, title: 'The Matrix', year: 1999, ids: { tmdb: '603' } })
    expect(state.kind === 'read' && state.ids.imdb).toMatch(/^tt\d+$/)
  })

  test('foreign Kodi nfo is read as not own', () => {
    const content =
      '<?xml version="1.0"?>\n<movie><title>Alien</title><premiered>1979-05-25</premiered><plot>In space.</plot>' +
      '<uniqueid type="imdb" default="true">tt0078748</uniqueid><uniqueid type="tvdb">77</uniqueid></movie>'
    expect(parseNfoContent(content)).toEqual({
      kind: 'read',
      own: false,
      title: 'Alien',
      year: 1979,
      plot: 'In space.',
      ids: { imdb: 'tt0078748', tvdb: '77' },
    })
  })

  test('decodes entities and CDATA', () => {
    const content =
      '<tvshow><title>Tom &amp; Jerry &#33; &#x41; &lt;1&gt; &quot;q&quot; &apos;a&apos;</title>' +
      '<plot><![CDATA[A & B <i>]]></plot></tvshow>'
    expect(parseNfoContent(content)).toMatchObject({
      title: 'Tom & Jerry ! A <1> "q" \'a\'',
      plot: 'A & B <i>',
    })
  })

  test('reads legacy tmdbid, imdbid and id elements', () => {
    expect(parseNfoContent('<movie><tmdbid>603</tmdbid><imdbid>tt0133093</imdbid></movie>')).toMatchObject({
      ids: { tmdb: '603', imdb: 'tt0133093' },
    })
    expect(parseNfoContent('<movie><id>tt0133093</id></movie>')).toMatchObject({ ids: { imdb: 'tt0133093' } })
    expect(parseNfoContent('<movie><id>12</id></movie>')).toMatchObject({ ids: {} })
  })

  test('uses year over premiered, falls back to aired, and empty fields become null', () => {
    expect(parseNfoContent('<movie><year>2001</year><premiered>1999-01-01</premiered></movie>')).toMatchObject({ year: 2001 })
    expect(parseNfoContent('<episodedetails><aired>2010-04-17</aired></episodedetails>')).toMatchObject({ year: 2010 })
    expect(parseNfoContent('<movie><title>  </title><year></year><plot/></movie>')).toEqual({
      kind: 'read',
      own: false,
      title: null,
      year: null,
      plot: null,
      ids: {},
    })
  })

  test('text without a Kodi root is unreadable with a reason', () => {
    for (const content of ['', 'hello', '<html><title>x</title></html>']) {
      const state = parseNfoContent(content)
      expect(state.kind).toBe('unreadable')
      expect(state.kind === 'unreadable' && state.reason).toContain('<movie>')
    }
  })
})

describe('readNfo', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'nforeader-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  test('binary garbage is unreadable with a reason', async () => {
    const path = join(dir, 'movie.nfo')
    await writeFile(path, Buffer.from([0x3c, 0x00, 0xff, 0xfe, 0x00]))
    const state = await readNfo(path)
    expect(state.kind).toBe('unreadable')
    expect(state.kind === 'unreadable' && state.reason).not.toBe('')
  })

  test('missing file is missing', async () => {
    expect(await readNfo(join(dir, 'nope.nfo'))).toEqual({ kind: 'missing' })
  })

  test('a directory in place of the file is unreadable', async () => {
    expect((await readNfo(dir)).kind).toBe('unreadable')
  })

  test('reads a valid file from disk', async () => {
    const path = join(dir, 'movie.nfo')
    await writeFile(path, buildMovieNfo(matrixMetadata()))
    expect(await readNfo(path)).toMatchObject({ kind: 'read', own: true, title: 'The Matrix' })
  })
})
