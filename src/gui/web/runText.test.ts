import { describe, expect, test } from 'bun:test'
import type { PlanItem } from '../../core/planItems.ts'
import type { ActiveRun, PlanRowView } from '../protocol.ts'
import {
  canExclude,
  librarySubtitle,
  missingImagesSentence,
  columnCountLabel,
  episodeSubtitle,
  leftBehindText,
  reviewSentence,
  stoppedText,
  confirmText,
  organizeLabel,
  outOfLabel,
  planSubtitle,
  ranText,
  startedText,
  videoCountLabel,
  countPlannedSteps,
  countVideos,
  emptyPlanText,
  fileCountLabel,
  overwriteSentence,
  quitDialogText,
  itemCountLabel,
  undoHint,
  unfinishedRunText,
  failedRows,
  isItemExcluded,
  unselectedKeys,
  outcomeSentence,
  planningProgress,
  runResult,
  runSubtitle,
  stoppingText,
  stepText,
  stepsSentence,
  isVideoItem,
  RUN_STATUS_TEXTS,
  runStatus,
} from './runText.ts'
import { end, endStep, pictureRun, runningRun, send } from './planFixtures.ts'

function item(overrides: Partial<PlanItem>): PlanItem {
  return {
    key: 'C:\\Inbox\\a.mkv',
    kind: 'video',
    name: 'A (2020).mkv',
    from: 'a.mkv',
    folder: 'A (2020)',
    status: 'Planned',
    reason: '',
    notes: [],
    steps: [{ action: 'Move', count: 1 }],
    episode: null,
    title: 'a',
    posterUrl: null,
    ...overrides,
  }
}

function rowView(overrides: Partial<PlanRowView>): PlanRowView {
  return {
    action: 'Move',
    mediaType: 'TV',
    source: 'C:\\Inbox\\a.mkv',
    destination: 'C:\\Library\\A (2020)\\A (2020).mkv',
    status: 'Moved',
    confidence: 'High',
    reason: '',
    ...overrides,
  }
}

describe('countPlannedSteps', () => {
  test('adds the steps of the items still in the run and leaves out excluded ones', () => {
    const items = [
      item({ steps: [{ action: 'Move', count: 1 }, { action: 'WriteTags', count: 1 }] }),
      item({ key: 'b', steps: [{ action: 'Move', count: 1 }, { action: 'MoveSidecar', count: 1 }] }),
      item({ key: 'c', steps: [{ action: 'Move', count: 1 }] }),
    ]
    expect(countPlannedSteps(items, new Set(['c']))).toEqual([
      { action: 'Move', count: 2 },
      { action: 'WriteTags', count: 1 },
      { action: 'MoveSidecar', count: 1 },
    ])
  })
})

describe('canExclude', () => {
  test('offers exclusion only for an item that runs a step', () => {
    expect(canExclude(item({}))).toBe(true)
    expect(canExclude(item({ status: 'NeedsReview', steps: [] }))).toBe(false)
  })
})

describe('unselectedKeys', () => {
  test('leaves out the items that run a step and are not selected', () => {
    const items = [item({ key: 'a' }), item({ key: 'b' }), item({ key: 'c', steps: [] })]
    expect([...unselectedKeys(items, new Set(['b']))]).toEqual(['a'])
    expect([...unselectedKeys(items, new Set(['a', 'b']))]).toEqual([])
  })
})

describe('isItemExcluded', () => {
  test('counts an item as excluded when its key is', () => {
    const subject = item({ key: 'b' })
    expect(isItemExcluded(subject, new Set(['a']))).toBe(false)
    expect(isItemExcluded(subject, new Set(['b']))).toBe(true)
  })
})

describe('stepsSentence', () => {
  test('shows a count only for a step that repeats', () => {
    expect(stepsSentence([{ action: 'Move', count: 1 }, { action: 'SaveArtwork', count: 4 }])).toBe('Presun · Obrázky 4')
  })
})

describe('planningProgress', () => {
  test('is indeterminate until the TMDb lookup reports its total', () => {
    expect(planningProgress(null)).toMatchObject({ label: 'Prechádzam zdrojový priečinok…', bar: null })
  })

  test('is determinate once the lookup total is known', () => {
    expect(planningProgress({ done: 5, total: 12 })).toEqual({
      label: 'Hľadám názvy na TMDb',
      detail: '5 z 12 videí. Súbory sa zatiaľ nemenia.',
      announcement: 'Hľadám názvy na TMDb…',
      bar: { value: 5, max: 12 },
    })
  })
})

describe('runResult', () => {
  const cancelled = { kind: 'apply' as const, endedAt: '2026-12-31T19:05:00.000Z', logPath: 'C:\\logs\\a.csv', cancelled: true, finishedVideos: 5, remainingVideos: 18 }
  const undone = { moved: 2, deleted: 1, restored: 0, skipped: 3, conflicts: 0 }

  test.each([
    ['an organize run says the rest stayed', runResult({ ...cancelled, summary: [['Moved', 5]] }, 'inbox'), 'Zrušené. Hotové videá: 5, nezačaté: 18. Nezačaté videá ostali v zdrojovom priečinku.', false],
    ['a tag run does not mention the source folder', runResult({ ...cancelled, summary: [['Written', 5]] }, 'library'), 'Zrušené. Hotové videá: 5, nezačaté: 18.', false],
    ['failed steps stay visible', runResult({ ...cancelled, summary: [['Failed', 1]] }, 'library'), 'Zrušené. Hotové videá: 5, nezačaté: 18. Niektoré kroky zlyhali.', true],
    ['an undo reports the skipped rest', runResult({ kind: 'undo', cancelled: true, summary: undone }, null), 'Zrušené. Vrátené presuny: 2, zmazané súbory: 1, obnovené zo zálohy: 0, preskočené: 3, konflikty: 0.', false],
  ])('after a cancel %s', (_case, result, text, hasProblem) => {
    expect(result).toEqual({ text, hasProblem })
  })
})

describe('outcomeSentence', () => {
  test('says what was done when nothing failed', () => {
    expect(outcomeSentence([['Moved', 3], ['Written', 11]])).toBe('Hotovo. Presunuté: 3, zapísané: 11.')
  })

  test('counts restored files', () => {
    expect(outcomeSentence([['Restored', 2], ['Moved', 1]])).toBe('Hotovo. Obnovené: 2, presunuté: 1.')
  })

  test('says only that it is done when nothing ran', () => {
    expect(outcomeSentence([])).toBe('Hotovo.')
  })

  test('leads with the failures', () => {
    expect(outcomeSentence([['Failed', 1], ['Moved', 2]])).toBe('Niektoré kroky zlyhali. Zlyhalo: 1, presunuté: 2.')
  })
})

describe('failedRows', () => {
  test('keeps only the rows that failed', () => {
    const failed = rowView({ status: 'Failed', reason: 'Prístup zamietnutý.' })
    expect(failedRows([rowView({}), failed])).toEqual([failed])
  })
})

describe('stepText', () => {
  test('names the step and the file it produced', () => {
    expect(stepText(rowView({ action: 'WriteNfo', destination: 'C:\\Library\\A (2020)\\A (2020).nfo' }))).toBe('NFO: A (2020).nfo')
  })

  test('falls back to the source when a step has no destination', () => {
    expect(stepText(rowView({ action: 'Skip', destination: '', source: 'C:\\Inbox\\sample.mkv' }))).toBe('Preskočiť: sample.mkv')
  })
})

describe('countVideos', () => {
  test('tells apart the videos a run takes, leaves out and cannot move', () => {
    const move = [{ action: 'Move' as const, count: 1 }]
    const items = [
      item({ key: 'a', steps: move }),
      item({ key: 'b', steps: move }),
      item({ key: 'c', steps: [], status: 'NeedsReview' }),
      item({ key: 'd', kind: 'folder', steps: move }),
    ]
    expect(countVideos(items, new Set(['a', 'c', 'd']))).toEqual({ videos: 3, taken: 1, leftOut: 1, review: 1 })
  })
})

describe('itemCountLabel', () => {
  test('uses the Slovak plural for one, a few and many items', () => {
    expect([1, 3, 5].map(itemCountLabel)).toEqual(['1 položka', '3 položky', '5 položiek'])
  })
})

describe('undoHint', () => {
  test('warns that tags stay when the run writes them', () => {
    expect(undoHint([{ action: 'Move', count: 1 }, { action: 'WriteTags', count: 1 }])).toBe(
      'Beh sa dá vrátiť v Procesoch, tagy zapísané do súborov ostanú.',
    )
  })

  test('offers the undo for a run that only creates files', () => {
    expect(undoHint([{ action: 'WriteNfo', count: 2 }])).toBe('Beh sa dá vrátiť v Procesoch.')
  })

  test('has nothing to undo for a run that only writes tags', () => {
    expect(undoHint([{ action: 'WriteTags', count: 2 }])).toBe('Tagy zapísané do súborov sa vrátiť nedajú.')
  })
})

describe('unfinishedRunText', () => {
  const startedAt = new Date(2026, 10, 9, 18, 30).toISOString()
  test('says which run did not finish, where its log is and where the errors are', () => {
    const run = { kind: 'run' as const, label: 'Usporiadať', runId: 'r1', total: 743, logPath: 'D:\\logs\\a.csv', startedAt }
    expect(unfinishedRunText(run, 'D:\\logs\\plexmo-errors.log')).toBe(
      'Beh Usporiadať z 9. 11. 2026 18:30 nedobehol. Kroky, ktoré stihol, sú v logu D:\\logs\\a.csv a dajú sa vrátiť v Procesoch. Podrobnosti sú v D:\\logs\\plexmo-errors.log.',
    )
  })

  test('does not offer to undo again an undo that did not finish', () => {
    const run = { kind: 'undo' as const, label: 'Vrátiť beh', runId: 'r1', total: 60, logPath: 'D:\\logs\\a.csv', startedAt }
    expect(unfinishedRunText(run, 'D:\\logs\\plexmo-errors.log')).toBe(
      'Vrátenie behu z logu D:\\logs\\a.csv začaté 9. 11. 2026 18:30 nedobehlo. Časť súborov už môže byť vrátená, pred ďalším pokusom skontroluj knižnicu. Podrobnosti sú v D:\\logs\\plexmo-errors.log.',
    )
  })
})

describe('emptyPlanText', () => {
  test('names the source folder', () => {
    expect(emptyPlanText({ sourcePath: 'D:\Inbox' })).toBe('V priečinku D:\Inbox sa nenašlo žiadne video. Skontroluj zdrojový priečinok v nastaveniach.')
  })

  test('speaks of the source folder in general until the settings arrive', () => {
    expect(emptyPlanText(null)).toBe('V zdrojovom priečinku sa nenašlo žiadne video. Skontroluj zdrojový priečinok v nastaveniach.')
  })
})

describe('fileCountLabel', () => {
  test('uses the Slovak plural for one, a few and many files', () => {
    expect([1, 3, 5].map(fileCountLabel)).toEqual(['1 súbor', '3 súbory', '5 súborov'])
  })
})

describe('overwriteSentence', () => {
  test('counts the nfo and image files the run writes and promises a backup', () => {
    expect(overwriteSentence([{ action: 'WriteNfo', count: 2 }, { action: 'SaveArtwork', count: 3 }, { action: 'WriteTags', count: 9 }])).toBe(
      'Zapíše sa 5 súborov (NFO a obrázky). Už existujúce súbory sa prepíšu, pôvodné sa najprv uložia do zálohy.',
    )
  })

  test('is empty for a run that writes no nfo or image', () => {
    expect(overwriteSentence([{ action: 'WriteTags', count: 2 }])).toBe('')
    expect(overwriteSentence([{ action: 'SaveArtwork', count: 3 }])).toStartWith('Zapíšu sa 3 súbory')
  })
})

describe('quitDialogText', () => {
  const dialog = (text: string) => ({ title: 'Ukončiť program počas behu?', text, confirmLabel: 'Dokončiť a ukončiť' })

  test.each<[string, ActiveRun | null, ReturnType<typeof quitDialogText>]>([
    ['nothing runs', null, null],
    ['a plan is being prepared', { kind: 'planning', slot: 'inbox' }, null],
    [
      'videos are being organized',
      { kind: 'applying', slot: 'inbox' },
      dialog('Rozpracované video sa dokončí. Ostatné videá ostanú na pôvodnom mieste a hotové sa nevrátia.'),
    ],
    [
      'library metadata is being written',
      { kind: 'applying', slot: 'library', tab: 'movies', overwrite: 'none' },
      dialog('Rozpracované video sa dokončí. Ostatné videá ostanú bez zmeny a zapísané metadata ostanú.'),
    ],
    ['a run is being undone', { kind: 'undoing' }, dialog('Rozpracovaný krok sa dokončí. Ostatné kroky sa nevrátia a hotové ostanú vrátené.')],
  ])('asks before quitting only when work would stop: %s', (_name, activeRun, expected) => {
    expect(quitDialogText(activeRun)).toEqual(expected)
  })
})

describe('video counts', () => {
  test('uses the Slovak plural for one, a few and many videos', () => {
    expect([1, 3, 5].map(videoCountLabel)).toEqual(['1 video', '3 videá', '5 videí'])
  })

  test.each([
    [6, 12, 'video', '6 z 12 videí'],
    [0, 1, 'video', '0 z 1 videa'],
    [2, 4, 'title', '2 zo 4 titulov'],
    [3, 100, 'video', '3 zo 100 videí'],
  ] as const)('writes %i out of %i %s', (done, total, noun, expected) => {
    expect(outOfLabel(done, total, noun)).toBe(expected)
  })
})

describe('planSubtitle', () => {
  test('counts the videos, the left out ones and those to review', () => {
    expect(planSubtitle({ videos: 14, sourcePath: 'D:\\Media\\Not Sorted', leftOut: 1, review: 1 })).toBe(
      '14 videí v D:\\Media\\Not Sorted, 1 vynechané, 1 na kontrolu',
    )
  })
})

describe('run times', () => {
  const start = new Date(2026, 11, 31, 14, 20).toISOString()
  const end = new Date(2026, 11, 31, 14, 32).toISOString()
  const today = new Date(2026, 11, 31, 15, 0)
  const later = new Date(2027, 0, 1, 9, 0)

  test.each([
    ['a run going on today', startedText(start, today), 'Začalo sa dnes o 14:20'],
    ['a run of today', ranText(start, end, today), 'Dnes od 14:20 do 14:32'],
    ['a run of another day', ranText(start, end, later), '31. 12. 2026 od 14:20 do 14:32'],
  ])('tells the local time of %s', (_case, text, expected) => {
    expect(text).toBe(expected)
  })
})

describe('confirmText', () => {
  const video = (key: string, overrides: Partial<PlanItem> = {}) => item({ key, ...overrides })
  const full = [
    { action: 'Move' as const, count: 1 },
    { action: 'MoveSidecar' as const, count: 2 },
    { action: 'WriteTags' as const, count: 1 },
    { action: 'WriteNfo' as const, count: 1 },
    { action: 'SaveArtwork' as const, count: 5 },
  ]

  test('says what the run changes, what stays and how to undo it', () => {
    const items = [video('a', { steps: full }), video('b'), video('c', { status: 'NeedsReview', steps: [] })]
    expect(confirmText(items, new Set(['a']), false)).toEqual({
      text: 'Presunie sa 1 video a 2 titulky. Zapíšu sa tagy, 1 súbor NFO a 5 obrázkov.',
      note: 'Jedno video je vynechané, jedno čaká na kontrolu. Beh sa dá vrátiť v Procesoch, tagy zapísané do súborov ostanú.',
    })
  })

  test('says that empty folders go too when the run removes them', () => {
    expect(confirmText([video('a')], new Set(['a']), true).text).toBe('Presunie sa 1 video. Odstránia sa aj prázdne priečinky.')
  })

  test('names no number of videos on the button when none is selected', () => {
    expect([0, 1].map(organizeLabel)).toEqual(['Usporiadať', 'Usporiadať 1 video'])
  })
})

describe('run status', () => {
  const paused = send(endStep(runningRun(), 'The Mentalist (2008) E11', 'WriteTags'), { type: 'control', state: 'paused' })
  const failed = endStep(pictureRun(), 'Arrival', 'Move', 'Failed')

  test.each([
    ['going on', runningRun(), 'Usporiadanie prebieha'],
    ['paused', paused, 'Usporiadanie je pozastavené'],
    ['stopping', send(runningRun(), { type: 'control', state: 'cancelling' }), 'Usporiadanie sa zastavuje'],
    ['finished', end(pictureRun()), 'Usporiadanie je hotové'],
    ['stopped', end(pictureRun(), true), 'Usporiadanie je zastavené'],
    ['finished with a failure', end(failed), 'Usporiadanie skončilo s chybou'],
  ])('names a run that is %s', (_case, run, subtitle) => {
    expect(RUN_STATUS_TEXTS[runStatus(run)].subtitle).toBe(subtitle)
  })
})

describe('isVideoItem', () => {
  test.each<[string, Partial<PlanItem>, boolean]>([
    ['an unknown video that needs review', { kind: 'other', status: 'NeedsReview', from: 'x.MKV', steps: [] }, true],
    ['a file moved to the unmatched folder', { kind: 'other', steps: [{ action: 'MoveUnmatched', count: 1 }] }, true],
    ['a folder several videos share', { kind: 'folder', steps: [{ action: 'SaveArtwork', count: 1 }] }, false],
    ['a library folder that needs review', { kind: 'other', status: 'NeedsReview', from: 'Filmy', steps: [] }, false],
  ])('tells whether %s is a video', (_case, overrides, expected) => {
    expect(isVideoItem(item(overrides))).toBe(expected)
  })
})

describe('panel sentences', () => {
  const episode = { show: 'The Bear (2022)', season: 3, episode: 4, episodeEnd: null }

  test.each<[string, Partial<PlanItem>, string]>([
    ['an episode', { episode }, 'The Bear, séria 3, epizóda 4'],
    ['a double episode', { episode: { ...episode, episodeEnd: 5 } }, 'The Bear, séria 3, epizóda 4 až 5'],
    ['a movie', { episode: null, folder: 'Dune (2024)' }, 'Dune (2024)'],
  ])('places %s under its title', (_case, overrides, subtitle) => {
    expect(episodeSubtitle(item(overrides))).toBe(subtitle)
  })

  test.each<[string, Partial<PlanItem>, string]>([
    ['a video that stays', { episode, steps: [], reason: 'Cieľ už existuje.' }, 'The Bear S03E04 sa nepresunie. Cieľ už existuje.'],
    ['a video with steps', { episode: null, title: 'Heat', steps: [{ action: 'Move', count: 1 }], reason: 'Titulky už existujú.' }, 'Heat: Titulky už existujú.'],
  ])('says why %s waits for a look', (_case, overrides, sentence) => {
    expect(reviewSentence(item(overrides))).toBe(sentence)
  })

  test('counts videos for moves and tags and files for the rest', () => {
    expect([columnCountLabel('move', 1), columnCountLabel('tags', 2), columnCountLabel('nfo', 5)]).toEqual(['1 video', '2 videá', '5 súborov'])
  })

  test.each<[number, number, string]>([
    [1, 0, 'Hotové je 1 video.'],
    [3, 1, 'Hotové sú 3 videá. Zvyšné 1 video ostalo v zdrojovom priečinku a dá sa usporiadať neskôr.'],
    [0, 2, 'Hotových je 0 videí. Zvyšné 2 videá ostali v zdrojovom priečinku a dajú sa usporiadať neskôr.'],
    [7, 5, 'Hotových je 7 videí. Zvyšných 5 ostalo v zdrojovom priečinku a dajú sa usporiadať neskôr.'],
  ])('tells what a stopped run did with %i done and %i left', (finished, remaining, sentence) => {
    expect(stoppedText(finished, remaining, 'inbox')).toBe(sentence)
  })

  test.each<[number, number, string]>([
    [0, 0, ''],
    [1, 0, 'V zdrojovom priečinku ostalo 1 video: jedno vynechané.'],
    [1, 1, 'V zdrojovom priečinku ostali 2 videá: jedno vynechané, jedno na kontrolu.'],
    [5, 0, 'V zdrojovom priečinku ostalo 5 videí: 5 vynechaných.'],
  ])('tells what a finished run left behind with %i left out and %i to review', (leftOut, review, sentence) => {
    expect(leftBehindText(leftOut, review, 'inbox')).toBe(sentence)
  })

  test.each<[string, string, string]>([
    ['the subtitle', runSubtitle('stopped', 'library'), 'Zápis je zastavený'],
    ['a stopping run', stoppingText('Dune', 'library'), 'Dokončí sa ešte Dune. Ostatné videá ostanú bez zmeny a zapísané metadáta ostanú.'],
    ['a stopped run', stoppedText(3, 1, 'library'), 'Hotové sú 3 videá. Zvyšné 1 video ostalo bez zmeny a dá sa zapísať neskôr.'],
    ['what a finished run left', leftBehindText(1, 1, 'library'), 'Bez zmeny ostali 2 videá: jedno vynechané, jedno na kontrolu.'],
  ])('speaks of unchanged videos in the library, never of the source folder: %s', (_, text, sentence) => {
    expect(text).toBe(sentence)
  })
})

describe('library texts', () => {
  test.each([
    ['movies', 24, 1, '24 filmov, vybrané 1 video'],
    ['shows', 9, 19, '9 seriálov, vybraných 19 videí'],
    ['shows', 2, 3, '2 seriály, vybrané 3 videá'],
    ['movies', 1, 0, '1 film'],
  ] as const)('the subtitle of %s counts %i titles and %i selected videos', (tab, titles, selected, text) => {
    expect(librarySubtitle(tab, titles, selected)).toBe(text)
  })

  const art = (noun: string, fileName: string, present = false) => ({ noun, image: { fileName, present } })

  test.each([
    [[art('pozadie', 'fanart.jpg'), art('plagát', 'poster.jpg', true)], 'Chýba pozadie fanart.jpg. Stiahne ho Doplniť chýbajúce.'],
    [[art('pozadie', 'fanart.jpg'), art('plagát', 'poster.jpg')], 'Chýbajú obrázky fanart.jpg a poster.jpg. Stiahne ich Doplniť chýbajúce.'],
    [[art('plagát', 'poster.jpg', true)], ''],
  ])('warns about the missing images', (images, text) => {
    expect(missingImagesSentence(images)).toBe(text)
  })
})
