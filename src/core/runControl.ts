/** What the user asked of a run; `cancelling` lasts until the run reaches a place where it may stop. */
export type ControlState = 'running' | 'paused' | 'cancelling'

/** Asked before each step of a run; resolves when the run may go on or must stop. */
export type Checkpoint = (next: { startsVideo: boolean }) => Promise<'continue' | 'stop'>

/** Pause, resume and cancel of one plan in preparation, apply or undo run. */
export class RunControl {
  private current: ControlState = 'running'
  private released = Promise.withResolvers<void>()

  get isPaused(): boolean {
    return this.current === 'paused'
  }

  /** False when the run is already being cancelled. */
  pause(): boolean {
    if (this.current === 'cancelling') return false
    if (this.current === 'running') this.released = Promise.withResolvers<void>()
    this.current = 'paused'
    return true
  }

  /** False when the run is already being cancelled. */
  resume(): boolean {
    if (this.current === 'cancelling') return false
    this.current = 'running'
    this.released.resolve()
    return true
  }

  cancel(): void {
    this.current = 'cancelling'
    this.released.resolve()
  }

  /** A pause holds any step; a cancel lets the video in progress finish. */
  readonly checkpoint: Checkpoint = async ({ startsVideo }) => {
    while (this.current === 'paused') await this.released.promise
    return this.current === 'cancelling' && startsVideo ? 'stop' : 'continue'
  }
}
