import { z } from 'zod'
import type { Assignment, TmdbTitle } from '../core/assignPlan.ts'
import { audioEditSchema, audioTrackSchema } from '../core/audioTracks.ts'
import type { ConfigProblem } from '../core/configCheck.ts'
import type { ConfigDraft } from '../core/configFields.ts'
import { unfinishedRunSchema } from '../core/unfinishedRun.ts'
import type { ExplorerFieldEntry } from '../core/metadata/explorerFields.ts'
import type { PlanItemDetail } from '../core/planDetail.ts'
import type { PlanItem } from '../core/planItems.ts'
import type { ProcessDetail, ProcessEntry } from '../core/runHistory.ts'
import {
  crashedRunSchema,
  doneRunSchema,
  runStartSchema,
  stoppedRunSchema,
  undoInfoSchema,
  undoSummarySchema,
} from '../core/runRecord.ts'
import type {
  EpisodeNode,
  ImageState,
  LibraryScanResult,
  MovieNode,
  NfoState,
  ShowNode,
  UnmatchedNode,
} from '../core/library/libraryTypes.ts'
import type { VideoTags } from '../core/library/videoTags.ts'
import type { ControlState } from '../core/runControl.ts'
import type { OverwriteMode, PlanAction, PlanRow, PlanStatus, RunMode, StepActivity } from '../core/types.ts'
import type { UndoRow } from '../core/undoPlan.ts'

/** Compiles only when `List` names every member of `Union`, so a new member breaks the build. */
type AssertComplete<Union, List extends readonly Union[]> = [Exclude<Union, List[number]>] extends [never] ? true : never

const PLAN_STATUSES = [
  'Planned', 'Skipped', 'NeedsReview', 'AlreadyCorrect', 'Conflict', 'Moved', 'Failed', 'Removed', 'Written', 'Restored',
] as const satisfies readonly PlanStatus[]
const planStatusesComplete: AssertComplete<PlanStatus, typeof PLAN_STATUSES> = true
const planStatusSchema = z.enum(PLAN_STATUSES)

const PLAN_ACTIONS = [
  'Move', 'MoveSidecar', 'MoveUnmatched', 'Skip', 'Review', 'None', 'RemoveDirectory', 'WriteTags', 'WriteNfo', 'SaveArtwork',
  'EditAudio',
] as const satisfies readonly PlanAction[]
const planActionsComplete: AssertComplete<PlanAction, typeof PLAN_ACTIONS> = true
const planActionSchema = z.enum(PLAN_ACTIONS)

const RUN_MODES = ['Apply', 'Tag', 'Assign', 'Audio'] as const satisfies readonly RunMode[]
const runModesComplete: AssertComplete<RunMode, typeof RUN_MODES> = true
const runModeSchema = z.enum(RUN_MODES)

const MEDIA_TYPES = [
  'Movie', 'MovieExtra', 'TV', 'Unknown', 'Sidecar', 'Directory',
] as const satisfies readonly PlanRow['mediaType'][]
const mediaTypesComplete: AssertComplete<PlanRow['mediaType'], typeof MEDIA_TYPES> = true

const CONFIDENCES = ['High', 'Medium', 'Low', ''] as const satisfies readonly PlanRow['confidence'][]
const confidencesComplete: AssertComplete<PlanRow['confidence'], typeof CONFIDENCES> = true

const UNDO_KINDS = ['move', 'delete', 'restore'] as const satisfies readonly UndoRow['kind'][]
const undoKindsComplete: AssertComplete<UndoRow['kind'], typeof UNDO_KINDS> = true

const UNDO_STATUSES = [
  'Pending', 'Skipped', 'Conflict', 'Moved', 'Deleted', 'Restored', 'Failed',
] as const satisfies readonly UndoRow['status'][]
const undoStatusesComplete: AssertComplete<UndoRow['status'], typeof UNDO_STATUSES> = true
const undoStatusSchema = z.enum(UNDO_STATUSES)

const CONTENT_TYPES = ['Auto', 'Movies', 'TV'] as const satisfies readonly ConfigDraft['contentType'][]
const contentTypesComplete: AssertComplete<ConfigDraft['contentType'], typeof CONTENT_TYPES> = true

/** Display fields of a plan row; of the payloads the browser sees only an audio edit, which it made itself. */
export const planRowViewSchema = z.object({
  action: planActionSchema,
  mediaType: z.enum(MEDIA_TYPES),
  source: z.string(),
  destination: z.string(),
  status: planStatusSchema,
  confidence: z.enum(CONFIDENCES),
  reason: z.string(),
  /** What an `EditAudio` row changes; a page that joins the run knows it only from here. */
  audioEdit: audioEditSchema.optional(),
})
export type PlanRowView = z.infer<typeof planRowViewSchema>

const planItemSchema = z.object({
  key: z.string(),
  kind: z.enum(['video', 'folder', 'other']),
  name: z.string(),
  title: z.string(),
  posterUrl: z.string().nullable(),
  from: z.string(),
  folder: z.string(),
  status: planStatusSchema,
  reason: z.string(),
  notes: z.array(z.string()),
  steps: z.array(z.object({ action: planActionSchema, count: z.number() })),
  episode: z
    .object({ show: z.string(), season: z.number(), episode: z.number(), episodeEnd: z.number().nullable() })
    .nullable(),
}) satisfies z.ZodType<PlanItem>

/** One reversible step of an undo run. */
export const undoRowSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('move'),
    source: z.string(),
    destination: z.string(),
    status: undoStatusSchema,
    reason: z.string(),
  }),
  z.object({ kind: z.literal('delete'), path: z.string(), status: undoStatusSchema, reason: z.string() }),
  z.object({
    kind: z.literal('restore'),
    target: z.string(),
    backupPath: z.string(),
    status: undoStatusSchema,
    reason: z.string(),
  }),
]) satisfies z.ZodType<UndoRow>

/** Editable organizer settings as the browser sends and receives them. */
export const configDraftSchema = z.object({
  sourcePath: z.string(),
  moviesPath: z.string(),
  tvShowsPath: z.string(),
  unmatchedPath: z.string(),
  logsPath: z.string(),
  contentType: z.enum(CONTENT_TYPES),
  includeSidecars: z.boolean(),
  includeExactArtworkSidecars: z.boolean(),
  keepQualityTags: z.boolean(),
  skipSamples: z.boolean(),
  minimumVideoSizeMB: z.number(),
  moveUnmatched: z.boolean(),
  removeEmptyFolders: z.boolean(),
  enableOnlineLookup: z.boolean(),
  tmdbApiKey: z.string(),
  tmdbCachePath: z.string(),
  writeFileTags: z.boolean(),
  writeNfo: z.boolean(),
  downloadArtwork: z.boolean(),
  embedCoverArt: z.boolean(),
  mkvToolNixPath: z.string(),
}) satisfies z.ZodType<ConfigDraft>

export const PLAN_SLOTS = ['inbox', 'library', 'unmatched'] as const
export const planSlotSchema = z.enum(PLAN_SLOTS)
export type PlanSlot = z.infer<typeof planSlotSchema>

/** The slots whose plan a run prepares and the user reviews; an assigned video has only a preview. */
export const preparedSlotSchema = planSlotSchema.exclude(['unmatched'])
export type PreparedSlot = z.infer<typeof preparedSlotSchema>

const LIBRARY_TABS = ['movies', 'shows', 'unmatched'] as const
export const libraryTabSchema = z.enum(LIBRARY_TABS)
export type LibraryTab = z.infer<typeof libraryTabSchema>

/** The tabs of the library itself: a library plan and an audio edit start there, and an assigned video goes there. */
const planTabSchema = libraryTabSchema.exclude(['unmatched'])

/** The library tab an assigned video ends up in. */
export const ASSIGN_TABS = { movie: 'movies', episode: 'shows' } as const satisfies Record<Assignment['media']['kind'], LibraryTab>

/** The overwrite modes the GUI can ask for; `own` is what an organize plan uses. */
const GUI_OVERWRITE_MODES = ['none', 'all'] as const satisfies readonly OverwriteMode[]
const guiOverwriteSchema = z.enum(GUI_OVERWRITE_MODES)

export const planRequestSchema = z.object({ refresh: z.boolean() })

/** Which outputs a library plan writes: NFO files, images, and tags inside the video files. */
const planOutputsSchema = z
  .object({ nfo: z.boolean(), artwork: z.boolean(), tags: z.boolean() })
  .refine((outputs) => outputs.nfo || outputs.artwork || outputs.tags, { message: 'Vyber aspoň jeden výstup.' })
export type PlanOutputs = z.infer<typeof planOutputsSchema>

export const libraryPlanRequestSchema = z.object({
  /** Where a refreshed page shows this plan and its run. */
  tab: planTabSchema,
  videos: z.array(z.string()),
  overwrite: guiOverwriteSchema,
  refresh: z.boolean(),
  outputs: planOutputsSchema,
})
export type LibraryPlanRequest = z.infer<typeof libraryPlanRequestSchema>

/** The first message of the presence socket; the tab sends the id back with its goodbye. */
export const presenceSchema = z.object({ connection: z.string() })

export const presenceLeaveRequestSchema = presenceSchema

export const planCloseRequestSchema = z.object({ slot: planSlotSchema })

/** The plan is named, so a run never applies another plan than the one on the screen. */
export const applyRequestSchema = z.object({ slot: preparedSlotSchema, planId: z.string(), excludedKeys: z.array(z.string()) })
export type ApplyRequest = z.infer<typeof applyRequestSchema>

/** The answer to every request that starts a run: the run has this id from the queue to its end. */
export const startedRunSchema = z.object({ id: z.string() })
export type StartedRun = z.infer<typeof startedRunSchema>

/** Pauses, resumes or cancels the named run and no other. */
export const runControlRequestSchema = z.object({ run: z.string() })

export const waitingRemoveRequestSchema = z.object({ id: z.string() })

/** A run log to show, preview or undo; the undo names it so it never runs another log's preview. */
export const undoRequestSchema = z.object({ logPath: z.string() })

export const planDetailRequestSchema = z.object({ slot: preparedSlotSchema, source: z.string() })

const tmdbIdSchema = z.int().positive()
const querySchema = z.string().trim().min(1)

const assignmentSchema = z.object({
  video: z.string(),
  media: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('movie'), tmdbId: tmdbIdSchema }),
    z.object({
      kind: z.literal('episode'),
      tmdbId: tmdbIdSchema,
      // season 0 holds the specials
      season: z.int().nonnegative(),
      episode: z.int().positive(),
      query: querySchema,
    }),
  ]),
}) satisfies z.ZodType<Assignment>

export const assignSearchRequestSchema = z.object({ kind: z.enum(['movie', 'episode']), query: querySchema })
export type AssignSearchRequest = z.infer<typeof assignSearchRequestSchema>

export const tmdbTitlesSchema = z.array(
  z.object({ id: z.number(), title: z.string(), originalTitle: z.string().nullable(), year: z.number().nullable() }),
) satisfies z.ZodType<TmdbTitle[]>

export const assignPreviewRequestSchema = z.object({ assignment: assignmentSchema })

/** The plan of an assigned video, or why TMDb has not enough to name it. */
export const assignPreviewSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('ready'),
    previewId: z.string(),
    /** Full paths of the video. */
    source: z.string(),
    destination: z.string(),
    /** Taken targets of the video and its companions; a companion with a taken one stays where it is. */
    conflicts: z.array(z.string()),
    /** Files that move with the video. */
    companions: z.number(),
    episodeCount: z.number().nullable(),
    episodeName: z.string().nullable(),
  }),
  z.object({ kind: z.literal('notFound') }),
  z.object({ kind: z.literal('noYear') }),
  z.object({ kind: z.literal('noSeason') }),
  z.object({ kind: z.literal('noEpisode'), episodeCount: z.number() }),
])
export type AssignPreview = z.infer<typeof assignPreviewSchema>

/** The preview is named, so a run never moves another video than the one on the screen. */
export const assignApplyRequestSchema = z.object({ previewId: z.string() })

export const audioApplyRequestSchema = z.object({ tab: planTabSchema, edits: z.array(audioEditSchema) })
export type AudioApplyRequest = z.infer<typeof audioApplyRequestSchema>

const nfoIdsSchema = z.object({ tmdb: z.string().optional(), tvdb: z.string().optional(), imdb: z.string().optional() })

const nfoStateSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('missing') }),
  z.object({ kind: z.literal('unreadable'), reason: z.string() }),
  z.object({
    kind: z.literal('read'),
    own: z.boolean(),
    title: z.string().nullable(),
    year: z.number().nullable(),
    plot: z.string().nullable(),
    ids: nfoIdsSchema,
  }),
]) satisfies z.ZodType<NfoState>

const imageStateSchema = z.object({
  fileName: z.string(),
  path: z.string(),
  present: z.boolean(),
}) satisfies z.ZodType<ImageState>

const episodeNodeSchema = z.object({
  kind: z.literal('episode'),
  id: z.string(),
  videoPath: z.string(),
  season: z.number(),
  episode: z.number(),
  episodeEnd: z.number().nullable(),
  label: z.string(),
  nfo: nfoStateSchema,
  nfoPath: z.string(),
  thumb: imageStateSchema,
}) satisfies z.ZodType<EpisodeNode>

const showNodeSchema = z.object({
  kind: z.literal('show'),
  id: z.string(),
  directory: z.string(),
  name: z.string(),
  year: z.number().nullable(),
  nfo: nfoStateSchema,
  nfoPath: z.string(),
  images: z.array(imageStateSchema),
  seasons: z.array(
    z.object({
      kind: z.literal('season'),
      id: z.string(),
      season: z.number(),
      poster: imageStateSchema,
      plexPoster: imageStateSchema.nullable(),
      episodes: z.array(episodeNodeSchema),
    }),
  ),
}) satisfies z.ZodType<ShowNode>

const movieNodeSchema = z.object({
  kind: z.literal('movie'),
  id: z.string(),
  directory: z.string(),
  name: z.string(),
  year: z.number().nullable(),
  videos: z.array(z.object({ path: z.string(), nfo: nfoStateSchema, nfoPath: z.string() })),
  extras: z.array(z.string()),
  images: z.array(imageStateSchema),
}) satisfies z.ZodType<MovieNode>

const unmatchedNodeSchema = z.object({
  kind: z.literal('unmatched'),
  id: z.string(),
  path: z.string(),
  sizeBytes: z.number(),
  reason: z.enum(['noPattern', 'otherType', 'recognized']),
  titleGuess: z.string(),
}) satisfies z.ZodType<UnmatchedNode>

function scanResultSchema<Node extends z.ZodType>(node: Node) {
  return z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('ok'),
      nodes: z.array(node),
      warnings: z.array(z.object({ path: z.string(), reason: z.string() })),
    }),
    z.object({ kind: z.literal('error'), reason: z.string() }),
  ])
}

/** One schema per library tab, so a client parses the scan it asked for. */
export const libraryScanSchemas = {
  movies: scanResultSchema(movieNodeSchema) satisfies z.ZodType<LibraryScanResult<MovieNode>>,
  shows: scanResultSchema(showNodeSchema) satisfies z.ZodType<LibraryScanResult<ShowNode>>,
  unmatched: scanResultSchema(unmatchedNodeSchema) satisfies z.ZodType<LibraryScanResult<UnmatchedNode>>,
}
export type LibraryScan = LibraryScanResult<MovieNode> | LibraryScanResult<ShowNode> | LibraryScanResult<UnmatchedNode>

const explorerFieldEntrySchema = z.object({ label: z.string(), value: z.string() }) satisfies z.ZodType<ExplorerFieldEntry>

const tagsDetailSchema = z.discriminatedUnion('container', [
  z.object({
    container: z.literal('MKV'),
    title: z.string(),
    fields: z.array(explorerFieldEntrySchema),
    coverUrl: z.string().nullable(),
    status: planStatusSchema,
    reason: z.string(),
  }),
  z.object({
    container: z.literal('MP4'),
    title: z.string(),
    fields: z.array(explorerFieldEntrySchema),
    status: planStatusSchema,
    reason: z.string(),
  }),
])

/** What one video will look like after the run, as the plan detail endpoint answers it. */
export const planItemDetailSchema = z.object({
  row: planRowViewSchema.omit({ confidence: true }),
  name: z.object({ from: z.string(), to: z.string() }),
  folder: z.object({ from: z.string(), to: z.string() }),
  tags: tagsDetailSchema.nullable(),
  nfos: z.array(
    z.object({ destination: z.string(), content: z.string(), previous: z.string().nullable(), status: planStatusSchema, reason: z.string() }),
  ),
  artwork: z.array(
    z.object({
      itemKey: z.string(),
      fileName: z.string(),
      destination: z.string(),
      previewUrl: z.string(),
      previousPath: z.string().nullable(),
      hidden: z.boolean(),
      status: planStatusSchema,
      reason: z.string(),
    }),
  ),
  sidecars: z.array(z.object({ itemKey: z.string(), source: z.string(), destination: z.string(), status: planStatusSchema, reason: z.string() })),
}) satisfies z.ZodType<PlanItemDetail>

export const videoRequestSchema = z.object({ video: z.string() })

export const nfoTextRequestSchema = z.object({ path: z.string() })

export const nfoTextSchema = z.object({ text: z.string() })

export const videoTagsSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('ok'),
    container: z.enum(['MKV', 'MP4']),
    fields: z.array(z.object({ label: z.string(), value: z.string() })),
    other: z.array(z.object({ name: z.string(), value: z.string() })),
    hasCover: z.boolean().nullable(),
    audio: z.union([z.array(audioTrackSchema), z.literal('toolMissing')]).nullable(),
  }),
  z.object({ kind: z.literal('toolMissing') }),
  z.object({ kind: z.literal('unsupported') }),
  z.object({ kind: z.literal('failed'), reason: z.string() }),
]) satisfies z.ZodType<VideoTags>

export const errorCodeSchema = z.enum([
  'busy', 'wrong-state', 'config-missing', 'tag-not-configured', 'bad-request', 'unknown-source', 'unknown-log',
  'plan-changed', 'removed', 'tmdb-off', 'tmdb-failed', 'internal',
])
export type ErrorCode = z.infer<typeof errorCodeSchema>

/** Failure sent as an HTTP body or as the last member of a stream. */
export const errorMessageSchema = z.object({ type: z.literal('error'), code: errorCodeSchema, message: z.string() })
export type ErrorMessage = z.infer<typeof errorMessageSchema>

const planSummarySchema = z.array(z.tuple([planStatusSchema, z.number()]))

/** Which plan a run builds, and for a library plan the tab and mode it was asked with. */
const preparedPlaceSchema = z.discriminatedUnion('slot', [
  z.object({ slot: z.literal('inbox') }),
  z.object({ slot: z.literal('library'), tab: planTabSchema, overwrite: guiOverwriteSchema }),
])
export type PreparedPlace = z.infer<typeof preparedPlaceSchema>

/** The items of a plan held in one slot; `planId` changes with every plan prepared for it, and `place` may too. */
export const planItemsSchema = z.object({ planId: z.string(), place: preparedPlaceSchema, mode: runModeSchema, items: z.array(planItemSchema) })
export type PlanItems = z.infer<typeof planItemsSchema>

const stepActivitySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('rewriting'), percent: z.number() }),
  z.object({ kind: z.literal('checking') }),
  z.object({ kind: z.literal('replacing') }),
  z.object({ kind: z.literal('waitingForFile') }),
]) satisfies z.ZodType<StepActivity>

const CONTROL_STATES = ['running', 'paused', 'cancelling'] as const satisfies readonly ControlState[]
const controlStatesComplete: AssertComplete<ControlState, typeof CONTROL_STATES> = true

/** Sent when the user pauses, resumes or cancels; a run without one is running. */
const controlEventSchema = z.object({ type: z.literal('control'), state: z.enum(CONTROL_STATES) })

export const planEventSchema = z.discriminatedUnion('type', [
  /** The first event of a plan in preparation: the id it is paused and cancelled by. */
  z.object({ type: z.literal('started'), runId: z.string() }),
  z.object({ type: z.literal('progress'), done: z.number(), total: z.number() }),
  planItemsSchema.extend({ type: z.literal('plan') }),
  controlEventSchema,
  z.object({ type: z.literal('cancelled') }),
  errorMessageSchema,
])
export type PlanEvent = z.infer<typeof planEventSchema>

export const applyEventSchema = z.discriminatedUnion('type', [
  /** The first event of a run: what it works on, for a page that no longer has the plan. */
  z.object({
    type: z.literal('started'),
    startedAt: z.iso.datetime(),
    items: z.array(planItemSchema),
    excludedKeys: z.array(z.string()),
  }),
  z.object({ type: z.literal('step'), index: z.number(), total: z.number(), itemKey: z.string(), row: planRowViewSchema }),
  z.object({ type: z.literal('activity'), activity: stepActivitySchema }),
  z.object({
    type: z.literal('row'),
    index: z.number(),
    total: z.number(),
    itemKey: z.string(),
    row: planRowViewSchema,
    isLeftOut: z.boolean(),
  }),
  controlEventSchema,
  z.object({ type: z.literal('finishing') }),
  z.object({
    type: z.literal('done'),
    endedAt: z.iso.datetime(),
    logPath: z.string(),
    summary: planSummarySchema,
    /** True when the run stopped before its last video. */
    cancelled: z.boolean(),
    finishedVideos: z.number(),
    remainingVideos: z.number(),
  }),
  errorMessageSchema,
])
export type ApplyEvent = z.infer<typeof applyEventSchema>

/** What an undo does: `videos` and `subtitles` are parts of `moves`, `retainedTagWrites` stay as they are. */
const undoCountsSchema = z.object({
  moves: z.number(),
  videos: z.number(),
  subtitles: z.number(),
  deletes: z.number(),
  restores: z.number(),
  retainedTagWrites: z.number(),
})

export const undoEventSchema = z.discriminatedUnion('type', [
  /** The first event of an undo: what it works on, for a page that has no preview. */
  z.object({
    type: z.literal('started'),
    startedAt: z.iso.datetime(),
    mode: runModeSchema,
    logPath: z.string(),
    counts: undoCountsSchema,
  }),
  z.object({ type: z.literal('row'), index: z.number(), total: z.number(), row: undoRowSchema, isLeftOut: z.boolean() }),
  controlEventSchema,
  z.object({
    type: z.literal('done'),
    endedAt: z.iso.datetime(),
    summary: undoSummarySchema,
    cancelled: z.boolean(),
  }),
  errorMessageSchema,
])
export type UndoEvent = z.infer<typeof undoEventSchema>

export type RunEvent = PlanEvent | ApplyEvent | UndoEvent

/** Which plan a run applies; the tab of an assigned video is the library it goes to. An audio edit has no plan under review. */
const planPlaceSchema = z.discriminatedUnion('slot', [
  ...preparedPlaceSchema.options,
  z.object({ slot: z.literal('unmatched'), tab: planTabSchema }),
  z.object({ slot: z.literal('audio'), tab: planTabSchema }),
])
export type PlanPlace = z.infer<typeof planPlaceSchema>

const activeRunSchema = z.union([
  z.intersection(z.object({ kind: z.literal('planning'), id: z.string() }), preparedPlaceSchema),
  z.intersection(z.object({ kind: z.literal('applying'), id: z.string() }), planPlaceSchema),
  z.object({ kind: z.literal('undoing'), id: z.string() }),
])
export type ActiveRun = z.infer<typeof activeRunSchema>

/** A run in the queue: what the user confirmed, and whether it waits, is being checked or could not begin. */
const waitingRunSchema = z.object({
  id: z.string(),
  state: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('waiting') }),
    z.object({ kind: z.literal('starting') }),
    z.object({ kind: z.literal('failed'), reason: z.string() }),
  ]),
  what: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('inbox'), videos: z.number(), excludedKeys: z.array(z.string()) }),
    z.object({
      kind: z.literal('library'),
      tab: planTabSchema,
      overwrite: guiOverwriteSchema,
      videos: z.number(),
      excludedKeys: z.array(z.string()),
    }),
    z.object({ kind: z.literal('assign'), tab: planTabSchema, source: z.string(), destination: z.string() }),
    z.object({ kind: z.literal('audio'), tab: planTabSchema, edits: z.array(audioEditSchema) }),
    z.object({ kind: z.literal('undo'), logPath: z.string(), mode: runModeSchema }),
  ]),
})
export type WaitingRun = z.infer<typeof waitingRunSchema>

export const undoPreviewSchema = z.object({
  logPath: z.string(),
  mode: runModeSchema,
  rows: z.array(undoRowSchema),
  counts: undoCountsSchema,
})
export type UndoPreview = z.infer<typeof undoPreviewSchema>

const processRunSchema = z.discriminatedUnion('kind', [
  doneRunSchema,
  stoppedRunSchema,
  crashedRunSchema,
  runStartSchema.extend({ kind: z.literal('interrupted') }),
  z.object({ kind: z.literal('legacy'), endedAt: z.iso.datetime(), isStopped: z.boolean(), failedSteps: z.number() }),
])

const processUndoSchema = z.discriminatedUnion('kind', [
  ...undoInfoSchema.options,
  z.object({ kind: z.literal('interrupted'), startedAt: z.iso.datetime() }),
])

export const processEntrySchema = z.object({
  logPath: z.string(),
  mode: runModeSchema,
  run: processRunSchema,
  undo: processUndoSchema.nullable(),
  undoBlock: z.enum(['undone', 'tagsOnly', 'audio', 'nothing', 'unreadable']).nullable(),
}) satisfies z.ZodType<ProcessEntry>

export const processDetailSchema = z.object({
  written: z.partialRecord(planActionSchema, z.number()),
  problems: z.array(z.object({ file: z.string(), action: planActionSchema, reason: z.string() })),
}) satisfies z.ZodType<ProcessDetail>

/** What the page shows on start: a run going on now, the ones behind it (oldest first), a run that never finished and where errors are written. */
export const statusSchema = z.object({
  errorsLogPath: z.string(),
  unfinishedRun: unfinishedRunSchema.nullable(),
  activeRun: activeRunSchema.nullable(),
  waiting: z.array(waitingRunSchema),
  quitting: z.boolean(),
})
export type Status = z.infer<typeof statusSchema>

/** `tmdbCacheFile` is the resolved cache path of the saved config, null when that config does not load. */
export const configStateSchema = z.object({ exists: z.boolean(), draft: configDraftSchema, tmdbCacheFile: z.string().nullable() })
export type ConfigState = z.infer<typeof configStateSchema>

const configProblemSchema = z.object({ key: configDraftSchema.keyof(), message: z.string() }) satisfies z.ZodType<ConfigProblem>

/** An `invalid` draft was not written. */
export const configSaveResultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('saved') }),
  z.object({ kind: z.literal('invalid'), errors: z.array(configProblemSchema) }),
])
export type ConfigSaveResult = z.infer<typeof configSaveResultSchema>

export function toPlanRowView(row: PlanRow): PlanRowView {
  return {
    action: row.action,
    mediaType: row.mediaType,
    source: row.source,
    destination: row.destination,
    status: row.status,
    confidence: row.confidence,
    reason: row.reason,
    ...(row.payload?.kind === 'audio' ? { audioEdit: row.payload.edit } : {}),
  }
}

export function encodeEvent(event: RunEvent): string {
  return `${JSON.stringify(event)}\n`
}

/** Yields each NDJSON line of the stream parsed with the schema; a line the schema rejects throws. */
export async function* readEvents<T>(stream: ReadableStream<Uint8Array>, schema: z.ZodType<T>): AsyncGenerator<T> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffered = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      buffered += decoder.decode(value, { stream: !done })
      const lines = buffered.split('\n')
      buffered = lines.pop() ?? ''
      for (const line of lines) if (line !== '') yield schema.parse(JSON.parse(line))
      if (done) break
    }
    if (buffered !== '') yield schema.parse(JSON.parse(buffered))
  } finally {
    reader.releaseLock()
  }
}
