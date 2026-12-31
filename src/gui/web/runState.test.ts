import { describe, expect, test } from 'bun:test'
import type { ApplyEvent, PlanRowView, UndoEvent } from '../protocol.ts'
import { initialRunState, reduceApply, reduceUndo } from './runState.ts'
import { controlText, currentStepView, runPhase, runStatus } from './runText.ts'

const row: PlanRowView = {
  action: 'WriteTags',
  mediaType: 'Movie',
  source: 'C:\\Inbox\\a.mkv',
  destination: 'C:\\Movies\\A (2020).mkv',
  status: 'Planned',
  confidence: 'High',
  reason: '',
}
const step: ApplyEvent = { type: 'step', index: 0, total: 3, itemKey: row.source, row }
const written: ApplyEvent = { type: 'row', index: 0, total: 3, itemKey: row.source, isLeftOut: false, row: { ...row, status: 'Written' } }
const rewriting = (percent: number): ApplyEvent => ({ type: 'activity', activity: { kind: 'rewriting', percent } })
const paused = { type: 'control', state: 'paused' } as const
const cancelling = { type: 'control', state: 'cancelling' } as const
const undone: UndoEvent = {
  type: 'row',
  index: 0,
  total: 2,
  isLeftOut: false,
  row: { kind: 'move', source: 'C:\\b', destination: 'C:\\a', status: 'Moved', reason: '' },
}

const applyAll = (events: ApplyEvent[]) => events.reduce(reduceApply, initialRunState('apply'))
const undoAll = (events: UndoEvent[]) => events.reduce(reduceUndo, initialRunState('undo'))

describe('the step on the screen', () => {
  const cases: Array<[string, ApplyEvent[], string | undefined, number | null | undefined]> = [
    ['names the action without a percentage', [step], 'Zapisujem tagy…', null],
    ['shows the percentage of a rewrite', [step, rewriting(43)], 'Prepisujem súbor: 43 %', 43],
    ['waits for a locked file', [step, rewriting(100), { type: 'activity', activity: { kind: 'waitingForFile' } }], 'Čakám, kým iný program uvoľní súbor…', null],
    ['starts the next step without the old activity', [step, rewriting(43), written, { ...step, index: 1 }], 'Zapisujem tagy…', null],
    ['tidies up at the end', [step, written, { type: 'finishing' }], 'Upratujem prázdne priečinky a ukladám log…', null],
    ['disappears once a pause takes hold', [step, paused, written], undefined, undefined],
  ]
  test.each(cases)('%s', (_case, events, label, percent) => {
    const view = currentStepView(applyAll(events))
    expect(view?.label).toBe(label)
    expect(view?.percent).toBe(percent)
  })

  test('is announced the same at every percent', () => {
    const at = (percent: number) => currentStepView(applyAll([step, rewriting(percent)]))?.announcement
    expect(at(10)).toBe('A (2020).mkv: Prepisujem súbor…')
    expect(at(80)).toBe(at(10))
  })
})

describe('controlText', () => {
  test.each([
    ['a pause during a step', applyAll([step, paused]), 'Pozastavím po dokončení aktuálneho kroku…'],
    ['a pause after the step', applyAll([step, paused, written]), 'Pozastavené'],
    ['a resumed run', applyAll([step, paused, written, { type: 'control', state: 'running' }]), ''],
    ['a cancelled apply', applyAll([step, cancelling]), 'Dokončujem rozpracované video, potom skončím…'],
    ['an undo pause during a step', undoAll([undone, paused]), 'Pozastavím po dokončení aktuálneho kroku…'],
    ['an undo pause after the step', undoAll([paused, undone]), 'Pozastavené'],
    ['a cancelled undo', undoAll([undone, cancelling]), 'Dokončujem aktuálny krok, potom skončím…'],
  ])('describes %s', (_case, state, text) => {
    expect(controlText(state)).toBe(text)
  })
})

describe('runPhase', () => {
  test.each([
    ['running', applyAll([step])],
    ['running', applyAll([step, paused])],
    ['paused', applyAll([step, paused, written])],
    ['running', applyAll([step, paused, written, { type: 'finishing' }])],
    ['paused', undoAll([paused, undone])],
    ['cancelled', undoAll([undone, { type: 'done', endedAt: '2026-12-31T10:00:00.000Z', cancelled: true, summary: { moved: 1, deleted: 0, restored: 0, skipped: 1, conflicts: 0 } }])],
  ] as const)('is %s', (phase, state) => {
    expect(runPhase(state)).toBe(phase)
  })
})

test('steps a stopped run left out do not count as finished', () => {
  const applied = applyAll([step, written, { ...written, index: 1, isLeftOut: true }, { ...written, index: 2, isLeftOut: true }])
  const reverted = undoAll([undone, { ...undone, index: 1, isLeftOut: true }])
  expect([applied.index, applied.total]).toEqual([1, 3])
  expect([reverted.index, reverted.total]).toEqual([1, 2])
})

test('a row a stopped run left out stays marked under its item', () => {
  const state = applyAll([written, { ...written, index: 1, isLeftOut: true }])
  expect(state.itemRows.map(({ itemKey, isLeftOut }) => [itemKey, isLeftOut])).toEqual([
    [row.source, false],
    [row.source, true],
  ])
})

test('a reconnect keeps the items of the run and waits for the replayed rows', () => {
  const started: ApplyEvent = { type: 'started', startedAt: '2026-12-31T19:00:00.000Z', items: [], excludedKeys: ['b.mkv'] }
  const rejoined = initialRunState('apply', applyAll([started, written]))
  expect(rejoined).toMatchObject({ startedAt: '2026-12-31T19:00:00.000Z', excludedKeys: ['b.mkv'], itemRows: [], index: 0 })
})

test('counts finished steps and keeps every failed row beyond the recent ones', () => {
  const failed: ApplyEvent = { ...written, row: { ...row, status: 'Failed', reason: 'locked' } }
  const later = Array.from({ length: 10 }, (_, position): ApplyEvent => ({ ...written, index: position + 1, total: 11 }))
  const state = applyAll([failed, ...later])
  expect(state.index).toBe(11)
  expect(state.failed.map(({ reason }) => reason)).toEqual(['locked'])
})

test('a joined undo knows what it undoes and how many steps it has', () => {
  const counts = { moves: 2, videos: 1, subtitles: 1, deletes: 1, restores: 0, retainedTagWrites: 1 }

  const state = undoAll([{ type: 'started', startedAt: '2026-12-31T10:00:00.000Z', mode: 'Tag', logPath: 'C:\\log.csv', counts }])

  expect(state).toMatchObject({ total: 3, undo: { mode: 'Tag', logPath: 'C:\\log.csv', counts } })
})

test('an undo paused before its first step is paused, not finishing a step', () => {
  expect(runStatus(undoAll([{ type: 'control', state: 'paused' }]))).toBe('paused')
})
