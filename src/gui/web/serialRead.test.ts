import { expect, test } from 'bun:test'
import { serialRead } from './serialRead.ts'

test('a call made during a read shares the answer of the next one, which starts after it', async () => {
  const reads: Array<PromiseWithResolvers<number>> = []
  const read = serialRead(() => {
    const answer = Promise.withResolvers<number>()
    reads.push(answer)
    return answer.promise
  })
  const first = read()
  const second = read()
  const third = read()
  expect(reads).toHaveLength(1)

  reads[0]!.reject(new Error('offline'))
  await expect(first).rejects.toThrow('offline')
  await Bun.sleep(0)
  reads[1]!.resolve(2)

  expect(await Promise.all([second, third])).toEqual([2, 2])
  expect(reads).toHaveLength(2)
})
