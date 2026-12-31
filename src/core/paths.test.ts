import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { existsSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { backupPathFor, ensureDirectory, hasErrorCode, isUnderPath, moveFileNoClobber, samePath, shouldCopyInsteadOfLink, stripTrailingSep, retryWhileBusy } from './paths.ts'

describe('stripTrailingSep', () => {
  test('removes trailing backslashes and slashes', () => {
    expect(stripTrailingSep('C:\\Movies\\')).toBe('C:\\Movies')
    expect(stripTrailingSep('C:\\Movies')).toBe('C:\\Movies')
  })
})

describe('isUnderPath', () => {
  test('true for a direct child, case-insensitive', () => {
    expect(isUnderPath('C:\\Library\\Movies\\Inception (2010)', 'c:\\library\\movies')).toBe(true)
  })

  test('true when candidate equals root', () => {
    expect(isUnderPath('C:\\Library\\Movies', 'C:\\Library\\Movies\\')).toBe(true)
  })

  test('false for a sibling with a shared prefix', () => {
    expect(isUnderPath('C:\\Library\\MoviesExtra', 'C:\\Library\\Movies')).toBe(false)
  })

  test('false for an unrelated path', () => {
    expect(isUnderPath('C:\\Inbox\\file.mkv', 'C:\\Library\\Movies')).toBe(false)
  })
})

describe('samePath', () => {
  test('true for same path with different casing and trailing separator', () => {
    expect(samePath('C:\\Inbox\\Movie.mkv', 'c:\\inbox\\movie.mkv')).toBe(true)
  })

  test('false for different paths', () => {
    expect(samePath('C:\\Inbox\\Movie.mkv', 'C:\\Inbox\\Other.mkv')).toBe(false)
  })
})

describe('backupPathFor', () => {
  test('puts the drive letter as the first folder under the backup dir', () => {
    expect(backupPathFor('L:\\logs\\backup\\run1', 'D:\\TV\\Show\\tvshow.nfo')).toBe('L:\\logs\\backup\\run1\\D\\TV\\Show\\tvshow.nfo')
  })

  test('puts the server and share of a UNC path as the first folders', () => {
    expect(backupPathFor('L:\\logs\\backup\\run1', '\\\\server\\share\\x\\poster.jpg')).toBe('L:\\logs\\backup\\run1\\server\\share\\x\\poster.jpg')
  })
})

describe('moveFileNoClobber', () => {
  test('moves the file and removes the source', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'plexmo-move-'))
    try {
      await writeFile(join(dir, 'a.txt'), 'old', 'utf8')
      await moveFileNoClobber(join(dir, 'a.txt'), join(dir, 'b.txt'))
      expect(await readFile(join(dir, 'b.txt'), 'utf8')).toBe('old')
      expect(existsSync(join(dir, 'a.txt'))).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('refuses an existing target and keeps both files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'plexmo-move-'))
    try {
      await writeFile(join(dir, 'a.txt'), 'old', 'utf8')
      await writeFile(join(dir, 'b.txt'), 'other', 'utf8')
      await expect(moveFileNoClobber(join(dir, 'a.txt'), join(dir, 'b.txt'))).rejects.toThrow()
      expect(await readFile(join(dir, 'a.txt'), 'utf8')).toBe('old')
      expect(await readFile(join(dir, 'b.txt'), 'utf8')).toBe('other')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

function errorWithCode(code: string): Error {
  return Object.assign(new Error(code), { code })
}

// A file system without hard links is not available to a test: `link` is made to fail with EXDEV so the copy fallback runs.
describe('moveFileNoClobber copy fallback', () => {
  afterEach(() => {
    spyOn(fsPromises, 'link').mockRestore()
    spyOn(fsPromises, 'rm').mockRestore()
  })

  test('removes the copy and keeps the source when deleting the source fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'plexmo-move-'))
    try {
      const from = join(dir, 'a.txt')
      const to = join(dir, 'b.txt')
      await writeFile(from, 'old', 'utf8')
      spyOn(fsPromises, 'link').mockRejectedValue(errorWithCode('EXDEV'))
      const realRm = fsPromises.rm
      spyOn(fsPromises, 'rm').mockImplementation(async (path, options) => {
        if (path === from) throw errorWithCode('EBUSY')
        await realRm(path, options)
      })
      await expect(moveFileNoClobber(from, to)).rejects.toThrow('EBUSY')
      expect(await readFile(from, 'utf8')).toBe('old')
      expect(existsSync(to)).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('leaves an existing target alone when the copy is refused', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'plexmo-move-'))
    try {
      await writeFile(join(dir, 'a.txt'), 'old', 'utf8')
      await writeFile(join(dir, 'b.txt'), 'other', 'utf8')
      spyOn(fsPromises, 'link').mockRejectedValue(errorWithCode('EXDEV'))
      await expect(moveFileNoClobber(join(dir, 'a.txt'), join(dir, 'b.txt'))).rejects.toMatchObject({ code: 'EEXIST' })
      expect(await readFile(join(dir, 'b.txt'), 'utf8')).toBe('other')
      expect(await readFile(join(dir, 'a.txt'), 'utf8')).toBe('old')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('hasErrorCode', () => {
  test('matches the code of an error and nothing else', () => {
    expect(hasErrorCode(errorWithCode('ENOENT'), 'ENOENT')).toBe(true)
    expect(hasErrorCode(errorWithCode('EEXIST'), 'ENOENT')).toBe(false)
    expect(hasErrorCode(new Error('plain'), 'ENOENT')).toBe(false)
    expect(hasErrorCode({ code: 'ENOENT' }, 'ENOENT')).toBe(false)
    expect(hasErrorCode(undefined, 'ENOENT')).toBe(false)
  })
})

describe('shouldCopyInsteadOfLink', () => {
  test.each(['EXDEV', 'EPERM', 'ENOTSUP', 'ENOSYS'])('%s means links are unavailable', (code) => {
    expect(shouldCopyInsteadOfLink(errorWithCode(code))).toBe(true)
  })

  test.each(['EEXIST', 'ENOENT', 'EACCES'])('%s is a real failure', (code) => {
    expect(shouldCopyInsteadOfLink(errorWithCode(code))).toBe(false)
  })

  test('a value that is not an error is a real failure', () => {
    expect(shouldCopyInsteadOfLink('EPERM')).toBe(false)
  })
})

describe('ensureDirectory', () => {
  // Bun on Windows throws EPERM for mkdir(recursive) on a drive root that exists.
  test('an existing drive root is accepted', () => {
    const root = parse(tmpdir()).root
    expect(() => ensureDirectory(root)).not.toThrow()
  })

  test('a missing folder is created with its parents', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'plexmo-ensure-'))
    try {
      const nested = join(dir, 'a', 'b')
      ensureDirectory(nested)
      expect(existsSync(nested)).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('retryWhileBusy', () => {
  const failing = (code: string, times: number) => {
    let calls = 0
    return async () => {
      if (calls++ < times) throw Object.assign(new Error(code), { code })
      return calls
    }
  }

  test.each(['EPERM', 'EBUSY'])('tries again after %s', async (code) => {
    expect(await retryWhileBusy(failing(code, 2), 1)).toBe(3)
  })

  test('gives up on a file that stays busy', async () => {
    await expect(retryWhileBusy(failing('EBUSY', 100), 1)).rejects.toThrow('EBUSY')
  })

  test('fails at once on another error', async () => {
    await expect(retryWhileBusy(failing('ENOENT', 1), 1)).rejects.toThrow('ENOENT')
  })
})
