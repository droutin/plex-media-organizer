export type TmdbImageSize = 'original' | 'w500' | 'w342'

const TMDB_IMAGE_BASE_URL = 'https://image.tmdb.org/t/p'

export function tmdbImageUrl(path: string, size: TmdbImageSize): string {
  return `${TMDB_IMAGE_BASE_URL}/${size}${path}`
}
