import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { access, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyPlan, removeEmptyFolders } from './applyPlan.ts'
import type { PlanRow } from './types.ts'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plexorg-apply-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

function row(overrides: Partial<PlanRow>): PlanRow {
  return {
    runId: 'r1', timestamp: 't1', mode: 'Apply', action: 'Move', mediaType: 'Movie',
    source: '', destination: '', status: 'Planned', confidence: 'High', reason: '',
    ...overrides,
  }
}

describe('applyPlan', () => {
  test('moves a Planned file and marks it Moved', async () => {
    const source = join(dir, 'movie.mkv')
    const destination = join(dir, 'out', 'movie.mkv')
    await writeFile(source, 'content')

    const [result] = await applyPlan([row({ source, destination })])
    expect(result?.status).toBe('Moved')
    await expect(access(destination)).resolves.toBeDefined()
    await expect(access(source)).rejects.toThrow()
  })

  test('leaves non-Planned rows untouched', async () => {
    const skipped = row({ status: 'Skipped', source: join(dir, 'nope.mkv') })
    const [result] = await applyPlan([skipped])
    expect(result).toEqual(skipped)
  })

  test('marks Failed when the source no longer exists', async () => {
    const [result] = await applyPlan([
      row({ source: join(dir, 'missing.mkv'), destination: join(dir, 'out', 'missing.mkv') }),
    ])
    expect(result?.status).toBe('Failed')
    expect(result?.reason).toContain('neexistuje')
  })

  test('marks Conflict when the destination appeared during the run', async () => {
    const source = join(dir, 'movie.mkv')
    const destination = join(dir, 'movie-out.mkv')
    await writeFile(source, 'content')
    await writeFile(destination, 'already here')

    const [result] = await applyPlan([row({ source, destination })])
    expect(result?.status).toBe('Conflict')
  })
})

describe('removeEmptyFolders', () => {
  test('removes empty directories deepest-first and reports them', async () => {
    await mkdir(join(dir, 'a', 'b'), { recursive: true })
    await writeFile(join(dir, 'a', 'keep.txt'), 'x')

    const rows = await removeEmptyFolders(dir, { runId: 'r1', timestamp: 't1', mode: 'Apply' })
    expect(rows.some((r) => r.source === join(dir, 'a', 'b') && r.status === 'Removed')).toBe(true)

    const remaining = await readdir(join(dir, 'a'))
    expect(remaining).toEqual(['keep.txt'])
  })
})
