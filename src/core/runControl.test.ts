import { describe, expect, test } from 'bun:test'
import { RunControl } from './runControl.ts'

const newVideo = { startsVideo: true }
const sameVideo = { startsVideo: false }

describe('RunControl', () => {
  test('a pause holds the next step until resume, also when it is paused again', async () => {
    const control = new RunControl()
    control.pause()
    let passed = false
    const waiting = control.checkpoint(sameVideo).then((answer) => {
      passed = true
      return answer
    })
    control.resume()
    control.pause()
    await Bun.sleep(5)
    expect(passed).toBe(false)

    control.resume()
    expect(await waiting).toBe('continue')
  })

  test('a cancel stops at the next video and lets the current one finish', async () => {
    const control = new RunControl()
    control.cancel()
    expect(await control.checkpoint(sameVideo)).toBe('continue')
    expect(await control.checkpoint(newVideo)).toBe('stop')
  })

  test('a cancel releases a paused run', async () => {
    const control = new RunControl()
    control.pause()
    const waiting = control.checkpoint(newVideo)
    control.cancel()
    expect(await waiting).toBe('stop')
  })

  test('a cancelled run cannot be paused or resumed', () => {
    const control = new RunControl()
    control.cancel()
    expect([control.pause(), control.resume(), control.state]).toEqual([false, false, 'cancelling'])
  })
})
