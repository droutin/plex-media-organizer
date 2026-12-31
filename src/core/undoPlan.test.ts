import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildMovieNfo } from './metadata/kodiNfo.ts'
import { matrixMetadata } from './testing/metadataFakes.ts'
import { readUndoneSteps, withUndoJournal } from './undoJournal.ts'
import { applyUndoRow, buildUndoPlan, checkUndoRow, countRetainedTagWrites } from './undoPlan.ts'
import type { PlanRow } from './types.ts'
import { undoRows } from './undoRun.ts'

function row(overrides: Partial<PlanRow>): PlanRow {
  return {
    runId: 'r1', timestamp: 't1', mode: 'Apply', action: 'Move', mediaType: 'Movie',
    source: 'C:\\Inbox\\a.mkv', destination: 'C:\\Library\\a.mkv', status: 'Moved',
    confidence: 'High', reason: '',
    ...overrides,
  }
}

describe('buildUndoPlan', () => {
  test('reverses source/destination and skips non-Moved rows', () => {
    const rows = [
      row({ source: 'C:\\Inbox\\a.mkv', destination: 'C:\\Library\\a.mkv' }),
      row({ status: 'Failed' }),
      row({ source: 'C:\\Inbox\\a.srt', destination: 'C:\\Library\\a.srt', action: 'MoveSidecar' }),
    ]
    const undoRows = buildUndoPlan(rows, new Set())
    expect(undoRows).toHaveLength(2)
    expect(undoRows[0]).toEqual({ kind: 'move', source: 'C:\\Library\\a.srt', destination: 'C:\\Inbox\\a.srt', status: 'Pending', reason: '' })
    expect(undoRows[1]).toEqual({ kind: 'move', source: 'C:\\Library\\a.mkv', destination: 'C:\\Inbox\\a.mkv', status: 'Pending', reason: '' })
  })

  test('excludes rows whose action is not reversible', () => {
    const rows = [row({ action: 'RemoveDirectory', status: 'Removed' })]
    expect(buildUndoPlan(rows, new Set())).toHaveLength(0)
  })
})

describe('checkUndoRow / applyUndoRow', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexmo-undo-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  test('marks Conflict when the file to move back is not there', async () => {
    const result = await checkUndoRow({
      kind: 'move', source: join(dir, 'missing.mkv'), destination: join(dir, 'orig.mkv'), status: 'Pending', reason: '',
    })
    expect(result.status).toBe('Conflict')
  })

  describe('a poster of the whole folder', () => {
    const undoOnce = async (rows: PlanRow[]) => {
      const logPath = join(dir, 'run.csv')
      const steps = buildUndoPlan(rows, await readUndoneSteps(logPath))
      const { rows: results } = await withUndoJournal(logPath, (record) =>
        undoRows(steps, { onRow: record, checkpoint: async () => 'continue' }),
      )
      return results.map(({ kind, status }) => `${kind} ${status}`)
    }
    const poster = () => join(dir, 'Film', 'poster.jpg')
    const posterRow = () => row({ action: 'SaveArtwork', status: 'Written', source: join(dir, 'Film'), destination: poster() })

    beforeEach(async () => {
      await mkdir(join(dir, 'Film'))
      await writeFile(poster(), '')
      await writeFile(join(dir, 'Film', 'Film.mkv'), '')
    })

    test('goes with the undo that moves its video back, not with one that could not', async () => {
      const original = join(dir, 'film.mkv')
      const rows = [row({ source: original, destination: join(dir, 'Film', 'Film.mkv') }), posterRow()]
      await writeFile(original, 'in the way')

      expect(await undoOnce(rows)).toEqual(['move Conflict', 'delete Conflict'])
      await rm(original)
      expect(await undoOnce(rows)).toEqual(['move Moved', 'delete Deleted'])
      expect(existsSync(poster())).toBe(false)
    })

    test('stays while a video of another run is there and goes with the next undo', async () => {
      const other = join(dir, 'Film', 'Film 4K.mkv')
      const rows = [row({ source: join(dir, 'film.mkv'), destination: join(dir, 'Film', 'Film.mkv') }), posterRow()]
      await writeFile(other, '')

      expect(await undoOnce(rows)).toEqual(['move Moved', 'delete Skipped'])
      await rm(other)
      expect(await undoOnce(rows)).toEqual(['delete Deleted'])
    })

    test.each<[string, Partial<PlanRow>, string[]]>([
      ['was only renamed in the folder', { source: 'old.mkv', destination: 'Film.mkv' }, ['move Moved', 'delete Deleted']],
      ['was in place already', { action: 'None', status: 'Skipped', source: 'Film.mkv', destination: 'Film.mkv' }, ['delete Deleted']],
    ])('goes when the video %s', async (_case, video, outcome) => {
      const inFolder = (name = '') => join(dir, 'Film', name)
      const rows = [row({ ...video, source: inFolder(video.source), destination: inFolder(video.destination) }), posterRow()]
      expect(await undoOnce(rows)).toEqual(outcome)
    })
  })

  test('marks Conflict when the original path already exists', async () => {
    const current = join(dir, 'current.mkv')
    const original = join(dir, 'orig.mkv')
    await writeFile(current, 'x')
    await writeFile(original, 'y')
    const result = await checkUndoRow({ kind: 'move', source: current, destination: original, status: 'Pending', reason: '' })
    expect(result.status).toBe('Conflict')
  })

  test('applyUndoRow moves the file back and marks Moved', async () => {
    const current = join(dir, 'current.mkv')
    const original = join(dir, 'nested', 'orig.mkv')
    await writeFile(current, 'x')
    const result = await applyUndoRow({ kind: 'move', source: current, destination: original, status: 'Pending', reason: '' })
    expect(result.status).toBe('Moved')
    // Verify file was moved by checking it exists
    expect(await access(original).then(() => true).catch(() => false)).toBe(true)
  })
})

describe('buildUndoPlan for metadata rows', () => {
  test('a written nfo with a backup becomes a restore row, one without stays a delete', () => {
    const rows = [
      row({ action: 'WriteNfo', status: 'Written', destination: 'C:\\Library\\a.nfo', backupPath: 'C:\\Backup\\Library\\a.nfo' }),
      row({ action: 'SaveArtwork', status: 'Written', destination: 'C:\\Library\\poster.jpg' }),
    ]
    expect(buildUndoPlan(rows, new Set())).toEqual([
      { kind: 'restore', target: 'C:\\Library\\a.nfo', backupPath: 'C:\\Backup\\Library\\a.nfo', status: 'Pending', reason: '' },
      { kind: 'delete', path: 'C:\\Library\\poster.jpg', status: 'Pending', reason: '', folder: { path: 'C:\\Library', homes: new Set(), leaving: new Set() } },
    ])
  })

  test('deletes the files of the video before its move and those of the whole folder after it', () => {
    const rows = [
      row({ source: 'C:\\Inbox\\a.mkv', destination: 'C:\\Library\\a.mkv' }),
      row({ action: 'WriteTags', status: 'Written', destination: 'C:\\Library\\a.mkv' }),
      row({ action: 'WriteNfo', status: 'Written', source: 'C:\\Inbox\\a.mkv', destination: 'C:\\Library\\a.nfo' }),
      row({ action: 'SaveArtwork', status: 'Written', source: 'C:\\Library', destination: 'C:\\Library\\poster.jpg' }),
      row({ action: 'SaveArtwork', status: 'Skipped', source: 'C:\\Library', destination: 'C:\\Library\\fanart.jpg' }),
    ]
    expect(buildUndoPlan(rows, new Set())).toEqual([
      { kind: 'delete', path: 'C:\\Library\\a.nfo', status: 'Pending', reason: '' },
      { kind: 'move', source: 'C:\\Library\\a.mkv', destination: 'C:\\Inbox\\a.mkv', status: 'Pending', reason: '' },
      { kind: 'delete', path: 'C:\\Library\\poster.jpg', status: 'Pending', reason: '', folder: { path: 'C:\\Library', homes: new Set(['c:\\inbox\\a.mkv']), leaving: new Set(['c:\\library\\a.mkv']) } },
    ])
  })

  test('deletes the folder files of a metadata run although its videos stay', () => {
    const rows = [row({ mode: 'Tag', action: 'SaveArtwork', status: 'Written', source: 'C:\\Library', destination: 'C:\\Library\\poster.jpg' })]
    expect(buildUndoPlan(rows, new Set())).toEqual([{ kind: 'delete', path: 'C:\\Library\\poster.jpg', status: 'Pending', reason: '' }])
  })

  test('counts tag writes that undo keeps', () => {
    const rows = [
      row({ action: 'WriteTags', status: 'Written' }),
      row({ action: 'WriteTags', status: 'Failed' }),
      row({ action: 'WriteNfo', status: 'Written' }),
    ]
    expect(countRetainedTagWrites(rows)).toBe(1)
  })
})

describe('undo delete rows', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexmo-undo-delete-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  const deleteRow = (path: string) => ({ kind: 'delete' as const, path, status: 'Pending' as const, reason: '' })

  test('skips a file that is already gone', async () => {
    expect((await checkUndoRow(deleteRow(join(dir, 'gone.jpg')))).status).toBe('Skipped')
  })

  test('fails for a file on a drive that is not there', async () => {
    const letter = 'QRSTUVWXYZ'.split('').find((candidate) => !existsSync(`${candidate}:\\`))
    expect((await checkUndoRow(deleteRow(`${letter}:\\Films\\poster.jpg`))).status).toBe('Failed')
  })

  test('refuses to delete an NFO plexmo did not write', async () => {
    const nfo = join(dir, 'movie.nfo')
    await writeFile(nfo, 'someone else')
    expect((await applyUndoRow(deleteRow(nfo))).status).toBe('Conflict')
    await expect(access(nfo)).resolves.toBeDefined()
  })

  test('reports an NFO path that cannot be read instead of rejecting', async () => {
    const nfo = join(dir, 'movie.nfo')
    await mkdir(nfo)
    const result = await applyUndoRow(deleteRow(nfo))
    expect(['Failed', 'Conflict']).toContain(result.status)
    expect(result.reason).not.toBe('')
  })

  test('deletes a plexmo NFO and an image', async () => {
    const nfo = join(dir, 'movie.nfo')
    const poster = join(dir, 'poster.jpg')
    await writeFile(nfo, buildMovieNfo(matrixMetadata()))
    await writeFile(poster, 'x')
    expect((await applyUndoRow(deleteRow(nfo))).status).toBe('Deleted')
    expect((await applyUndoRow(deleteRow(poster))).status).toBe('Deleted')
    await expect(access(nfo)).rejects.toThrow()
    await expect(access(poster)).rejects.toThrow()
  })
})

describe('undo restore rows', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexmo-undo-restore-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  const restoreRow = (target: string, backupPath: string) =>
    ({ kind: 'restore' as const, target, backupPath, status: 'Pending' as const, reason: '' })

  test('a regenerated nfo is restored from its backup, not deleted', async () => {
    const target = join(dir, 'movie.nfo')
    const backup = join(dir, 'backup', 'movie.nfo')
    await mkdir(join(dir, 'backup'))
    await writeFile(target, buildMovieNfo(matrixMetadata()))
    await writeFile(backup, 'old nfo')
    const [planned] = buildUndoPlan([row({ action: 'WriteNfo', status: 'Written', destination: target, backupPath: backup })], new Set())
    const result = await applyUndoRow(planned!)
    expect(result.status).toBe('Restored')
    expect(await readFile(target, 'utf8')).toBe('old nfo')
    await expect(access(backup)).rejects.toThrow()
  })

  test('the file the run wrote is kept next to the backup, not destroyed', async () => {
    const target = join(dir, 'movie.nfo')
    const backup = join(dir, 'backup', 'movie.nfo')
    await mkdir(join(dir, 'backup'))
    await writeFile(target, 'edited by hand')
    await writeFile(backup, 'old nfo')
    const result = await applyUndoRow(restoreRow(target, backup))
    expect(result.status).toBe('Restored')
    expect(await readFile(target, 'utf8')).toBe('old nfo')
    const kept = (await readdir(join(dir, 'backup'))).filter((name) => name.startsWith('movie.nfo.undone-'))
    expect(kept).toHaveLength(1)
    expect(await readFile(join(dir, 'backup', kept[0]!), 'utf8')).toBe('edited by hand')
    expect(result.reason).toBe(`Obnovené zo zálohy; súbor z behu je odložený v ${join(dir, 'backup', kept[0]!)}.`)
  })

  test('the current file goes back when the backup cannot be moved', async () => {
    const target = join(dir, 'movie.nfo')
    const backup = join(dir, 'backup', 'movie.nfo')
    await mkdir(join(dir, 'backup'))
    await writeFile(target, 'edited by hand')
    await writeFile(backup, 'old nfo')
    // a directory cannot be hard-linked or copied as a file, so moving the backup fails
    await rm(backup)
    await mkdir(backup)
    const result = await applyUndoRow(restoreRow(target, backup))
    expect(result.status).toBe('Failed')
    expect(await readFile(target, 'utf8')).toBe('edited by hand')
    expect(result.reason).toContain(backup)
  })

  test('restore is refused when the backup is missing', async () => {
    const target = join(dir, 'movie.nfo')
    const backup = join(dir, 'backup', 'movie.nfo')
    await writeFile(target, 'new')
    const result = await applyUndoRow(restoreRow(target, backup))
    expect(result.status).toBe('Conflict')
    expect(result.reason).toBe(`Záloha chýba: ${backup}`)
    expect(await readFile(target, 'utf8')).toBe('new')
  })

  test('a written nfo without backup is still deleted', async () => {
    const target = join(dir, 'movie.nfo')
    await writeFile(target, buildMovieNfo(matrixMetadata()))
    const [planned] = buildUndoPlan([row({ action: 'WriteNfo', status: 'Written', destination: target })], new Set())
    expect(planned?.kind).toBe('delete')
    expect((await applyUndoRow(planned!)).status).toBe('Deleted')
    await expect(access(target)).rejects.toThrow()
  })

  test('a failed move names the backup that still holds the old file', async () => {
    const target = join(dir, 'missing-folder', 'movie.nfo')
    const backup = join(dir, 'movie.nfo.bak')
    await writeFile(backup, 'old nfo')
    const result = await applyUndoRow(restoreRow(target, backup))
    expect(result.status).toBe('Failed')
    expect(result.reason).toContain(`ostal v zálohe ${backup}`)
    expect(await readFile(backup, 'utf8')).toBe('old nfo')
  })
})
