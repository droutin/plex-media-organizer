import { followPresence, leavePresence } from './api.ts'
import { hasApiCode } from './apiError.ts'

const RETRY_DELAY_MS = 1000
const MAX_FAILURES = 5

/** Keeps the server told that this tab is open, and says goodbye when the page goes away. */
export function keepPresence(): void {
  let tab = connect()
  window.addEventListener('pagehide', () => tab.leave())
  // A page restored from the back/forward cache has already said goodbye.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) tab = connect()
  })
}

function connect(): { leave(): void } {
  const leaving = new AbortController()
  let connection: string | null = null

  async function follow(): Promise<void> {
    let failures = 0
    while (failures < MAX_FAILURES) {
      try {
        await followPresence(leaving.signal, (id) => {
          connection = id
          failures = 0
        })
      } catch (error) {
        if (!leaving.signal.aborted && !hasApiCode(error, 'network')) throw error
      }
      if (leaving.signal.aborted) return
      failures += 1
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS))
      if (leaving.signal.aborted) return
    }
    console.warn('Server neodpovedá, karta sa prestala hlásiť.')
  }

  void follow()
  return {
    leave() {
      if (connection !== null) {
        leavePresence(connection).catch((error: unknown) => {
          if (!hasApiCode(error, 'network')) throw error
        })
      }
      // Without this a page kept in the back/forward cache would go on reconnecting.
      leaving.abort()
    },
  }
}
