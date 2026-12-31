import { closeSync, existsSync, openSync, readSync } from 'node:fs'
import {
  hasUsableVotes,
  yearFromDate,
  type CastMember,
  type EpisodeMetadata,
  type MovieMetadata,
  type ShowMetadata,
} from './mediaMetadata.ts'
import { tmdbImageUrl } from './tmdbImages.ts'
import { renderXmlElement, type XmlAttributes, type XmlElement } from './xml.ts'

export const PLEXMO_NFO_MARKER = '<!-- plexmo -->'
// Written before the app was renamed; libraries still hold these files, and they stay replaceable and undoable.
const PLEXORG_NFO_MARKER = '<!-- plexorg -->'
export const TVSHOW_NFO_FILE = 'tvshow.nfo'

const NFO_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const MARKER_SCAN_BYTES = 256
const TMDB_RATING_MAX = 10

export function isPlexmoNfoContent(content: string): boolean {
  const head = content.slice(0, MARKER_SCAN_BYTES)
  return head.includes(PLEXMO_NFO_MARKER) || head.includes(PLEXORG_NFO_MARKER)
}

export function isPlexmoNfoFile(path: string): boolean {
  if (!existsSync(path)) return false
  const buffer = Buffer.alloc(MARKER_SCAN_BYTES)
  const descriptor = openSync(path, 'r')
  try {
    const bytesRead = readSync(descriptor, buffer, 0, MARKER_SCAN_BYTES, 0)
    return isPlexmoNfoContent(buffer.subarray(0, bytesRead).toString('utf8'))
  } finally {
    closeSync(descriptor)
  }
}

function text(name: string, value: string | number | null, attributes?: XmlAttributes): XmlElement[] {
  if (value === null) return []
  const content = String(value).trim()
  return content === '' ? [] : [{ name, attributes, text: content }]
}

function each(name: string, values: string[]): XmlElement[] {
  return values.flatMap((value) => text(name, value))
}

function image(name: string, path: string | null, attributes?: XmlAttributes): XmlElement[] {
  return path === null ? [] : text(name, tmdbImageUrl(path, 'original'), attributes)
}

function fanart(path: string | null): XmlElement[] {
  return path === null ? [] : [{ name: 'fanart', children: image('thumb', path) }]
}

function uniqueIds(ids: Array<{ type: string; value: string | number | null }>): XmlElement[] {
  const present = ids.filter((id) => id.value !== null)
  return present.flatMap((id, index) =>
    text('uniqueid', id.value, index === 0 ? { type: id.type, default: 'true' } : { type: id.type }),
  )
}

function ratings(voteAverage: number | null, voteCount: number): XmlElement[] {
  if (!hasUsableVotes(voteAverage, voteCount)) return []
  return [
    {
      name: 'ratings',
      children: [
        {
          name: 'rating',
          attributes: { name: 'themoviedb', max: TMDB_RATING_MAX, default: 'true' },
          children: [...text('value', voteAverage), ...text('votes', voteCount)],
        },
      ],
    },
  ]
}

function actors(cast: CastMember[]): XmlElement[] {
  return cast.map((member) => ({
    name: 'actor',
    children: [
      ...text('name', member.name),
      ...text('role', member.character),
      ...text('order', member.order),
      ...image('thumb', member.profilePath),
    ],
  }))
}

function nfoDocument(roots: XmlElement[]): string {
  return [NFO_DECLARATION, PLEXMO_NFO_MARKER, ...roots.map((root) => renderXmlElement(root))].join('\n') + '\n'
}

export function buildMovieNfo(movie: MovieMetadata): string {
  return nfoDocument([
    {
      name: 'movie',
      children: [
        ...text('title', movie.title),
        ...text('originaltitle', movie.originalTitle),
        ...text('year', yearFromDate(movie.releaseDate)),
        ...text('premiered', movie.releaseDate),
        ...text('plot', movie.overview),
        ...text('tagline', movie.tagline),
        ...text('runtime', movie.runtimeMinutes),
        ...text('mpaa', movie.certification),
        ...each('genre', movie.genres),
        ...each('studio', movie.studios),
        ...each('country', movie.countries),
        ...each('director', movie.directors),
        ...each('credits', movie.writers),
        ...each('tag', movie.keywords),
        ...(movie.collection === null ? [] : [{ name: 'set', children: text('name', movie.collection) }]),
        ...uniqueIds([
          { type: 'tmdb', value: movie.tmdbId },
          { type: 'imdb', value: movie.imdbId },
        ]),
        ...ratings(movie.voteAverage, movie.voteCount),
        ...image('thumb', movie.posterPath, { aspect: 'poster' }),
        ...fanart(movie.backdropPath),
        ...actors(movie.cast),
      ],
    },
  ])
}

export function buildEpisodeNfo(episode: EpisodeMetadata): string {
  return nfoDocument(
    episode.episodes.map((details) => ({
      name: 'episodedetails',
      children: [
        ...text('title', details.title),
        ...text('showtitle', episode.show.title),
        ...text('season', episode.season),
        ...text('episode', details.number),
        ...text('aired', details.airDate),
        ...text('premiered', details.airDate),
        ...text('plot', details.overview),
        ...each('director', details.directors),
        ...each('credits', details.writers),
        ...text('mpaa', episode.show.certification),
        ...uniqueIds([{ type: 'tmdb', value: details.tmdbId }]),
        ...ratings(details.voteAverage, details.voteCount),
        ...image('thumb', details.stillPath),
        ...actors(details.guestStars),
      ],
    })),
  )
}

export function buildTvShowNfo(show: ShowMetadata): string {
  const seasonPosters = Object.entries(show.seasonPosterPaths).flatMap(([season, path]) =>
    image('thumb', path, { aspect: 'poster', type: 'season', season: Number(season) }),
  )
  return nfoDocument([
    {
      name: 'tvshow',
      children: [
        ...text('title', show.title),
        ...text('originaltitle', show.originalTitle),
        ...text('year', yearFromDate(show.firstAirDate)),
        ...text('premiered', show.firstAirDate),
        ...text('plot', show.overview),
        ...text('tagline', show.tagline),
        ...text('mpaa', show.certification),
        ...each('genre', show.genres),
        ...each('studio', show.networks),
        ...each('country', show.countries),
        ...each('credits', show.creators),
        ...each('tag', show.keywords),
        ...uniqueIds([
          { type: 'tmdb', value: show.tmdbId },
          { type: 'imdb', value: show.imdbId },
          { type: 'tvdb', value: show.tvdbId },
        ]),
        ...ratings(show.voteAverage, show.voteCount),
        ...image('thumb', show.posterPath, { aspect: 'poster' }),
        ...seasonPosters,
        ...fanart(show.backdropPath),
        ...actors(show.cast),
      ],
    },
  ])
}
