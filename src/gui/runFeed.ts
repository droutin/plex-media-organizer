import type { RunEvent } from './protocol.ts'

// an older one of these says nothing a newer one does not
const NEWEST_ONLY: ReadonlySet<RunEvent['type']> = new Set(['progress', 'step', 'activity', 'control'])

/** The events of one run, for every client that follows it, whenever it joins. */
export class RunFeed<Event extends RunEvent> {
  private readonly history: Event[] = []
  private readonly followers = new Map<(event: Event) => void, () => void>()
  private isClosed = false

  publish(event: Event): void {
    if (NEWEST_ONLY.has(event.type)) {
      const older = this.history.findIndex((past) => past.type === event.type)
      if (older !== -1) this.history.splice(older, 1)
    }
    this.history.push(event)
    for (const emit of [...this.followers.keys()]) this.deliver(emit, event)
  }

  /** Replays the past events, then passes on new ones; resolves when the run ends or the follower is gone. */
  follow(emit: (event: Event) => void, gone?: AbortSignal): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>()
    this.followers.set(emit, resolve)
    gone?.addEventListener('abort', () => this.release(emit), { once: true })
    for (const event of [...this.history]) this.deliver(emit, event)
    if (this.isClosed || gone?.aborted) this.release(emit)
    return promise
  }

  close(): void {
    this.isClosed = true
    for (const emit of [...this.followers.keys()]) this.release(emit)
  }

  private deliver(emit: (event: Event) => void, event: Event): void {
    if (!this.followers.has(emit)) return
    try {
      emit(event)
    } catch (error) {
      this.release(emit)
      console.warn('Klient sa odpojil, beh pokračuje bez neho.', error)
    }
  }

  /** Lets a follower go; it gets no more events. */
  release(emit: (event: Event) => void): void {
    this.followers.get(emit)?.()
    this.followers.delete(emit)
  }
}
