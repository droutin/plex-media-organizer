import { describe, expect, test } from 'bun:test'
import { matrixMetadata, thronesEpisodeMetadata } from '../testing/metadataFakes.ts'
import { buildExplorerFields, ratingStarsFromVotes } from './explorerFields.ts'

describe('ratingStarsFromVotes', () => {
  test('halves the ten-point score and rounds', () => {
    expect(ratingStarsFromVotes(8.2, 100)).toBe(4)
    expect(ratingStarsFromVotes(7.3, 100)).toBe(4)
    expect(ratingStarsFromVotes(6.9, 100)).toBe(3)
  })

  test('clamps to one and five stars', () => {
    expect(ratingStarsFromVotes(0, 10)).toBe(1)
    expect(ratingStarsFromVotes(-3, 10)).toBe(1)
    expect(ratingStarsFromVotes(10, 10)).toBe(5)
    expect(ratingStarsFromVotes(12, 10)).toBe(5)
  })

  test('has no rating without votes or a finite score', () => {
    expect(ratingStarsFromVotes(8, 0)).toBeNull()
    expect(ratingStarsFromVotes(8, -1)).toBeNull()
    expect(ratingStarsFromVotes(null, 10)).toBeNull()
    expect(ratingStarsFromVotes(Number.NaN, 10)).toBeNull()
    expect(ratingStarsFromVotes(Number.POSITIVE_INFINITY, 10)).toBeNull()
  })
})

describe('buildExplorerFields for a movie', () => {
  const fields = buildExplorerFields(matrixMetadata())

  test('maps the Details fields', () => {
    expect(fields).toEqual({
      title: 'The Matrix',
      subtitle: 'Welcome to the Real World.',
      comment: expect.stringContaining('computer hacker'),
      year: 1999,
      releaseDate: '1999-03-31',
      genre: 'Action / Science Fiction',
      directors: ['Lana Wachowski', 'Lilly Wachowski'],
      writers: ['Lana Wachowski', 'Lilly Wachowski'],
      producers: ['Joel Silver'],
      publisher: 'Warner Bros. Pictures, Village Roadshow Pictures',
      artists: ['Keanu Reeves', 'Laurence Fishburne', 'Carrie-Anne Moss'],
      composers: ['Don Davis'],
      parentalRating: 'R',
      ratingStars: 4,
      keywords: ['saving the world', 'artificial intelligence (a.i.)', 'dystopia', 'tmdb:603', 'imdb:tt0133093'],
      authorUrl: 'https://www.themoviedb.org/movie/603',
      promotionUrl: 'https://www.imdb.com/title/tt0133093/',
      season: null,
      episode: null,
    })
  })

  test('uses null instead of empty text', () => {
    const bare = buildExplorerFields({ ...matrixMetadata(), tagline: '', overview: '', genres: [], studios: [], imdbId: null })
    expect(bare.subtitle).toBeNull()
    expect(bare.comment).toBeNull()
    expect(bare.genre).toBeNull()
    expect(bare.publisher).toBeNull()
    expect(bare.promotionUrl).toBeNull()
    expect(bare.keywords).not.toContain('imdb:null')
  })

  test('keeps at most ten artists', () => {
    const cast = Array.from({ length: 12 }, (_, order) => ({ name: `Actor ${order}`, character: '', order, profilePath: null }))
    expect(buildExplorerFields({ ...matrixMetadata(), cast }).artists).toHaveLength(10)
  })
})

describe('buildExplorerFields for an episode', () => {
  test('uses the episode title and puts the show name into the subtitle', () => {
    const fields = buildExplorerFields(thronesEpisodeMetadata(1))
    expect(fields).toMatchObject({
      title: 'Winter Is Coming',
      subtitle: 'Game of Thrones',
      comment: 'Jon Arryn, the Hand of the King, is dead.',
      year: 2011,
      releaseDate: '2011-04-17',
      genre: 'Sci-Fi & Fantasy / Drama',
      directors: ['Tim Van Patten'],
      writers: ['David Benioff', 'D. B. Weiss'],
      producers: ['David Benioff', 'D. B. Weiss'],
      publisher: 'HBO',
      artists: ['Emilia Clarke', 'Kit Harington'],
      composers: [],
      parentalRating: 'TV-MA',
      ratingStars: 4,
      authorUrl: 'https://www.themoviedb.org/tv/1399/season/1/episode/1',
      promotionUrl: 'https://www.imdb.com/title/tt0944947/',
      season: 1,
      episode: 1,
    })
    expect(fields.keywords).toEqual(['based on novel or book', 'kingdom', 'tmdb:1399', 'imdb:tt0944947'])
  })

  test('joins titles and overviews of a multi-episode file and merges crew', () => {
    const fields = buildExplorerFields(thronesEpisodeMetadata(1, 2))
    expect(fields.title).toBe('Winter Is Coming / The Kingsroad')
    expect(fields.comment).toBe('Jon Arryn, the Hand of the King, is dead.')
    expect(fields.directors).toEqual(['Tim Van Patten'])
    expect(fields.episode).toBe(1)
  })

  test('falls back to show and episode number when TMDb has no episode title', () => {
    const fields = buildExplorerFields(thronesEpisodeMetadata(3))
    expect(fields.title).toBe('Game of Thrones S01E03')
    expect(fields.comment).toBeNull()
    expect(fields.releaseDate).toBeNull()
    expect(fields.ratingStars).toBeNull()
  })
})
