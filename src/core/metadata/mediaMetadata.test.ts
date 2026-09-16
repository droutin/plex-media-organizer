import { describe, expect, test } from 'bun:test'
import { TmdbMovieDetailsSchema, TmdbSeasonSchema, TmdbTvDetailsSchema } from '../tmdbSchemas.ts'
import { loadJsonFixture } from './fixtures/fixtures.ts'
import {
  episodeDetailsFromTmdb,
  episodeMetadataFromTmdb,
  hasUsableVotes,
  movieMetadataFromTmdb,
  showMetadataFromTmdb,
  yearFromDate,
} from './mediaMetadata.ts'

const movieDetails = TmdbMovieDetailsSchema.parse(loadJsonFixture('tmdb-movie-603.json'))
const tvDetails = TmdbTvDetailsSchema.parse(loadJsonFixture('tmdb-tv-1399.json'))
const season = TmdbSeasonSchema.parse(loadJsonFixture('tmdb-season-1399-1.json'))

describe('movieMetadataFromTmdb', () => {
  const movie = movieMetadataFromTmdb(movieDetails)

  test('picks crew by job and writers by department, without duplicates', () => {
    expect(movie.directors).toEqual(['Lana Wachowski', 'Lilly Wachowski'])
    expect(movie.writers).toEqual(['Lana Wachowski', 'Lilly Wachowski'])
    expect(movie.producers).toEqual(['Joel Silver'])
    expect(movie.composers).toEqual(['Don Davis'])
  })

  test('orders cast by billing order', () => {
    expect(movie.cast.map((member) => member.name)).toEqual(['Keanu Reeves', 'Laurence Fishburne', 'Carrie-Anne Moss'])
    expect(movie.cast[0]).toEqual({
      name: 'Keanu Reeves',
      character: 'Thomas A. Anderson / Neo',
      order: 0,
      profilePath: '/4D0PpNI0kmP58hgrwGC3wCjxhnm.jpg',
    })
  })

  test('prefers the US theatrical certification over an empty one', () => {
    expect(movie.certification).toBe('R')
  })

  test('maps identity, text and artwork fields', () => {
    expect(movie).toMatchObject({
      kind: 'movie',
      tmdbId: 603,
      imdbId: 'tt0133093',
      releaseDate: '1999-03-31',
      runtimeMinutes: 136,
      genres: ['Action', 'Science Fiction'],
      studios: ['Warner Bros. Pictures', 'Village Roadshow Pictures'],
      countries: ['United States of America'],
      collection: 'The Matrix Collection',
      voteAverage: 8.2,
      voteCount: 26143,
      posterPath: '/f89U3ADr1oiB1s9GkdPOEpXUk5H.jpg',
    })
    expect(movie.keywords).toContain('dystopia')
  })

  test('handles a response with only the required fields', () => {
    const bare = movieMetadataFromTmdb(TmdbMovieDetailsSchema.parse({ id: 1, title: 'Bare' }))
    expect(bare).toMatchObject({ certification: null, cast: [], releaseDate: null, imdbId: null, collection: null })
  })

  test('falls back to external_ids for the IMDb id', () => {
    const details = TmdbMovieDetailsSchema.parse({ id: 1, title: 'X', external_ids: { imdb_id: 'tt1' } })
    expect(movieMetadataFromTmdb(details).imdbId).toBe('tt1')
  })
})

describe('showMetadataFromTmdb', () => {
  const show = showMetadataFromTmdb(tvDetails)

  test('maps ids, rating, creators and networks', () => {
    expect(show).toMatchObject({
      tmdbId: 1399,
      imdbId: 'tt0944947',
      tvdbId: 121361,
      title: 'Game of Thrones',
      firstAirDate: '2011-04-17',
      certification: 'TV-MA',
      creators: ['David Benioff', 'D. B. Weiss'],
      networks: ['HBO'],
      countries: ['United Kingdom', 'United States of America'],
    })
    expect(show.cast[0]?.name).toBe('Emilia Clarke')
  })

  test('keeps only seasons that have a poster', () => {
    expect(show.seasonPosterPaths).toEqual({
      0: '/kMTcwNRfFKCZ0O2OaBZGSgGNfnF.jpg',
      1: '/wgfKiqzuMrFIkU1M68DDDY8kGC1.jpg',
    })
  })

  test('has no certification when the US rating is missing', () => {
    const details = TmdbTvDetailsSchema.parse({
      id: 2,
      name: 'Y',
      content_ratings: { results: [{ iso_3166_1: 'DE', rating: '16' }] },
    })
    expect(showMetadataFromTmdb(details).certification).toBeNull()
  })
})

describe('episodeDetailsFromTmdb', () => {
  test('maps the episode crew and guest stars', () => {
    expect(episodeDetailsFromTmdb(season, 1)).toEqual({
      tmdbId: 63056,
      number: 1,
      title: 'Winter Is Coming',
      airDate: '2011-04-17',
      overview: 'Jon Arryn, the Hand of the King, is dead.',
      directors: ['Tim Van Patten'],
      writers: ['David Benioff', 'D. B. Weiss'],
      guestStars: [{ name: 'Jamie Sives', character: 'Jory Cassel', order: 500, profilePath: null }],
      voteAverage: 7.9,
      voteCount: 380,
      stillPath: '/9hGF3WUkBf7cSjMg0cdMDHJkByd.jpg',
    })
  })

  test('blanks a placeholder title', () => {
    expect(episodeDetailsFromTmdb(season, 3)?.title).toBe('')
  })

  test('returns null for an episode TMDb does not list', () => {
    expect(episodeDetailsFromTmdb(season, 9)).toBeNull()
  })
})

describe('episodeMetadataFromTmdb', () => {
  const show = showMetadataFromTmdb(tvDetails)

  test('covers every episode of a multi-episode file', () => {
    const metadata = episodeMetadataFromTmdb(show, season, 1, 2)
    expect(metadata?.kind).toBe('episode')
    expect(metadata?.season).toBe(1)
    expect(metadata?.episodes.map((episode) => episode.number)).toEqual([1, 2])
  })

  test('covers a single episode when there is no last episode', () => {
    expect(episodeMetadataFromTmdb(show, season, 2, null)?.episodes).toHaveLength(1)
  })

  test('returns null when any episode in the range is missing', () => {
    expect(episodeMetadataFromTmdb(show, season, 3, 5)).toBeNull()
  })
})

describe('yearFromDate', () => {
  test('reads the leading year', () => {
    expect(yearFromDate('1999-03-31')).toBe(1999)
    expect(yearFromDate('2022')).toBe(2022)
  })

  test('returns null for missing or malformed dates', () => {
    expect(yearFromDate(null)).toBeNull()
    expect(yearFromDate(undefined)).toBeNull()
    expect(yearFromDate('')).toBeNull()
    expect(yearFromDate('03/31/1999')).toBeNull()
  })
})

describe('hasUsableVotes', () => {
  test('accepts a finite average with at least one vote', () => {
    expect(hasUsableVotes(8.2, 25000)).toBe(true)
  })

  test('rejects a missing or non-finite average', () => {
    expect(hasUsableVotes(null, 10)).toBe(false)
    expect(hasUsableVotes(Number.NaN, 10)).toBe(false)
    expect(hasUsableVotes(Number.POSITIVE_INFINITY, 10)).toBe(false)
  })

  test('rejects zero, negative, or non-finite vote counts', () => {
    expect(hasUsableVotes(7, 0)).toBe(false)
    expect(hasUsableVotes(7, -3)).toBe(false)
    expect(hasUsableVotes(7, Number.NaN)).toBe(false)
    expect(hasUsableVotes(7, Number.POSITIVE_INFINITY)).toBe(false)
  })
})
