import type { AudioEdit, AudioTrack } from '../audioTracks.ts'

export function fakeAudioTrack(id: number, overrides: Partial<AudioTrack> = {}): AudioTrack {
  return {
    id, number: id + 1, language: 'cze', codec: 'DTS', channels: 6, name: '', isDefault: id === 1, isEnabled: true, isCommentary: false, isDescribed: false,
    ...overrides,
  }
}

/** An edit of a video with a Czech main track and a German one; unless told otherwise the German one becomes the main one. */
export function fakeAudioEdit(video: string, change: Pick<AudioEdit, 'mainId' | 'removedIds'> = { mainId: 2, removedIds: [] }): AudioEdit {
  return { video, tracks: [fakeAudioTrack(1), fakeAudioTrack(2, { language: 'ger' })], ...change }
}
