import { statSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { ConfigDraft, TextConfigKey } from './configFields.ts'
import { isUnderPath } from './paths.ts'

/** What is wrong with one setting; `message` is shown next to its field. */
export interface ConfigProblem {
  key: keyof ConfigDraft
  message: string
}

const PATH_KEYS = [
  'sourcePath', 'moviesPath', 'tvShowsPath', 'unmatchedPath', 'logsPath', 'tmdbCachePath', 'mkvToolNixPath',
] as const satisfies readonly TextConfigKey[]
const REQUIRED_PATH_KEYS = ['sourcePath', 'moviesPath', 'tvShowsPath', 'logsPath'] as const satisfies readonly TextConfigKey[]
// no spaces, as `50% old 50% new` is the name of a folder
const VARIABLE_PATTERN = /%([^%\s]+)%/g

/** Everything that keeps `draft` from being saved, at most one problem for each setting. */
export function checkConfigDraft(draft: ConfigDraft, configPath: string): ConfigProblem[] {
  // an empty path resolves to the folder of the config file, which is never what the user meant
  const empty = REQUIRED_PATH_KEYS.filter((key) => draft[key].trim() === '')
  const problems: ConfigProblem[] = [
    ...empty.map((key) => ({ key, message: 'Vyplň cestu k priečinku.' })),
    ...pathProblems(draft, configPath),
    ...configLoadProblems(draft, configPath),
  ]
  return problems.filter(({ key }, index) => problems.findIndex((problem) => problem.key === key) === index)
}

/** What makes a config that is already on disk unusable. */
export function configLoadProblems(draft: ConfigDraft, configPath: string): ConfigProblem[] {
  const problems: ConfigProblem[] = PATH_KEYS.filter((key) => expandEnvironmentVariables(draft[key]).includes('CHANGE_ME')).map((key) => ({
    key,
    message: 'V ceste ostal zástupný text CHANGE_ME.',
  }))
  if (draft.moveUnmatched && draft.unmatchedPath.trim() === '') {
    problems.push({ key: 'unmatchedPath', message: 'Presúvanie nerozpoznaných súborov potrebuje tento priečinok.' })
  }
  const isSourceUnfilled = problems.some((problem) => problem.key === 'sourcePath')
  if (!isSourceUnfilled && pathKind(resolveConfiguredPath(draft.sourcePath, dirname(resolve(configPath)))) !== 'folder') {
    problems.push({ key: 'sourcePath', message: 'Priečinok neexistuje. Skontroluj cestu alebo ho vytvor.' })
  }
  return problems
}

export function resolveConfiguredPath(pathValue: string, baseDirectory: string): string {
  const expanded = expandEnvironmentVariables(pathValue.trim())
  if (isAbsolute(expanded)) return resolve(expanded)
  return resolve(join(baseDirectory, expanded))
}

/** What is wrong with the paths themselves; a config already on disk still loads with these. */
function pathProblems(draft: ConfigDraft, configPath: string): ConfigProblem[] {
  const resolved = (key: TextConfigKey) => resolveConfiguredPath(draft[key], dirname(resolve(configPath)))
  const problems = PATH_KEYS.flatMap((key): ConfigProblem[] => {
    if (draft[key].includes('"')) return [{ key, message: 'Zadaj cestu bez úvodzoviek.' }]
    const unset = [...draft[key].matchAll(VARIABLE_PATTERN)].find(([, name = '']) => (process.env[name] ?? '') === '')
    if (unset !== undefined) return [{ key, message: `Premenná ${unset[0]} nemá hodnotu.` }]
    if (key !== 'tmdbCachePath' && pathKind(resolved(key)) === 'file') return [{ key, message: 'Toto je súbor, nie priečinok.' }]
    return []
  })
  const holdsLibrary = (['moviesPath', 'tvShowsPath'] as const).some(
    (key) => draft[key].trim() !== '' && isUnderPath(resolved(key), resolved('unmatchedPath')),
  )
  if (draft.unmatchedPath.trim() !== '' && holdsLibrary) {
    problems.push({ key: 'unmatchedPath', message: 'Tento priečinok nesmie obsahovať knižnicu.' })
  }
  return problems
}

function expandEnvironmentVariables(value: string): string {
  return value.replace(VARIABLE_PATTERN, (match, name) => process.env[name] ?? match)
}

function pathKind(path: string): 'folder' | 'file' | 'missing' {
  try {
    return statSync(path).isDirectory() ? 'folder' : 'file'
  } catch {
    // a folder that cannot be reached is as good as missing
    return 'missing'
  }
}
