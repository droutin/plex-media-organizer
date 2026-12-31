import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { openBrowser } from './openBrowser.ts'

const URL = 'http://127.0.0.1:5000/?t=abc'

describe('openBrowser', () => {
  afterEach(() => {
    spyOn(console, 'warn').mockRestore()
  })

  test.each([
    ['win32', ['rundll32', 'url.dll,FileProtocolHandler', URL]],
    ['darwin', ['open', URL]],
    ['linux', ['xdg-open', URL]],
  ] as const)('runs the default-browser command on %s', (platform, expected) => {
    const calls: string[][] = []

    const opened = openBrowser(URL, platform, (argv) => calls.push(argv))

    expect(opened).toBe(true)
    expect(calls).toEqual([[...expected]])
  })

  test('warns with the URL and reports the failure instead of throwing when the command cannot start', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined)

    const opened = openBrowser(URL, 'linux', () => {
      throw new Error('ENOENT: xdg-open')
    })

    expect(opened).toBe(false)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toContain(URL)
  })
})
