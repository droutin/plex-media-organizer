import { describe, expect, test } from 'bun:test'
import type { PlanItem } from '../../core/planItems.ts'
import type { ActiveRun, PlanRowView } from '../protocol.ts'
import {
  canExclude,
  countExcludedItems,
  countPlannedSteps,
  emptyPlanText,
  fileCountLabel,
  overwriteSentence,
  quitDialogText,
  itemCountLabel,
  undoHint,
  unfinishedRunText,
  failedRows,
  isItemExcluded,
  withItemsExcluded,
  outcomeSentence,
  planningProgress,
  runResult,
  stepText,
  stepsSentence,
} from './runText.ts'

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
    sources: ['C:\\Inbox\\a.mkv'],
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
      item({ key: 'b', sources: ['b', 'b.srt'], steps: [{ action: 'Move', count: 1 }, { action: 'MoveSidecar', count: 1 }] }),
      item({ key: 'c', sources: ['c'], steps: [{ action: 'Move', count: 1 }] }),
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

describe('countExcludedItems', () => {
  test('counts left-out items that would have run something', () => {
    const items = [item({ key: 'a', sources: ['a'] }), item({ key: 'b', sources: ['b'], steps: [] })]
    expect(countExcludedItems(items, new Set(['a', 'b']))).toBe(1)
  })
})

describe('withItemsExcluded', () => {
  const items = [item({ key: 'a', sources: ['a'] }), item({ key: 'b', sources: ['b', 'b.srt'] })]

  test('leaves out every source of the given items and keeps other exclusions', () => {
    expect([...withItemsExcluded(new Set(['z']), items, true)].sort()).toEqual(['a', 'b', 'b.srt', 'z'])
  })

  test('includes the given items again and keeps other exclusions', () => {
    expect([...withItemsExcluded(new Set(['a', 'b', 'z']), items, false)]).toEqual(['z'])
  })
})

describe('isItemExcluded', () => {
  test('counts an item as excluded only when every one of its sources is', () => {
    const subject = item({ sources: ['b', 'b.srt'] })
    expect(isItemExcluded(subject, new Set(['b']))).toBe(false)
    expect(isItemExcluded(subject, new Set(['b', 'b.srt']))).toBe(true)
  })
})

describe('stepsSentence', () => {
  test('names each step with its count', () => {
    expect(
      stepsSentence(
        [
          { action: 'Move', count: 3 },
          { action: 'SaveArtwork', count: 4 },
        ],
        'all',
      ),
    ).toBe('Presun 3 · Obrázky 4')
  })
})

describe('stepsSentence for one item', () => {
  test('shows a count only for a step that repeats', () => {
    expect(stepsSentence([{ action: 'Move', count: 1 }, { action: 'SaveArtwork', count: 4 }], 'repeated')).toBe('Presun · Obrázky 4')
  })
})

describe('planningProgress', () => {
  test('is indeterminate until the TMDb lookup reports its total', () => {
    expect(planningProgress(null)).toMatchObject({ label: 'Prechádzam zdrojový priečinok…', bar: null })
  })

  test('is determinate once the lookup total is known', () => {
    expect(planningProgress({ done: 5, total: 12 })).toEqual({
      label: 'Hľadám názvy na TMDb: 5 z 12',
      announcement: 'Hľadám názvy na TMDb…',
      bar: { value: 5, max: 12 },
    })
  })
})

describe('runResult', () => {
  const cancelled = { kind: 'apply' as const, endedAt: '2026-12-31T19:05:00.000Z', logPath: 'C:\\logs\\a.csv', cancelled: true, finishedVideos: 5, remainingVideos: 18 }
  const undone = { moved: 2, deleted: 1, restored: 0, skipped: 3, conflicts: 0 }

  test.each([
    ['an organize run says the rest stayed', runResult({ ...cancelled, summary: [['Moved', 5]] }, 'inbox'), 'Zrušené. Hotové videá: 5, nezačaté: 18. Nezačaté videá ostali v Not Sorted.', false],
    ['a tag run does not mention Not Sorted', runResult({ ...cancelled, summary: [['Written', 5]] }, 'library'), 'Zrušené. Hotové videá: 5, nezačaté: 18.', false],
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

describe('itemCountLabel', () => {
  test('uses the Slovak plural for one, a few and many items', () => {
    expect([1, 3, 5].map(itemCountLabel)).toEqual(['1 položka', '3 položky', '5 položiek'])
  })
})

describe('undoHint', () => {
  test('warns that tags stay when the run writes them', () => {
    expect(undoHint([{ action: 'Move', count: 1 }, { action: 'WriteTags', count: 1 }])).toBe(
      'Vrátiť beh vráti presuny. Tagy zapísané do súborov ostanú.',
    )
  })

  test('names only the files the run creates', () => {
    expect(undoHint([{ action: 'WriteNfo', count: 2 }])).toBe('Vrátiť beh zmaže vytvorené NFO a obrázky (prepísané vráti zo zálohy).')
  })

  test('has nothing to undo for a run that only writes tags', () => {
    expect(undoHint([{ action: 'WriteTags', count: 2 }])).toBe('Tagy zapísané do súborov Vrátiť beh nevráti.')
  })
})

describe('unfinishedRunText', () => {
  const startedAt = new Date(2026, 10, 9, 18, 30).toISOString()
  test('says which run did not finish, where its log is and where the errors are', () => {
    const run = { kind: 'run' as const, label: 'Usporiadať', runId: 'r1', total: 743, logPath: 'D:\\logs\\a.csv', startedAt }
    expect(unfinishedRunText(run, 'D:\\logs\\plexmo-errors.log')).toBe(
      'Beh Usporiadať z 9. 11. 2026 18:30 nedobehol. Kroky, ktoré stihol, sú v logu D:\\logs\\a.csv a dajú sa vrátiť cez Vrátiť beh. Podrobnosti sú v D:\\logs\\plexmo-errors.log.',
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
