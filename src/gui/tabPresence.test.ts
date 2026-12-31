import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test'
import { TabPresence } from './tabPresence.ts'

const CLOSED = 5
const LOST = 100

type Scene = { tabs: TabPresence; wait: (ms: number) => void; setBusy: (busy: boolean) => void }

const CASES: { name: string; play: (scene: Scene) => void; quitAt: number | null }[] = [
  { name: 'quits soon after the only tab is closed', play: ({ tabs }) => tabs.connected().left(), quitAt: CLOSED },
  {
    name: 'survives a refresh',
    play: ({ tabs, wait }) => {
      tabs.connected().left()
      wait(CLOSED - 1)
      tabs.connected()
    },
    quitAt: null,
  },
  {
    name: 'stays while a second tab is open',
    play: ({ tabs }) => {
      tabs.connected()
      tabs.connected().left()
    },
    quitAt: null,
  },
  { name: 'waits long for a lost tab', play: ({ tabs }) => tabs.connected().disconnected(), quitAt: LOST },
  {
    name: 'waits long when one of the closed tabs was lost',
    play: ({ tabs }) => {
      const sleeping = tabs.connected()
      const closed = tabs.connected()
      sleeping.disconnected()
      closed.left()
    },
    quitAt: LOST,
  },
  {
    name: 'waits another delay while a run goes on',
    play: ({ tabs, wait, setBusy }) => {
      setBusy(true)
      tabs.connected().disconnected()
      wait(LOST)
      setBusy(false)
    },
    // Counted from the end of the script, one delay after the start.
    quitAt: LOST,
  },
  { name: 'quits when no tab ever opens', play: () => undefined, quitAt: LOST },
  {
    name: 'takes a goodbye that arrives after the connection dropped',
    play: ({ tabs }) => {
      const tab = tabs.connected()
      tab.disconnected()
      tab.left()
      tab.disconnected()
    },
    quitAt: CLOSED,
  },
  {
    name: 'ignores the old connection ending after the new one opened',
    play: ({ tabs }) => {
      const old = tabs.connected()
      tabs.connected()
      old.disconnected()
      old.left()
    },
    quitAt: null,
  },
  {
    name: 'forgets a lost tab when a new one connects',
    play: ({ tabs }) => {
      tabs.connected().disconnected()
      tabs.connected().left()
    },
    quitAt: CLOSED,
  },
  {
    name: 'does not postpone quitting for a repeated goodbye',
    play: ({ tabs, wait }) => {
      const tab = tabs.connected()
      tab.left()
      wait(CLOSED - 1)
      tab.left()
    },
    quitAt: 1,
  },
  {
    name: 'gives a page being opened the long delay again when extended',
    play: ({ tabs, wait }) => {
      tabs.connected().left()
      wait(CLOSED - 1)
      tabs.extend()
    },
    quitAt: LOST,
  },
  {
    name: 'never quits once stopped',
    play: ({ tabs }) => {
      const tab = tabs.connected()
      tabs.stop()
      tab.left()
    },
    quitAt: null,
  },
]

describe('TabPresence', () => {
  beforeEach(() => void jest.useFakeTimers())
  afterEach(() => void jest.useRealTimers())

  test.each(CASES)('$name', ({ play, quitAt }) => {
    let quits = 0
    let busy = false
    const tabs = new TabPresence({
      closedDelayMs: CLOSED,
      lostDelayMs: LOST,
      isBusy: () => busy,
      onAbandoned: () => void (quits += 1),
    })
    play({ tabs, wait: (ms) => void jest.advanceTimersByTime(ms), setBusy: (next) => void (busy = next) })

    if (quitAt !== null) {
      jest.advanceTimersByTime(quitAt - 1)
      expect(quits).toBe(0)
      jest.advanceTimersByTime(1)
      expect(quits).toBe(1)
    }
    jest.advanceTimersByTime(LOST * 3)
    expect(quits).toBe(quitAt === null ? 0 : 1)
  })
})
