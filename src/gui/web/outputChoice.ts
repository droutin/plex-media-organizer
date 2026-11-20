import type { ConfigDraft } from '../../core/configFields.ts'
import type { PlanOutputs } from '../protocol.ts'

/** The outputs the dialog opens with: the last choice, or every output when none was made, limited to what the settings enable. */
export function initialOutputs(
  settings: Pick<ConfigDraft, 'writeNfo' | 'downloadArtwork' | 'writeFileTags'>,
  last: PlanOutputs | null,
): PlanOutputs {
  return {
    nfo: settings.writeNfo && (last?.nfo ?? true),
    artwork: settings.downloadArtwork && (last?.artwork ?? true),
    tags: settings.writeFileTags && (last?.tags ?? true),
  }
}
