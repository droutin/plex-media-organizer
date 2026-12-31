import { describe, expect, test } from 'bun:test'
import type { PlanEvent } from '../protocol.ts'
import { ApiError } from './apiError.ts'
import { followToEnd, type Connect } from './followRun.ts'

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

  test('rejects when the server refuses the first request', async () => {
    await expect(follow([refuses('busy')], true)).rejects.toMatchObject({ code: 'busy' })
  })
})
