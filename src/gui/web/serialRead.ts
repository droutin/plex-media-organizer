/**
 * Runs `read` one at a time, so a late answer never comes after a newer one. A call made while one is on its way
 * gets the answer of the next one, which was asked for after the call.
 */
export function serialRead<Answer>(read: () => Promise<Answer>): () => Promise<Answer> {
  let current: Promise<Answer> | null = null
  let next: Promise<Answer> | null = null

  function start(): Promise<Answer> {
    const answer = read().finally(() => {
      current = null
    })
    current = answer
    return answer
  }

  return () => {
    if (next !== null) return next
    if (current === null) return start()
    const again = () => {
      next = null
      return start()
    }
    next = current.then(again, again)
    return next
  }
}
