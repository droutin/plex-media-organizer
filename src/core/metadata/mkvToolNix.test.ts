import { describe, expect, test } from 'bun:test'
import {
  attachmentNamesFromIdentify,
  coverAttachmentArgs,
  isMkvToolNixAvailable,
  mkvMergeOutcome,
  mkvPropeditOutcome,
  mkvToolNixPaths,
  remuxArgs,
  remuxOutputPath,
  tagsArgs,
} from './mkvToolNix.ts'
import { runProcess } from './runProcess.ts'

describe('mkvToolNixPaths', () => {
  test('points at both executables in the configured directory', () => {
    expect(mkvToolNixPaths('D:\\Tools\\MKVToolNix')).toEqual({
      mkvpropedit: 'D:\\Tools\\MKVToolNix\\mkvpropedit.exe',
      mkvmerge: 'D:\\Tools\\MKVToolNix\\mkvmerge.exe',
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
    expect(remuxOutputPath('D:\\Movies\\m.mkv')).toBe('D:\\Movies\\m.mkv.remux.tmp')
  })

  test('copies every track, attachment and tag into the output', () => {
    expect(remuxArgs('C:\\m.mkv', 'C:\\m.mkv.remux.tmp')).toEqual(['-o', 'C:\\m.mkv.remux.tmp', 'C:\\m.mkv'])
  })
})

describe('attachmentNamesFromIdentify', () => {
  test('lists attachment file names', () => {
    const json = JSON.stringify({ attachments: [{ id: 1, file_name: 'cover.jpg' }, { id: 2, file_name: 'font.ttf' }] })
    expect(attachmentNamesFromIdentify(json)).toEqual(['cover.jpg', 'font.ttf'])
  })

  test('returns an empty list when the file has no attachments', () => {
    expect(attachmentNamesFromIdentify(JSON.stringify({ container: {} }))).toEqual([])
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

describe.skipIf(process.platform !== 'win32')('runProcess', () => {
  test('captures output and exit code', async () => {
    const result = await runProcess('cmd.exe', ['/c', 'echo hello& exit 3'])
    expect(result.exitCode).toBe(3)
    expect(result.stdout.trim()).toBe('hello')
  })

  test('rejects when the executable does not exist', async () => {
    await expect(runProcess('C:\\definitely\\not\\here.exe', [])).rejects.toThrow()
  })
})
