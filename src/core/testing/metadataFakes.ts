import { loadJsonFixture } from '../metadata/fixtures/fixtures.ts'
import {
  episodeMetadataFromTmdb,
  movieMetadataFromTmdb,
  showMetadataFromTmdb,
  type EpisodeMetadata,
  type MovieMetadata,
  type ShowMetadata,
} from '../metadata/mediaMetadata.ts'
import { buildExplorerFields, type ExplorerFields } from '../metadata/explorerFields.ts'
import type { MetadataEnvironment } from '../metadata/metadataEnvironment.ts'
import type { MetadataWriter } from '../metadata/metadataWriter.ts'
import { TmdbMovieDetailsSchema, TmdbSeasonSchema, TmdbTvDetailsSchema } from '../tmdbSchemas.ts'

export function matrixMetadata(): MovieMetadata {
  return movieMetadataFromTmdb(TmdbMovieDetailsSchema.parse(loadJsonFixture('tmdb-movie-603.json')))
}

export function matrixFields(): ExplorerFields {
  return buildExplorerFields(matrixMetadata())
}

export function thronesShowMetadata(): ShowMetadata {
  return showMetadataFromTmdb(TmdbTvDetailsSchema.parse(loadJsonFixture('tmdb-tv-1399.json')))
}

export function thronesEpisodeMetadata(firstEpisode = 1, lastEpisode: number | null = null): EpisodeMetadata {
  const season = TmdbSeasonSchema.parse(loadJsonFixture('tmdb-season-1399-1.json'))
  const metadata = episodeMetadataFromTmdb(thronesShowMetadata(), season, firstEpisode, lastEpisode)
  if (!metadata) throw new Error(`fixture season has no episodes ${firstEpisode}-${lastEpisode}`)
  return metadata
}

export function fakeMetadataEnvironment(overrides: Partial<MetadataEnvironment> = {}): MetadataEnvironment {
  return {
    mkvToolNixAvailable: true,
    mkvPropertyHandler: 'icaros',
    isPlexmoNfo: () => false,
    isMoovBeforeMdat: () => false,
    ...overrides,
  }
}

export function fakeMetadataWriter(overrides: Partial<MetadataWriter> = {}): MetadataWriter {
  return {
    writeMatroskaTags: async () => ({ status: 'Written', reason: '', backupPath: null }),
    writeMp4Properties: async () => ({ status: 'Written', reason: '', backupPath: null }),
    writeNfo: async () => ({ status: 'Written', reason: '', backupPath: null }),
    saveArtwork: async () => ({ status: 'Written', reason: '', backupPath: null }),
    editAudio: async () => ({ status: 'Written', reason: '', backupPath: null }),
    dispose: async () => undefined,
    ...overrides,
  }
}
