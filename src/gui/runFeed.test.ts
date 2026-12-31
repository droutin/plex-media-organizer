import { expect, spyOn, test } from 'bun:test'
import type { ApplyEvent } from './protocol.ts'
import { RunFeed } from './runFeed.ts'

const movie = { action: 'Move', mediaType: 'Movie', source: 'a.mkv', destination: 'A.mkv', status: 'Planned', confidence: 'High', reason: '' } as const
const step = (index: number): ApplyEvent => ({ type: 'step', index, total: 2, itemKey: 'a.mkv', row: movie })
const rowDone = (index: number): ApplyEvent => ({ type: 'row', index, total: 2, itemKey: 'a.mkv', isLeftOut: false, row: { ...movie, status: 'Moved' } })
const rewriting = (percent: number): ApplyEvent => ({ type: 'activity', activity: { kind: 'rewriting', percent } })

test('a late follower gets every row, only the newest state, and then what comes next', async () => {
  const feed = new RunFeed<ApplyEvent>()
  for (const event of [step(0), rewriting(10), rewriting(90), rowDone(0), step(1), rewriting(5)]) feed.publish(event)
  feed.publish({ type: 'control', state: 'paused' })
  feed.publish({ type: 'control', state: 'running' })
  const received: ApplyEvent[] = []
  const following = feed.follow((event) => received.push(event))
  feed.publish(rowDone(1))
  feed.close()
  await following
  expect(received).toEqual([rowDone(0), step(1), rewriting(5), { type: 'control', state: 'running' }, rowDone(1)])
})

test('a follower that throws is dropped with one warning and the others go on', async () => {
  const warned = spyOn(console, 'warn').mockImplementation(() => undefined)
  const feed = new RunFeed<ApplyEvent>()
  const broken = feed.follow(() => {
    throw new Error('client gone')
  })
  const received: ApplyEvent[] = []
  void feed.follow((event) => received.push(event))
  feed.publish(rowDone(0))
  feed.publish(rowDone(1))
  await broken
  expect(received).toEqual([rowDone(0), rowDone(1)])
  expect(warned).toHaveBeenCalledTimes(1)
  warned.mockRestore()
})
