import { describe, expect, test } from 'bun:test'
import type { ProcessDetail, ProcessEntry, ProcessRun, ProcessUndo } from '../../core/runHistory.ts'
import type { UndoPreview, WaitingRun } from '../protocol.ts'
import { audioEdit, audioRun, pictureKey, pictureRun, startAudioStep } from './planFixtures.ts'
import { finishedPanel, processList, undoConfirm, undoWorkRows, type ProcessOperation, type UndoButton } from './processView.ts'
import { initialRunState, reduceApply, reduceUndo } from './runState.ts'

const NOW = new Date(2026, 11, 31, 15, 0)

function iso(month: number, day: number, hour: number, minute: number, year = 2026): string {
  return new Date(year, month - 1, day, hour, minute).toISOString()
}

const START = { startedAt: iso(12, 31, 14, 20), videosTotal: 12, leftOut: 1, review: 1 }
const END = { ...START, endedAt: iso(12, 31, 14, 32), videosFinished: 12, failedSteps: 0 }
const DONE: ProcessRun = { kind: 'done', ...END }
const STOPPED: ProcessRun = { kind: 'stopped', ...END, endedAt: iso(12, 27, 18, 5), videosFinished: 6 }

function entry(overrides: Partial<ProcessEntry> = {}): ProcessEntry {
  return { logPath: 'D:\\logs\\a.csv', mode: 'Apply', run: DONE, undo: null, undoBlock: null, ...overrides }
}

function undone(isStopped: boolean, problems: Array<{ path: string; reason: string }>): ProcessUndo {
  const summary = { moved: 2, deleted: 1, restored: 0, skipped: 0, conflicts: problems.length }
  return { kind: 'done', startedAt: START.startedAt, endedAt: END.endedAt, isStopped, summary, problems }
}

function counts(overrides: Partial<UndoPreview['counts']> = {}): UndoPreview['counts'] {
  return { moves: 0, videos: 0, subtitles: 0, deletes: 0, restores: 0, retainedTagWrites: 0, ...overrides }
}

function card(overrides: Partial<ProcessEntry>) {
  return processList(null, [], [entry(overrides)], NOW).finished[0]!
}

describe('finished card', () => {
  const full = { bar: { value: 12, max: 12 }, countText: '12 z 12 videí', percentText: '100 %' }
  const half = { bar: { value: 6, max: 12 }, countText: '6 z 12 videí', percentText: '50 %' }
  const none = { bar: null, countText: null, percentText: null }
  const crashed: ProcessRun = { kind: 'crashed', ...START, endedAt: iso(12, 30, 20, 11), error: 'x' }
  const legacy: ProcessRun = { kind: 'legacy', endedAt: iso(12, 27, 18, 5, 2025), isStopped: true, failedSteps: 0 }

  test.each<[string, Partial<ProcessEntry>, object]>([
    ['done', {}, { statusText: 'Hotové', tone: 'success', detail: 'Dnes o 14:32', ...full }],
    ['done with a failed step', { run: { kind: 'done', ...END, failedSteps: 1 } }, { statusText: 'Hotové s chybou', tone: 'danger' }],
    ['stopped Apply', { run: STOPPED }, { statusText: 'Zastavené', detail: '27. 12. o 18:05, 6 videí ostalo na pôvodnom mieste', ...half }],
    ['stopped Tag', { mode: 'Tag', run: STOPPED }, { title: 'Zapísať metadáta', detail: '27. 12. o 18:05, 6 videí ostalo bez zmeny' }],
    ['stopped Audio', { mode: 'Audio', run: STOPPED }, { title: 'Zmeniť zvukové stopy', detail: '27. 12. o 18:05, 6 videí ostalo bez zmeny' }],
    ['crashed', { run: crashed }, { statusText: 'Zlyhalo', detail: 'Včera o 20:11', ...none }],
    ['interrupted', { run: { kind: 'interrupted', ...START } }, { statusText: 'Prerušené', detail: 'Dnes o 14:20', ...none }],
    ['legacy of another year', { run: legacy }, { statusText: 'Zastavené', detail: '27. 12. 2025 o 18:05', ...none }],
    ['undone', { run: STOPPED, undo: undone(false, []), undoBlock: 'undone' }, { statusText: 'Vrátené', detail: '27. 12. o 18:05', undoButton: null }],
    ['undone in part', { undo: undone(false, [{ path: 'a', reason: 'b' }]) }, { statusText: 'Vrátené čiastočne' }],
    ['with a stopped undo', { undo: undone(true, []) }, { statusText: 'Vrátené čiastočne' }],
    ['with a cut short undo', { undo: { kind: 'interrupted', startedAt: START.startedAt } }, { statusText: 'Vrátenie nedobehlo' }],
    ['being undone', { undo: { kind: 'running', startedAt: START.startedAt } }, { statusText: 'Hotové' }],
  ])('shows a run that is %s', (_, overrides, expected) => {
    expect(card(overrides)).toMatchObject(expected)
  })

  test.each<[ProcessEntry['undoBlock'], string]>([
    ['tagsOnly', 'Beh zapísal iba tagy, tie sa vrátiť nedajú.'],
    ['nothing', 'Beh nezapísal nič, čo sa dá vrátiť.'],
    ['audio', 'Zmena zvukových stôp sa nedá vrátiť.'],
  ])('says why a run with undoBlock %s cannot be undone', (undoBlock, reason) => {
    expect(card({ undoBlock }).undoButton).toEqual({ kind: 'disabled', reason })
  })
})

describe('running card', () => {
  const step = reduceApply(pictureRun(), {
    type: 'step',
    index: 0,
    total: 40,
    itemKey: pictureKey('The Mentalist (2008) E07'),
    row: { action: 'WriteTags', mediaType: 'TV', source: 'a', destination: 'b', status: 'Planned', confidence: 'High', reason: '' },
  })
  const edit = audioEdit(1, { mainId: 2, removedIds: [] })
  const audio = startAudioStep(audioRun([edit]), edit)
  const undo = reduceUndo(initialRunState('undo'), {
    type: 'started',
    startedAt: START.startedAt,
    mode: 'Tag',
    logPath: 'D:\\logs\\a.csv',
    counts: counts({ moves: 4, deletes: 52 }),
  })

  test.each<[string, ProcessOperation, object]>([
    ['an apply run', { kind: 'apply', slot: 'inbox', state: step }, { title: 'Usporiadať videá', statusText: 'Prebieha', detail: 'The Mentalist S01E07, zápis tagov', countText: '0 z 12 videí' }],
    ['a change of audio tracks', { kind: 'apply', slot: 'audio', state: audio }, { title: 'Zmeniť zvukové stopy', detail: 'The Bear S03E01, zmena zvukových stôp', countText: '0 z 1 videa' }],
    ['an undo', { kind: 'undo', state: undo }, { title: 'Vrátiť zápis metadát', countText: '0 z 56 krokov', percentText: '0 %' }],
    ['a paused plan', { kind: 'planning', place: { slot: 'inbox' }, runId: 'r', progress: { done: 2, total: 4 }, control: 'paused' }, { title: 'Príprava plánu', statusText: 'Pozastavené', countText: '2 zo 4 titulov', percentText: '50 %' }],
  ])('shows %s', (_, operation, expected) => {
    expect(processList(operation, [], [], NOW).running).toMatchObject(expected)
  })

  const undoOf = (logPath: string, state: WaitingRun['state']): WaitingRun => ({ id: 'u', state, what: { kind: 'undo', logPath, mode: 'Apply' } })
  const { logPath } = entry()

  test.each<[string, ProcessOperation | null, WaitingRun[], UndoButton]>([
    ['an apply run', { kind: 'apply', slot: 'inbox', state: step }, [], { kind: 'enabled' }],
    ['its own undo', { kind: 'undo', state: undo }, [], { kind: 'disabled', reason: 'Vrátenie tohto behu práve prebieha.' }],
    ['the wait of its undo', null, [undoOf(logPath, { kind: 'waiting' })], { kind: 'disabled', reason: 'Vrátenie tohto behu už čaká v poradí.' }],
    ['the wait of another undo', null, [undoOf('D:\\logs\\b.csv', { kind: 'waiting' })], { kind: 'enabled' }],
    ['the list of an undo that could not begin', null, [undoOf(logPath, { kind: 'failed', reason: '' })], { kind: 'enabled' }],
  ])('leaves Vrátiť of a finished run right during %s', (_, operation, waiting, button) => {
    expect(processList(operation, waiting, [entry()], NOW).finished[0]!.undoButton).toEqual(button)
  })
})

const WAITING: WaitingRun['state'] = { kind: 'waiting' }
const inboxRun = (state: WaitingRun['state']): WaitingRun => ({ id: 'i', state, what: { kind: 'inbox', videos: 3, excludedKeys: [] } })

test.each<[string, WaitingRun, object]>([
  ['new videos', inboxRun(WAITING), { title: 'Usporiadať videá', statusText: 'Čaká v poradí', detail: '3 videá', removeLabel: 'Zrušiť' }],
  [
    'an undo being checked',
    { id: 'u', state: { kind: 'starting' }, what: { kind: 'undo', logPath: 'D:\\logs\\a.csv', mode: 'Tag' } },
    { title: 'Vrátiť zápis metadát', statusText: 'Overuje sa pred spustením', detail: 'a.csv', removeLabel: 'Zrušiť' },
  ],
  [
    'an audio change that could not begin',
    { id: 'a', state: { kind: 'failed', reason: 'Video zmizlo.' }, what: { kind: 'audio', tab: 'shows', edits: [audioEdit(1, { mainId: 2, removedIds: [] })] } },
    { title: 'Zmeniť zvukové stopy', tone: 'danger', detail: 'The Bear (2022) E01.mkv: Video zmizlo.', removeLabel: 'Zavrieť' },
  ],
])('shows in the queue %s', (_, run, expected) => {
  expect(processList(null, [run], [], NOW).waiting).toMatchObject([expected])
})

test('counts the runs that wait, not those that could not begin', () => {
  const subtitle = (...waiting: WaitingRun[]) => processList(null, waiting, [], NOW).subtitle
  const runs = (count: number) => Array.from({ length: count }, () => inboxRun(WAITING))
  expect([1, 2, 5].map((count) => subtitle(...runs(count)))).toEqual(['1 čaká', '2 čakajú', '5 čaká'])
  expect(subtitle(inboxRun({ kind: 'failed', reason: '' }))).toBe('')
})

test.each<[number, boolean, string]>([
  [0, false, ''],
  [1, false, '1 skončený'],
  [2, true, '1 beží, 2 skončené'],
  [5, false, '5 skončených'],
  [0, true, '1 beží'],
])('counts %i finished runs in the subtitle, one running: %p', (finished, isRunning, subtitle) => {
  const operation: ProcessOperation | null = isRunning ? { kind: 'planning', place: { slot: 'inbox' }, runId: 'r', progress: null, control: 'running' } : null
  const entries = Array.from({ length: finished }, () => entry())
  expect(processList(operation, [], entries, NOW).subtitle).toBe(subtitle)
})

test.each<[Partial<UndoPreview['counts']>, string, string]>([
  [{ videos: 1, deletes: 1, restores: 1, retainedTagWrites: 1 }, 'Na pôvodné miesto sa vráti 1 video. Zmaže sa 1 súbor, ktorý beh vytvoril (NFO a obrázky). Zo zálohy sa obnoví 1 súbor.', 'Tagy zapísané do 1 videa ostanú.'],
  [{ videos: 2, subtitles: 1, deletes: 3, restores: 2 }, 'Na pôvodné miesto sa vrátia 2 videá a 1 titulok. Zmažú sa 3 súbory, ktoré beh vytvoril (NFO a obrázky). Zo zálohy sa obnovia 2 súbory.', ''],
  [{ videos: 12, subtitles: 10, deletes: 34, retainedTagWrites: 12 }, 'Na pôvodné miesto sa vráti 12 videí a 10 titulkov. Zmaže sa 34 súborov, ktoré beh vytvoril (NFO a obrázky).', 'Tagy zapísané do 12 videí ostanú.'],
])('asks before an undo of %o in the right number forms', (given, text, note) => {
  expect(undoConfirm('Apply', counts(given))).toEqual({ title: 'Vrátiť usporiadanie?', text, note })
})

test('lists only the work an undo has', () => {
  expect(undoWorkRows(counts({ videos: 12, deletes: 34, retainedTagWrites: 12 }))).toEqual([
    { label: 'Presun späť', text: '12 videí' },
    { label: 'Zmazanie', text: '34 súborov' },
    { label: 'Tagy', text: 'Ostanú v súboroch' },
  ])
})

test.each<[string, Partial<ProcessEntry>, string]>([
  ['finished', {}, 'V zdrojovom priečinku ostali 2 videá: jedno vynechané, jedno na kontrolu.'],
  ['was stopped', { run: STOPPED }, 'Hotových je 6 videí. Zvyšných 6 ostalo v zdrojovom priečinku a dajú sa usporiadať neskôr.'],
  ['changed audio tracks and was stopped', { mode: 'Audio', run: STOPPED }, 'Hotových je 6 videí. Zvyšných 6 ostalo bez zmeny a dajú sa zmeniť neskôr.'],
  ['was undone', { undo: undone(false, []) }, ''],
  ['was cut short', { run: { kind: 'interrupted', ...START } }, ''],
])('tells in the panel what stayed behind a run that %s', (_, overrides, leftBehind) => {
  expect(finishedPanel(entry(overrides), { written: {}, problems: [] }, NOW).leftBehind).toBe(leftBehind)
})

test('tells in the panel what a run wrote, what failed and what its undo did', () => {
  const detail: ProcessDetail = {
    written: { Move: 2, MoveUnmatched: 1, SaveArtwork: 5, RemoveDirectory: 1 },
    problems: [{ file: 'D:\\Films\\Dune.mkv', action: 'WriteTags', reason: 'Súbor je zamknutý.' }],
  }
  const panel = finishedPanel(entry({ undo: undone(false, [{ path: 'D:\\Films\\a.nfo', reason: 'Zmenený.' }]) }), detail, NOW)

  expect(panel).toMatchObject({
    timeText: 'Dnes od 14:20 do 14:32',
    written: [
      { label: 'Presun', text: '3 videá' },
      { label: 'Obrázky', text: '5 súborov' },
    ],
    problems: [{ file: 'Dune.mkv', step: 'Tagy', reason: 'Súbor je zamknutý.' }],
    undone: {
      rows: [
        { label: 'Vrátené', text: '2 súbory' },
        { label: 'Zmazané', text: '1 súbor' },
      ],
      problems: [{ file: 'a.nfo', reason: 'Zmenený.' }],
    },
  })
})
