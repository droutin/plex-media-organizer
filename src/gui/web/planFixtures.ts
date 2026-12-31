import type { PlanItem } from '../../core/planItems.ts'
import type { PlanAction, PlanStatus } from '../../core/types.ts'
import type { ApplyEvent, PlanRowView } from '../protocol.ts'
import { initialRunState, reduceApply, type RunState } from './runState.ts'

/** The plan of the design pictures: 2 movies, 8 and 4 episodes of two shows; one episode needs review. */
export const PICTURE_ITEMS: PlanItem[] = [
  movie('Arrival', true),
  movie('Dune', true),
  ...[7, 8, 9, 10, 11, 12, 13, 14].map((episode) => video('The Mentalist (2008)', 1, episode, true)),
  ...[1, 2, 3].map((episode) => video('The Bear (2022)', 3, episode, false)),
  { ...video('The Bear (2022)', 3, 4, false), status: 'NeedsReview', steps: [], reason: 'Cieľ už existuje.' },
]

export function pictureKey(name: string): string {
  return `D:\\Not Sorted\\${name}.mkv`
}

function movie(name: string, hasSidecar: boolean): PlanItem {
  const key = pictureKey(name)
  const actions: PlanAction[] = ['Move', ...(hasSidecar ? (['MoveSidecar'] as const) : []), 'WriteTags', 'WriteNfo', 'SaveArtwork']
  return {
    key,
    kind: 'video',
    name: `${name}.mkv`,
    title: name,
    posterUrl: null,
    from: `${name}.mkv`,
    folder: name,
    status: 'Planned',
    reason: '',
    notes: [],
    steps: actions.map((action) => ({ action, count: 1 })),
    sources: [key],
    episode: null,
  }
}

function video(show: string, season: number, episode: number, hasSidecar: boolean): PlanItem {
  const name = `E${String(episode).padStart(2, '0')}`
  return {
    ...movie(`${show} ${name}`, hasSidecar),
    title: `Diel ${episode}`,
    episode: { show, season, episode, episodeEnd: null },
  }
}

const LEFT_OUT = 'The Bear (2022) E02'

/** A run of {@link PICTURE_ITEMS} with one episode left out, as the events tell it. */
export function pictureRun(): RunState {
  return reduceApply(initialRunState('apply'), {
    type: 'started',
    startedAt: '2026-12-31T13:20:00.000Z',
    items: PICTURE_ITEMS,
    excludedSources: [pictureKey(LEFT_OUT)],
  })
}

/** The names of the videos the run works through, in order. */
export const RUN_ORDER = PICTURE_ITEMS.filter((item) => item.steps.length > 0 && item.key !== pictureKey(LEFT_OUT)).map((item) =>
  item.name.replace('.mkv', ''),
)

function rowView(name: string, action: PlanAction, status: PlanStatus, reason: string): PlanRowView {
  return { action, mediaType: 'TV', source: pictureKey(name), destination: pictureKey(name), status, confidence: 'High', reason }
}

export function send(state: RunState, ...events: ApplyEvent[]): RunState {
  return events.reduce(reduceApply, state)
}

export function startStep(state: RunState, name: string, action: PlanAction): RunState {
  return send(state, { type: 'step', index: 0, total: 1, itemKey: pictureKey(name), row: rowView(name, action, 'Planned', '') })
}

export function endStep(state: RunState, name: string, action: PlanAction, status?: PlanStatus, reason = '', isLeftOut = false): RunState {
  const done = action === 'Move' || action === 'MoveSidecar' ? 'Moved' : 'Written'
  const row = rowView(name, action, status ?? done, reason)
  return send(state, { type: 'row', index: 0, total: 1, itemKey: pictureKey(name), row, isLeftOut })
}

function actionsOf(name: string): PlanAction[] {
  return PICTURE_ITEMS.find((item) => item.key === pictureKey(name))!.steps.map((step) => step.action)
}

/** Every step of the videos, written. */
export function finish(state: RunState, ...names: string[]): RunState {
  return names.reduce((run, name) => actionsOf(name).reduce((next, action) => endStep(startStep(next, name, action), name, action), run), state)
}

/** The stopped run's rows of videos it never started. */
export function leaveOut(state: RunState, ...names: string[]): RunState {
  return names.reduce(
    (run, name) => actionsOf(name).reduce((next, action) => endStep(next, name, action, 'Skipped', '', true), run),
    state,
  )
}

export function end(state: RunState, cancelled = false): RunState {
  return send(state, {
    type: 'done',
    endedAt: '2026-12-31T13:32:00.000Z',
    logPath: 'D:\\logs\\a.csv',
    summary: [],
    cancelled,
    finishedVideos: 0,
    remainingVideos: 0,
  })
}

/** Picture 4.1: six videos done, the tags of The Mentalist E11 are being written. */
export function runningRun(): RunState {
  const name = 'The Mentalist (2008) E11'
  let run = finish(pictureRun(), ...RUN_ORDER.slice(0, 6))
  run = endStep(startStep(run, name, 'Move'), name, 'Move')
  run = endStep(startStep(run, name, 'MoveSidecar'), name, 'MoveSidecar')
  return send(startStep(run, name, 'WriteTags'), { type: 'activity', activity: { kind: 'rewriting', percent: 40 } })
}
