import type { AudioEdit } from './audioTracks.ts'
import type { ExplorerFields } from './metadata/explorerFields.ts'
import type { EpisodeMetadata, MovieMetadata } from './metadata/mediaMetadata.ts'
import type { WindowsPropertyValues } from './metadata/windowsPropertyStore.ts'

export type MediaType = 'Movie' | 'MovieExtra' | 'TV'

export interface ParsedMovie {
  mediaType: 'Movie' | 'MovieExtra'
  title: string
  year: number
  folderName: string
  targetBaseName: string
  confidence: 'High' | 'Medium'
  warning: string
}

export interface ParsedTvEpisode {
  mediaType: 'TV'
  title: string
  year: number | null
  season: number
  episode: number
  episodeEnd: number | null
  folderName: string
  seasonFolder: string
  targetBaseName: string
  confidence: 'High' | 'Medium'
  warning: string
}

export type ParsedMedia = ParsedMovie | ParsedTvEpisode

export type PlanAction =
  | 'Move'
  | 'MoveSidecar'
  | 'MoveUnmatched'
  | 'Skip'
  | 'Review'
  | 'None'
  | 'RemoveDirectory'
  | 'WriteTags'
  | 'WriteNfo'
  | 'SaveArtwork'
  | 'EditAudio'

export type PlanStatus =
  | 'Planned'
  | 'Skipped'
  | 'NeedsReview'
  | 'AlreadyCorrect'
  | 'Conflict'
  | 'Moved'
  | 'Failed'
  | 'Removed'
  | 'Written'
  | 'Restored'

export type RunMode = 'Apply' | 'Tag' | 'Assign' | 'Audio'

export type PlanScope = 'organize' | 'tagInPlace'

/** Which existing .nfo and image files a plan replaces: none, only those plexmo wrote, or all. */
export type OverwriteMode = 'none' | 'own' | 'all'

export interface MatroskaTagsPayload {
  kind: 'matroskaTags'
  segmentTitle: string
  tagsXml: string
  coverUrl: string | null
  /** Display only in the plan detail; never logged or written. */
  fields: ExplorerFields
}

export interface Mp4PropertiesPayload {
  kind: 'mp4Properties'
  values: WindowsPropertyValues
  expectedTitle: string
  fields: ExplorerFields
}

export interface NfoPayload {
  kind: 'nfo'
  content: string
  videoPath: string | null
  /**
   * What the writer may replace: `no` nothing, `own` an existing .nfo that plexmo wrote (checked again at
   * write time), `any` every existing .nfo. A replaced .nfo goes to the run's backup folder first.
   */
  overwrite: 'no' | 'own' | 'any'
}

export interface ArtworkPayload {
  kind: 'artwork'
  url: string
  hidden: boolean
  previewUrl: string
  /** True when an existing image is replaced; the old one goes to the run's backup folder first. */
  overwrite: boolean
}

/** A change of the audio tracks inside a video. */
export interface AudioPayload {
  kind: 'audio'
  edit: AudioEdit
}

export type MetadataPayload = MatroskaTagsPayload | Mp4PropertiesPayload | NfoPayload | ArtworkPayload | AudioPayload

export interface PlanRow {
  runId: string
  timestamp: string
  mode: RunMode
  action: PlanAction
  mediaType: MediaType | 'Unknown' | 'Sidecar' | 'Directory'
  source: string
  destination: string
  status: PlanStatus
  confidence: 'High' | 'Medium' | 'Low' | ''
  reason: string
  payload?: MetadataPayload
  /** Where the file this row replaced was moved before the write. */
  backupPath?: string
  /** Sources of the videos this row belongs to; set by the plan builder, in memory only, never logged. */
  videoSources?: readonly string[]
  /** Which episode a TV video row is; set by the plan builder, in memory only, never logged. */
  episode?: EpisodeRef
}

/** What a running metadata write is doing right now, when the plain "working" is not enough. */
export type StepActivity =
  | { kind: 'rewriting'; percent: number }
  | { kind: 'checking' }
  | { kind: 'replacing' }
  | { kind: 'waitingForFile' }

/** The show folder name, season and episode numbers of a TV video. */
export interface EpisodeRef {
  show: string
  season: number
  episode: number
  episodeEnd: number | null
}

/** Set when the user chose the title: an extra suffix and the ids in the old name then do not count. */
interface TitleChoice {
  isAssigned?: true
}

export type TmdbMatch =
  | (TitleChoice & { kind: 'movie'; title: string; year: number; metadata: MovieMetadata | null })
  | (TitleChoice & {
      kind: 'tv'
      title: string
      year: number | null
      episodeTitle?: string
      /** Stand in for the numbers of the file name, which then needs none. */
      numbers?: Pick<EpisodeRef, 'season' | 'episode'>
      /** The show's folder that is already on disk, used as it is. */
      folderName?: string
      metadata: EpisodeMetadata | null
    })

export interface EnrichmentProgress {
  done: number
  total: number
}
