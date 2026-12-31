import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { checkConfigDraft } from './configCheck.ts'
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
