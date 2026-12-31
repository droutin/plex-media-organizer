import type { PlanItem } from '../planItems.ts'

/** A video that only moves. */
export function planItem(overrides: Partial<PlanItem>): PlanItem {
  return {
    key: 'C:\\Inbox\\a.mkv',
    kind: 'video',
    name: 'A (2020).mkv',
    from: 'a.mkv',
    folder: 'A (2020)',
    status: 'Planned',
    reason: '',
    notes: [],
    steps: [{ action: 'Move', count: 1 }],
    episode: null,
    title: 'a',
    posterUrl: null,
    ...overrides,
  }
}
