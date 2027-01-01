import { describe, expect, test } from 'bun:test'
import type { PlanEvent } from '../protocol.ts'
import { ApiError } from './apiError.ts'
import { followToEnd, missingRun, waitForRunEnd, type Connect, type RunEnd } from './followRun.ts'

const progress = (done: number): PlanEvent => ({ type: 'progress', done, total: 9 })
const cancelled: PlanEvent = { type: 'cancelled' }
const sends =
  (...events: PlanEvent[]): Connect<PlanEvent> =>
  async (onEvent) =>
    events.forEach(onEvent)
const cut: Connect<PlanEvent> = async (onEvent) => {
  onEvent(progress(1))
  throw new ApiError('network', 0, 'cut')
}
const refuses =
  (code: ApiError['code']): Connect<PlanEvent> =>
  async () => {
    throw new ApiError(code, 409, code)
  }

/** Follows with the given connections in order, the last one repeated; `seen` starts over with each. */
async function follow(connections: [Connect<PlanEvent>, ...Connect<PlanEvent>[]], isActive: boolean) {
  const waits: number[] = []
  let opened = 0
  let seen: PlanEvent[] = []
  const next: Connect<PlanEvent> = (onEvent) => (connections[opened - 1] ?? connections[connections.length - 1] ?? cut)(onEvent)
  const end = await followToEnd<PlanEvent>({
    connect: next,
    join: next,
    isActive: async () => isActive,
    onConnect: () => {
      opened += 1
      seen = []
    },
    onEvent: (event) => seen.push(event),
    wait: async (ms) => void waits.push(ms),
  })
  return { end, seen, opened, waits }
}

describe('followToEnd', () => {
  test('joins a broken run again and shows its replayed events once', async () => {
    const { end, seen, waits } = await follow([cut, sends(progress(1), progress(2), cancelled)], true)
    expect(end).toEqual({ kind: 'finished' })
    expect(seen).toEqual([progress(1), progress(2), cancelled])
    expect(waits).toEqual([2000])
  })

  test('gives up after five more joins', async () => {
    const { end, opened } = await follow([sends(progress(1))], true)
    expect(end.kind === 'lost' && end.error.message).toBe('Spojenie s behom sa prerušilo.')
    expect(opened).toBe(6)
  })

  test('keeps joining a long run whose drops are apart, because each connection got further', async () => {
    const drops = Array.from({ length: 8 }, (_, step) => sends(progress(step + 1)))
    const { end, opened } = await follow([cut, ...drops, sends(cancelled)], true)
    expect(end).toEqual({ kind: 'finished' })
    expect(opened).toBe(10)
  })

  test.each([
    ['the server no longer runs it', [sends(progress(1))] as const, false],
    ['it ended before the next join', [cut, refuses('wrong-state')] as const, true],
  ])('reports a run as lost when %s', async (_case, [first, ...rest], isActive) => {
    const connections: [Connect<PlanEvent>, ...Connect<PlanEvent>[]] = [first, ...rest, sends()]
    expect((await follow(connections, isActive)).end.kind).toBe('lost')
  })

  test('reports the error the server sent', async () => {
    const { end } = await follow([sends({ type: 'error', code: 'internal', message: 'disk' })], true)
    expect(end.kind === 'failed' && end.error.message).toBe('disk')
  })

  test.each(['busy', 'wrong-state'] as const)('rejects when the server refuses the first request with %s', async (code) => {
    await expect(follow([refuses(code)], false)).rejects.toMatchObject({ code })
  })
})

describe('waitForRunEnd', () => {
  const failed: RunEnd = { kind: 'failed', error: new ApiError('internal', 200, 'disk') }
  const lost: RunEnd = { kind: 'lost', error: new ApiError('network', 0, 'cut') }
  const gone = async (): Promise<RunEnd> => {
    throw new ApiError('network', 0, 'gone')
  }
  const cases: Array<[string, () => Promise<RunEnd>, boolean, RunEnd]> = [
    ['a finished run', async () => ({ kind: 'finished' }), false, { kind: 'finished' }],
    ['a failed run with its error', async () => failed, false, failed],
    ['a lost run that is still active as lost', async () => lost, true, lost],
    ['a lost run that is over as finished', async () => lost, false, { kind: 'finished' }],
    ['a server that is gone as finished', gone, false, { kind: 'finished' }],
  ]
  test.each(cases)('reports %s', async (_case, follow, isActive, end) => {
    expect(await waitForRunEnd({ follow, isActive: async () => isActive })).toEqual(end)
  })
})

test.each<[ApiError['code'], ReturnType<typeof missingRun>]>([
  ['removed', 'removed'],
  ['wrong-state', 'ended'],
  ['network', null],
])('a run refused with %s is told apart from one that has ended', (code, missing) => {
  expect(missingRun(new ApiError(code, 409, code))).toBe(missing)
})
