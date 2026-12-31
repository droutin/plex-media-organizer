import { mainTrackAfter, trackLabel, type AudioEdit } from './audioTracks.ts'
import type { EpisodeRef, PlanRow } from './types.ts'

/** An edit of one library video; `episode` is null for a movie. */
export interface AudioPlanVideo {
  edit: AudioEdit
  episode: EpisodeRef | null
}

/** Two rows per video: the video that stays in place and the change of its audio tracks. */
export function buildAudioPlan(videos: readonly AudioPlanVideo[], run: Pick<PlanRow, 'runId' | 'timestamp'>): PlanRow[] {
  return videos.flatMap(({ edit, episode }): PlanRow[] => {
    const base = {
      ...run,
      mode: 'Audio',
      mediaType: episode === null ? 'Movie' : 'TV',
      source: edit.video,
      destination: edit.video,
      confidence: 'High',
    } as const
    return [
      { ...base, action: 'None', status: 'AlreadyCorrect', reason: '', ...(episode === null ? {} : { episode }) },
      {
        ...base,
        action: 'EditAudio',
        status: 'Planned',
        reason: describeAudioEdit(edit),
        videoSources: [edit.video],
        payload: { kind: 'audio', edit },
      },
    ]
  })
}

// the only record of a removed track, so it names every one of them
function describeAudioEdit(edit: AudioEdit): string {
  const removed = edit.tracks.filter((track) => edit.removedIds.includes(track.id)).map(trackLabel)
  const main = edit.mainId === null ? null : mainTrackAfter(edit)
  return [
    ...(removed.length === 0 ? [] : [`Zmazať: ${removed.join('; ')}.`]),
    ...(main === null ? [] : [`Hlavná: ${trackLabel(main)}.`]),
  ].join(' ')
}
