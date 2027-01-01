import { expect, test } from 'bun:test'
import type { ConfigProblem } from '../../core/configCheck.ts'
import { CONFIG_GROUPS, DEFAULT_CONFIG_DRAFT, type ConfigDraft, type ConfigField, type ConfigTab } from '../../core/configFields.ts'
import { changeCount, firstProblemField, settingsSubtitle, unshownProblemText } from './settingsView.ts'

test.each<[string, Partial<ConfigDraft>, number]>([
  ['nothing for an equal draft', {}, 0],
  ['one for each changed setting', { sourcePath: 'D:\\Stiahnuté', minimumVideoSizeMB: 0, tmdbApiKey: ' ' }, 3],
  ['nothing for a setting typed back to its saved value', { sourcePath: DEFAULT_CONFIG_DRAFT.sourcePath }, 0],
])('counts %s', (_case, edits, count) => {
  expect(changeCount(DEFAULT_CONFIG_DRAFT, { ...DEFAULT_CONFIG_DRAFT, ...edits })).toBe(count)
})

test.each<[string, Parameters<typeof settingsSubtitle>[0]]>([
  ['Všetko je uložené', { firstRun: false, blocker: null, changes: 0 }],
  ['1 neuložená zmena', { firstRun: false, blocker: null, changes: 1 }],
  ['2 neuložené zmeny', { firstRun: false, blocker: null, changes: 2 }],
  ['5 neuložených zmien', { firstRun: false, blocker: null, changes: 5 }],
  ['Beží operácia', { firstRun: false, blocker: 'run', changes: 2 }],
  ['Operácia čaká v poradí', { firstRun: false, blocker: 'waiting', changes: 1 }],
  ['Prvé spustenie', { firstRun: true, blocker: null, changes: 2 }],
])('says "%s" under the title', (subtitle, state) => {
  expect(settingsSubtitle(state)).toBe(subtitle)
})

const source: ConfigProblem = { key: 'sourcePath', message: 'Priečinok neexistuje.' }
const mkvToolNix: ConfigProblem = { key: 'mkvToolNixPath', message: 'Zástupný text.' }
const cache: ConfigProblem = { key: 'tmdbCachePath', message: 'Zástupný text.' }

test.each<[string, ConfigProblem[], ConfigField['key'] | undefined, ConfigTab | undefined]>([
  ['the first one on the page, not in the answer', [mkvToolNix, source], 'sourcePath', 'folders'],
  ['one on a later tab', [cache, mkvToolNix], 'mkvToolNixPath', 'metadata'],
  ['none when no field shows the problem', [cache], undefined, undefined],
])('finds the field to open: %s', (_case, problems, key, tab) => {
  const field = firstProblemField(problems)
  expect(field?.key).toBe(key)
  expect(field && CONFIG_GROUPS[field.group].tab).toBe(tab)
})

test('names a problem of a setting that has no field and leaves the others to their fields', () => {
  expect(unshownProblemText([source, cache])).toBe('Nastavenie tmdbCachePath v organizer.config.json: Zástupný text.')
  expect(unshownProblemText([source])).toBeNull()
})
