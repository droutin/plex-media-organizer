import type { Assignment } from '../core/assignPlan.ts'
import type { AudioEdit } from '../core/audioTracks.ts'
import type { ResolvedConfig } from '../core/config.ts'
import { MODE_LABELS } from '../core/modeLabels.ts'
import type { PlanRow, RunMode } from '../core/types.ts'
import type { UndoRow } from '../core/undoPlan.ts'
import type { AudioApplyRequest, PlanPlace, PreparedPlace, UndoPreview, WaitingRun } from './protocol.ts'

/** What a run applies, together with the config it was built from. */
export type Plan = {
  place: PlanPlace
  mode: RunMode
  runId: string
  timestamp: string
  rows: PlanRow[]
  config: ResolvedConfig
}

/** The plan of one assigned video the user has seen; `assignment` builds it again when its turn comes. */
export type AssignedPlan = Plan & {
  place: Extract<PlanPlace, { slot: 'unmatched' }>
  previewId: string
  assignment: Assignment
  destination: string
}

/** What a run was confirmed with. An inbox or library plan stays in its slot and is only named here. */
export type QueuedWork =
  | { kind: 'prepared'; place: PreparedPlace; planId: string; excludedKeys: string[]; videos: number }
  | { kind: 'assign'; plan: AssignedPlan }
  | { kind: 'audio'; tab: AudioApplyRequest['tab']; edits: AudioEdit[]; config: ResolvedConfig }
  | { kind: 'undo'; preview: UndoPreview; steps: UndoRow[] }

export type QueueEntry = { id: string; state: WaitingRun['state']; work: QueuedWork }

/** The runs that have not begun, oldest first; one that could not begin stays until it is removed. */
export class RunQueue {
  private entries: QueueEntry[] = []

  add(work: QueuedWork): string {
    const id = crypto.randomUUID()
    this.entries.push({ id, state: { kind: 'waiting' }, work })
    return id
  }

  /** Marks the oldest waiting entry as starting; it stays in the list until it is removed. */
  startOldest(): QueueEntry | undefined {
    const entry = this.entries.find(({ state }) => state.kind === 'waiting')
    if (entry !== undefined) entry.state = { kind: 'starting' }
    return entry
  }

  fail(id: string, reason: string): void {
    const entry = this.entries.find((candidate) => candidate.id === id)
    if (entry !== undefined) entry.state = { kind: 'failed', reason }
  }

  /** False when the entry is not in the list any more. */
  remove(id: string): boolean {
    const before = this.entries.length
    this.entries = this.entries.filter((entry) => entry.id !== id)
    return this.entries.length < before
  }

  /** Empties the list and returns the entries that will not begin because of it. */
  clear(): QueueEntry[] {
    const dropped = this.pendingEntries()
    this.entries = []
    return dropped
  }

  /** The work that is still to begin; a failed entry is not. */
  pending(): QueuedWork[] {
    return this.pendingEntries().map(({ work }) => work)
  }

  view(): WaitingRun[] {
    return this.entries.map(({ id, state, work }) => ({ id, state, what: whatOf(work) }))
  }

  private pendingEntries(): QueueEntry[] {
    return this.entries.filter(({ state }) => state.kind !== 'failed')
  }
}

/** One line about the work for the errors log. */
export function describeWork(work: QueuedWork): string {
  switch (work.kind) {
    case 'prepared':
      return `${MODE_LABELS[work.place.slot === 'inbox' ? 'Apply' : 'Tag']}, počet videí: ${work.videos}`
    case 'assign':
      return `${MODE_LABELS.Assign}, ${work.plan.assignment.video}`
    case 'audio':
      return `${MODE_LABELS.Audio}, ${work.edits.map((edit) => edit.video).join(', ')}`
    case 'undo':
      return `Vrátiť beh, ${work.preview.logPath}`
  }
}

function whatOf(work: QueuedWork): WaitingRun['what'] {
  switch (work.kind) {
    case 'prepared': {
      const { place, videos, excludedKeys } = work
      return place.slot === 'inbox'
        ? { kind: 'inbox', videos, excludedKeys }
        : { kind: 'library', tab: place.tab, overwrite: place.overwrite, videos, excludedKeys }
    }
    case 'assign':
      return { kind: 'assign', tab: work.plan.place.tab, source: work.plan.assignment.video, destination: work.plan.destination }
    case 'audio':
      return { kind: 'audio', tab: work.tab, edits: work.edits }
    case 'undo':
      return { kind: 'undo', logPath: work.preview.logPath, mode: work.preview.mode }
  }
}
