import { describe, expect, test } from 'bun:test'
import { matrixMetadata, thronesEpisodeMetadata } from '../testing/metadataFakes.ts'
import { buildExplorerFields } from './explorerFields.ts'
import { mp4PropertyValues, WINDOWS_RATING_BY_STARS } from './windowsPropertyStore.ts'

describe('mp4PropertyValues', () => {
  test('maps every writable Details field of a movie', () => {
    expect(mp4PropertyValues(buildExplorerFields(matrixMetadata()))).toEqual({
      'System.Title': 'The Matrix',
      'System.Media.SubTitle': 'Welcome to the Real World.',
      'System.Comment': expect.stringContaining('computer hacker'),
      'System.Media.Year': 1999,
      'System.Music.Genre': 'Action / Science Fiction',
      'System.Video.Director': ['Lana Wachowski', 'Lilly Wachowski'],
      'System.Media.Writer': ['Lana Wachowski', 'Lilly Wachowski'],
      'System.Media.Producer': ['Joel Silver'],
      'System.Media.Publisher': 'Warner Bros. Pictures, Village Roadshow Pictures',
      'System.Music.Artist': 'Keanu Reeves; Laurence Fishburne; Carrie-Anne Moss',
      'System.Music.Composer': ['Don Davis'],
      'System.ParentalRating': 'R',
      'System.Rating': 75,
      'System.Keywords': ['saving the world', 'artificial intelligence (a.i.)', 'dystopia', 'tmdb:603', 'imdb:tt0133093'],
      'System.Media.AuthorUrl': 'https://www.themoviedb.org/movie/603',
      'System.Media.PromotionUrl': 'https://www.imdb.com/title/tt0133093/',
      'System.Media.ContentDistributor': 'TMDb',
    })
  })

  test('omits empty values instead of writing blanks', () => {
    const values = mp4PropertyValues(buildExplorerFields(thronesEpisodeMetadata(3)))
    expect(values['System.Comment']).toBeUndefined()
    expect(values['System.Rating']).toBeUndefined()
    expect(values['System.Music.Composer']).toBeUndefined()
    expect(values['System.Title']).toBe('Game of Thrones S01E03')
  })

  test('maps stars to the Windows rating scale', () => {
    expect(WINDOWS_RATING_BY_STARS).toEqual({ 1: 1, 2: 25, 3: 50, 4: 75, 5: 99 })
  })
})
