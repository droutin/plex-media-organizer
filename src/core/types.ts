import type { EpisodeMetadata, MovieMetadata } from './metadata/mediaMetadata.ts'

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

export type PlanStatus =
  | 'Planned'
  | 'Skipped'
  | 'NeedsReview'
  | 'AlreadyCorrect'
  | 'Conflict'
  | 'Moved'
  | 'Failed'
  | 'Removed'

export type RunMode = 'Preview' | 'Apply'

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
}

export type TmdbMatch =
  | { kind: 'movie'; title: string; year: number; metadata: MovieMetadata | null }
  | { kind: 'tv'; title: string; year: number | null; episodeTitle?: string; metadata: EpisodeMetadata | null }

export interface EnrichmentProgress {
  done: number
  total: number
}
