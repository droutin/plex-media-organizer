export type NfoIds = { tmdb?: string; tvdb?: string; imdb?: string }

/** What a local .nfo file held: absent, not usable as Kodi metadata, or read (`own` = written by plexmo). */
export type NfoState =
  | { kind: 'missing' }
  | { kind: 'unreadable'; reason: string }
  | { kind: 'read'; own: boolean; title: string | null; year: number | null; plot: string | null; ids: NfoIds }

/** A folder image the library expects (poster, fanart, season poster) and whether it exists on disk. */
export interface ImageState {
  fileName: string
  path: string
  present: boolean
}

/** One episode video in a season; `label` is the nfo title when read, else the file base name. */
export interface EpisodeNode {
  kind: 'episode'
  id: string
  videoPath: string
  season: number
  episode: number
  episodeEnd: number | null
  label: string
  nfo: NfoState
  /** Where the video's .nfo belongs; `nfo` says whether it is there. */
  nfoPath: string
  /** The `<video base name>.jpg` Plex shows as the episode thumbnail. */
  thumb: ImageState
}

/** A season folder's episodes and posters; season 0 is the specials. */
export interface SeasonNode {
  kind: 'season'
  id: string
  season: number
  poster: ImageState
  /** The `Season{NN}.jpg` inside the season folder; null for the specials, which have none. */
  plexPoster: ImageState | null
  episodes: EpisodeNode[]
}

/** A show folder: its tvshow.nfo, folder images and seasons. */
export interface ShowNode {
  kind: 'show'
  id: string
  directory: string
  name: string
  year: number | null
  nfo: NfoState
  nfoPath: string
  images: ImageState[]
  seasons: SeasonNode[]
}

/** A movie folder: main videos with their nfo, extras and folder images. */
export interface MovieNode {
  kind: 'movie'
  id: string
  directory: string
  name: string
  year: number | null
  videos: Array<{ path: string; nfo: NfoState; nfoPath: string }>
  extras: string[]
  images: ImageState[]
}

/** A video file under the unmatched folder. */
export interface UnmatchedNode {
  kind: 'unmatched'
  id: string
  path: string
  sizeBytes: number
  /**
   * Why it was not organized: its name fits no pattern, it fits the content type the settings leave out, or
   * it is recognized now.
   */
  reason: 'noPattern' | 'otherType' | 'recognized'
  /** A title read from the file name, empty when there is none. */
  titleGuess: string
}

/** A scan of one library folder: the nodes plus per-entry problems, or why the folder could not be scanned. */
export type LibraryScanResult<T> =
  | { kind: 'ok'; nodes: T[]; warnings: Array<{ path: string; reason: string }> }
  | { kind: 'error'; reason: string }
