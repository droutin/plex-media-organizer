import { statSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { ConfigDraft, TextConfigKey } from './configFields.ts'

/** What is wrong with one setting; `message` is shown next to its field. */
export interface ConfigProblem {
  key: keyof ConfigDraft
  message: string
}

const PATH_KEYS = [
  'sourcePath', 'moviesPath', 'tvShowsPath', 'unmatchedPath', 'logsPath', 'tmdbCachePath', 'mkvToolNixPath',
] as const satisfies readonly TextConfigKey[]
const REQUIRED_PATH_KEYS = ['sourcePath', 'moviesPath', 'tvShowsPath', 'logsPath'] as const satisfies readonly TextConfigKey[]

/** Everything that keeps `draft` from being saved, at most one problem for each setting. */
export function checkConfigDraft(draft: ConfigDraft, configPath: string): ConfigProblem[] {
  // an empty path resolves to the folder of the config file, which is never what the user meant
  const empty = REQUIRED_PATH_KEYS.filter((key) => draft[key].trim() === '')
  return [
    ...empty.map((key) => ({ key, message: 'Vyplň cestu k priečinku.' })),
    ...configLoadProblems(draft, configPath).filter((problem) => !empty.some((key) => key === problem.key)),
  ]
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
  if (!isSourceUnfilled && !isDirectory(resolveConfiguredPath(draft.sourcePath, dirname(resolve(configPath))))) {
    problems.push({ key: 'sourcePath', message: 'Priečinok neexistuje. Skontroluj cestu alebo ho vytvor.' })
  }
  return problems
}

export function resolveConfiguredPath(pathValue: string, baseDirectory: string): string {
  const expanded = expandEnvironmentVariables(pathValue.trim())
  if (isAbsolute(expanded)) return resolve(expanded)
  return resolve(join(baseDirectory, expanded))
}

function expandEnvironmentVariables(value: string): string {
  return value.replace(/%([^%]+)%/g, (match, name) => process.env[name] ?? match)
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    // a folder that cannot be reached is as good as missing
    return false
  }
}
