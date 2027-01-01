import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import {
  coverAttachmentArgs,
  isMkvToolNixAvailable,
  mediaInfoFromIdentify,
  mkvMergeOutcome,
  mkvPropeditOutcome,
  mkvToolNixPaths,
  progressReader,
  remuxArgs,
  remuxOutputPath,
  renameWhenFree,
  tagsArgs,
} from './mkvToolNix.ts'
import { runProcess } from './runProcess.ts'

describe('mkvToolNixPaths', () => {
  test('points at both executables in the configured directory', () => {
    expect(mkvToolNixPaths('D:\\Tools\\MKVToolNix')).toEqual({
      mkvpropedit: 'D:\\Tools\\MKVToolNix\\mkvpropedit.exe',
      mkvmerge: 'D:\\Tools\\MKVToolNix\\mkvmerge.exe',
      mkvextract: 'D:\\Tools\\MKVToolNix\\mkvextract.exe',
    })
  })

  test('is unavailable when the executables are missing', () => {
    expect(isMkvToolNixAvailable(mkvToolNixPaths('C:\\definitely\\not\\here'))).toBe(false)
  })
})

describe('command arguments', () => {
  test('adds a cover attachment', () => {
    expect(coverAttachmentArgs('C:\\m.mkv', 'C:\\t\\c.jpg', false)).toEqual([
      'C:\\m.mkv',
      '--attachment-name',
      'cover.jpg',
      '--attachment-mime-type',
      'image/jpeg',
      '--add-attachment',
      'C:\\t\\c.jpg',
    ])
  })

  test('deletes the previous cover before adding the new one', () => {
    expect(coverAttachmentArgs('C:\\m.mkv', 'C:\\t\\c.jpg', true).slice(0, 3)).toEqual([
      'C:\\m.mkv',
      '--delete-attachment',
      'name:cover.jpg',
    ])
  })

  test('sets the segment title and replaces global tags', () => {
    expect(tagsArgs('C:\\m.mkv', 'A = B', 'C:\\t\\tags.xml')).toEqual([
      'C:\\m.mkv',
      '--edit',
      'info',
      '--set',
      'title=A = B',
      '--tags',
      'global:C:\\t\\tags.xml',
    ])
  })
})

describe('remux arguments', () => {
  test('writes the remux next to the video', () => {
    const pathOf = (name: string) => remuxOutputPath(join('D:\\Movies', name))
    expect(pathOf('m.mkv')).toMatch(/^D:\\Movies\\m\.mkv\.[0-9a-f]{8}\.remux\.tmp$/)
    // 255 characters is the limit of Windows
    const long = '🎬'.repeat(120)
    expect(basename(pathOf(`${long}1.mkv`)).length).toBeLessThanOrEqual(255)
    expect(pathOf(`${long}1.mkv`)).not.toBe(pathOf(`${long}2.mkv`))
    expect(pathOf(`${long}1.mkv`)).toBe(pathOf(`${long}1.mkv`))
  })

  test('copies every track, attachment and tag into the output', () => {
    expect(remuxArgs('C:\\m.mkv', 'C:\\m.mkv.remux.tmp', { segmentUid: null, previousSegmentUid: null, nextSegmentUid: null, legacyLanguages: [{ trackId: 1, language: 'cze' }] })).toEqual([
      '-o', 'C:\\m.mkv.remux.tmp', '--language', '1:cze', 'C:\\m.mkv',
    ])
  })
})

describe('mediaInfoFromIdentify', () => {
  test('lists attachments with their ids and file names', () => {
    const json = JSON.stringify({ attachments: [{ id: 1, file_name: 'cover.jpg' }, { id: 2, file_name: 'font.ttf' }] })
    expect(mediaInfoFromIdentify(json).attachments).toEqual([{ id: 1, file_name: 'cover.jpg' }, { id: 2, file_name: 'font.ttf' }])
  })

  test('returns an empty list when the file has no attachments', () => {
    expect(mediaInfoFromIdentify(JSON.stringify({ container: {} })).attachments).toEqual([])
  })
})

describe('mkvPropeditOutcome', () => {
  test('treats exit code 0 as success', () => {
    expect(mkvPropeditOutcome({ exitCode: 0, stdout: 'Done.\n', stderr: '' })).toEqual({ ok: true, warning: '' })
  })

  test('treats exit code 1 as success with the warning line', () => {
    const stdout = 'The file is being analyzed.\nWarning: something odd\nDone.\n'
    expect(mkvPropeditOutcome({ exitCode: 1, stdout, stderr: '' })).toEqual({
      ok: true,
      warning: 'mkvpropedit varovanie: Warning: something odd',
    })
  })

  test('treats exit code 2 as failure with the error line', () => {
    const stdout = 'The file is being analyzed.\nError: The file could not be opened.\n'
    expect(mkvPropeditOutcome({ exitCode: 2, stdout, stderr: '' })).toEqual({
      ok: false,
      error: 'mkvpropedit zlyhal (kód 2): Error: The file could not be opened.',
    })
  })
})

describe('mkvMergeOutcome', () => {
  test('treats exit code 1 as success with the warning line', () => {
    const stdout = 'Progress: 100%\nWarning: odd timestamps\n'
    expect(mkvMergeOutcome({ exitCode: 1, stdout, stderr: '' })).toEqual({
      ok: true,
      warning: 'mkvmerge varovanie: Warning: odd timestamps',
    })
  })

  test('treats exit code 2 as failure with the error line', () => {
    const stdout = 'Error: There is not enough space on the disk.\n'
    expect(mkvMergeOutcome({ exitCode: 2, stdout, stderr: '' })).toEqual({
      ok: false,
      error: 'mkvmerge zlyhal (kód 2): Error: There is not enough space on the disk.',
    })
  })
})

describe('progressReader', () => {
  test.each<[string, string[], number[]]>([
    ['one line per chunk', ['Progress: 0%\r', 'Progress: 11%\r'], [0, 11]],
    ['a line split across chunks', ['Progress: 1', '1%', '\r'], [11]],
    ['several lines in one chunk', ['Progress: 99%\rProgress: 100%\rThe cue entries are being written.\r\n'], [99, 100]],
    ['a repeated percentage', ['Progress: 11%\rProgress: 11%\r'], [11]],
    ['another language', ['Fortschritt: 42%\r'], [42]],
    ['a percentage in a file name', ["'C:\\100% Wolf.mkv': Using the demultiplexer.\r\n"], []],
  ])('reports each new percentage from %s', (_case, chunks, expected) => {
    const percents: number[] = []
    const read = progressReader((percent) => percents.push(percent))
    for (const chunk of chunks) read(chunk)
    expect(percents).toEqual(expected)
  })
})

// renaming over a directory fails with EPERM on Windows, the same code as a file held by another program
describe.skipIf(process.platform !== 'win32')('renameWhenFree', () => {
  let dir: string
  let from: string
  let to: string
  let waits: number[]
  let waitingReports: number

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexmo-rename-'))
    from = join(dir, 'new.mkv')
    to = join(dir, 'video.mkv')
    waits = []
    waitingReports = 0
    await writeFile(from, 'new')
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  function renameWith(afterWait: () => Promise<void>): Promise<void> {
    return renameWhenFree(from, to, {
      beforeAttempt: async () => undefined,
      onWaiting: () => {
        waitingReports += 1
      },
      wait: async (ms) => {
        waits.push(ms)
        await afterWait()
      },
    })
  }

  test('waits until the target is free and then replaces it', async () => {
    await mkdir(to)
    await renameWith(async () => {
      if (waits.length === 2) await rmdir(to)
    })
    expect(await readFile(to, 'utf8')).toBe('new')
    expect(waits).toEqual([1_000, 2_000])
    expect(waitingReports).toBe(1)
  })

  test('gives up after 60 s and says another program holds the file', async () => {
    await mkdir(to)
    await expect(renameWith(async () => undefined)).rejects.toThrow(/Súbor drží iný program: .*EPERM/)
    expect(waits.reduce((total, ms) => total + ms, 0)).toBe(60_000)
  })

  test('fails at once on any other error', async () => {
    await rm(from)
    await expect(renameWith(async () => undefined)).rejects.toThrow('ENOENT')
    expect(waits).toEqual([])
    expect(waitingReports).toBe(0)
  })
})

describe.skipIf(process.platform !== 'win32')('runProcess', () => {
  test('kills the program when its signal aborts and rejects with the reason', async () => {
    const abort = new AbortController()
    const script = "console.log('up'); setInterval(() => {}, 1000)"
    const running = runProcess(process.execPath, ['-e', script], () => abort.abort(new Error('zastavené')), abort.signal)
    await expect(running).rejects.toThrow('zastavené')
  })

  test('passes output on while it still returns all of it', async () => {
    const parts: string[] = []
    const result = await runProcess('cmd.exe', ['/c', 'echo one& echo two'], (text) => parts.push(text))
    expect(result.stdout).toBe('one\r\ntwo\r\n')
    expect(parts.join('')).toBe(result.stdout)
  })

  test('captures output and exit code', async () => {
    const result = await runProcess('cmd.exe', ['/c', 'echo hello& exit 3'])
    expect(result.exitCode).toBe(3)
    expect(result.stdout.trim()).toBe('hello')
  })

  test('rejects when the executable does not exist', async () => {
    await expect(runProcess('C:\\definitely\\not\\here.exe', [])).rejects.toThrow()
  })
})
