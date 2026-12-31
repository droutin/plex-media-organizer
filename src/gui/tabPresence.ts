/** What one tab's connection can report; both are safe to repeat and to call in any order. */
export type TabConnection = {
  /** The tab said goodbye: it was closed or left on purpose. */
  left(): void
  /** The connection ended; without a goodbye the tab may only be asleep. */
  disconnected(): void
}

/** Decides when the program has no user left, from the tabs connected to it. */
export class TabPresence {
  private readonly open = new Set<symbol>()
  private readonly lost = new Set<symbol>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private finished = false

  constructor(
    private readonly options: {
      closedDelayMs: number
      lostDelayMs: number
      isBusy: () => boolean
      /** Called at most once. */
      onAbandoned: (reason: string) => void
    },
  ) {
    this.waitForLost()
  }

  connected(): TabConnection {
    const tab = Symbol()
    clearTimeout(this.timer)
    this.lost.clear()
    this.open.add(tab)
    return {
      left: () => {
        const wasOpen = this.open.delete(tab)
        const wasLost = this.lost.delete(tab)
        if (wasOpen || wasLost) this.schedule()
      },
      disconnected: () => {
        if (!this.open.delete(tab)) return
        this.lost.add(tab)
        this.schedule()
      },
    }
  }

  /** Gives a page that is being opened the long delay to connect. */
  extend(): void {
    if (this.open.size === 0) this.waitForLost()
  }

  stop(): void {
    this.finished = true
    clearTimeout(this.timer)
  }

  private schedule(): void {
    if (this.open.size > 0) return
    if (this.lost.size > 0) this.waitForLost()
    else this.wait(this.options.closedDelayMs, () => this.abandon('posledný tab sa zatvoril'))
  }

  // A lost tab may only be asleep while its run goes on, so this delay never cuts a run.
  private waitForLost(): void {
    this.wait(this.options.lostDelayMs, () => {
      if (this.options.isBusy()) this.waitForLost()
      else this.abandon('dlho sa nepripojil žiadny tab')
    })
  }

  private wait(delayMs: number, then: () => void): void {
    clearTimeout(this.timer)
    if (!this.finished) this.timer = setTimeout(then, delayMs)
  }

  private abandon(reason: string): void {
    this.finished = true
    this.options.onAbandoned(reason)
  }
}
