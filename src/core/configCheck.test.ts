import { expect, test } from 'bun:test'
import { basename, join } from 'node:path'
import { checkConfigDraft, type ConfigProblem } from './configCheck.ts'
import { DEFAULT_CONFIG_DRAFT, type ConfigDraft } from './configFields.ts'

const CONFIG_PATH = join(import.meta.dir, 'organizer.config.json')
const VALID: ConfigDraft = {
  ...DEFAULT_CONFIG_DRAFT,
  sourcePath: import.meta.dir,
  moviesPath: 'C:\\Movies',
  tvShowsPath: 'C:\\TV',
  unmatchedPath: '',
  logsPath: 'logs',
  moveUnmatched: false,
}

test.each<[string, Partial<ConfigDraft>, Array<keyof ConfigDraft>]>([
  ['nothing in a usable draft', {}, []],
  ['a source folder that is missing', { sourcePath: 'does-not-exist' }, ['sourcePath']],
  ['a source that is a file', { sourcePath: import.meta.path }, ['sourcePath']],
  ['a placeholder left in any path', { sourcePath: 'CHANGE_ME', mkvToolNixPath: 'C:\\CHANGE_ME' }, ['sourcePath', 'mkvToolNixPath']],
  ['every required path that is empty', { sourcePath: '', moviesPath: ' ', tvShowsPath: '', logsPath: '' }, ['sourcePath', 'moviesPath', 'tvShowsPath', 'logsPath']],
  ['moving of unmatched files without their folder', { moveUnmatched: true }, ['unmatchedPath']],
])('reports %s at its field', (_case, change, keys) => {
  expect(checkConfigDraft({ ...VALID, ...change }, CONFIG_PATH).map((problem) => problem.key)).toEqual(keys)
})

const QUOTED = 'Zadaj cestu bez úvodzoviek.'
const NOT_A_FOLDER = 'Toto je súbor, nie priečinok.'
const HOLDS_LIBRARY = 'Tento priečinok nesmie obsahovať knižnicu.'

test.each<[string, Partial<ConfigDraft>, ConfigProblem[]]>([
  ['a quoted path', { moviesPath: '"C:\\Movies"' }, [{ key: 'moviesPath', message: QUOTED }]],
  ['a quoted cache path', { tmdbCachePath: '"cache.sqlite"' }, [{ key: 'tmdbCachePath', message: QUOTED }]],
  [
    'a variable without a value',
    { tvShowsPath: '%PLEXMO_NOT_SET%\\TV' },
    [{ key: 'tvShowsPath', message: 'Premenná %PLEXMO_NOT_SET% nemá hodnotu.' }],
  ],
  ['a source that is a file', { sourcePath: import.meta.path }, [{ key: 'sourcePath', message: NOT_A_FOLDER }]],
  ['a folder of logs that is a file', { logsPath: basename(import.meta.path) }, [{ key: 'logsPath', message: NOT_A_FOLDER }]],
  ['an unmatched folder that is the movie library', { unmatchedPath: 'c:\\movies\\' }, [{ key: 'unmatchedPath', message: HOLDS_LIBRARY }]],
  ['an unmatched folder with the show library in it', { tvShowsPath: 'D:\\Media\\TV', unmatchedPath: 'D:\\Media' }, [{ key: 'unmatchedPath', message: HOLDS_LIBRARY }]],
])('says what is wrong with %s', (_case, change, problems) => {
  expect(checkConfigDraft({ ...VALID, ...change }, CONFIG_PATH)).toEqual(problems)
})

test.each<[string, Partial<ConfigDraft>]>([
  ['the default paths', { ...DEFAULT_CONFIG_DRAFT, sourcePath: import.meta.dir }],
  ['a cache path that is a file', { tmdbCachePath: import.meta.path }],
  ['a folder name with percent signs', { moviesPath: 'C:\\50% old 50% new' }],
  ['a variable that has a value', { logsPath: '%PATH%' }],
  ['an unmatched folder inside a library', { unmatchedPath: 'C:\\Movies\\Review' }],
])('accepts %s', (_case, change) => {
  expect(checkConfigDraft({ ...VALID, ...change }, CONFIG_PATH)).toEqual([])
})
