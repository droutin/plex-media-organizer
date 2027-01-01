import { describe, expect, test } from 'bun:test'
import type { StepActivity } from '../../core/types.ts'
import { audioEdit, audioRun, end, endAudioStep, endStep, finish, pictureRun, RUN_ORDER, runningRun, send, startAudioStep } from './planFixtures.ts'
import { runView, visibleColumns } from './runView.ts'

describe('runView', () => {
  test('tells the progress, the video in work and the videos done last', () => {
    const view = runView(runningRun())
    expect([view.videosDone, view.videosTotal]).toEqual([6, 12])
    expect(view.current?.label).toBe('The Mentalist E11')
    expect(view.current?.steps.map((step) => `${step.label}: ${step.text}`)).toEqual([
      'Presun: Hotové',
      'Titulky: Hotové',
      'Tagy: Prepisujem súbor, 40 %',
      'NFO: Čaká',
      'Obrázky: Čaká',
    ])
    expect(view.recent.map((video) => video.label)).toEqual(['The Mentalist E10', 'The Mentalist E09', 'The Mentalist E08', 'The Mentalist E07'])
  })

  test('counts what a finished run wrote', () => {
    const view = runView(end(finish(pictureRun(), ...RUN_ORDER)))
    expect(view.written).toEqual({ move: 12, sidecar: 10, tags: 12, nfo: 12, artwork: 12, audio: 0 })
    expect(view.current).toBeNull()
  })

  test('names a failed video, its step and the reason of the server', () => {
    const name = 'The Mentalist (2008) E09'
    const run = endStep(pictureRun(), name, 'WriteTags', 'Failed', 'Súbor používa iný program.')
    expect(runView(end(run)).failed).toMatchObject([{ label: 'The Mentalist E09', step: 'Tagy', reason: 'Súbor používa iný program.' }])
  })
})

describe('a change of audio tracks', () => {
  const removal = audioEdit(1, { mainId: null, removedIds: [3] })
  const mainOnly = audioEdit(2, { mainId: 2, removedIds: [] })

  test.each<[StepActivity | null, string[]]>([
    [null, ['running: Prebieha', 'planned: Čaká', 'planned: Čaká']],
    [{ kind: 'rewriting', percent: 40 }, ['running: 40 %', 'planned: Čaká', 'planned: Čaká']],
    [{ kind: 'checking' }, ['done: Hotové', 'running: Prebieha', 'planned: Čaká']],
    [{ kind: 'replacing' }, ['done: Hotové', 'done: Hotové', 'running: Prebieha']],
    [{ kind: 'waitingForFile' }, ['done: Hotové', 'done: Hotové', 'running: Čakám, kým iný program uvoľní súbor']],
  ])('goes through the steps of a removal: %o', (activity, states) => {
    const started = startAudioStep(audioRun([removal]), removal)
    const steps = runView(activity === null ? started : send(started, { type: 'activity', activity })).current?.steps
    expect(steps?.map((step) => step.label)).toEqual(['Prepísať video bez stopy', 'Skontrolovať nové video', 'Vymeniť súbor'])
    expect(steps?.map((step) => `${step.state}: ${step.text}`)).toEqual(states)
  })

  test('has one step when only the main track changes, and counts the videos done', () => {
    const view = runView(startAudioStep(endAudioStep(startAudioStep(audioRun([removal, mainOnly]), removal), removal, 'Written'), mainOnly))
    expect(view).toMatchObject({ videosDone: 1, videosTotal: 2, current: { label: 'The Bear E02', steps: [{ label: 'Zmeniť hlavnú stopu', state: 'running' }] } })
  })
})

describe('visibleColumns', () => {
  const items = pictureRun().items.map((item) => ({ ...item, steps: item.steps.filter((step) => step.action === 'WriteNfo') }))

  test('hides the columns no library item uses', () => {
    expect(visibleColumns('library', items)).toEqual(['nfo'])
  })

  test('keeps every column for new videos', () => {
    expect(visibleColumns('inbox', items)).toEqual(['move', 'sidecar', 'tags', 'nfo', 'artwork'])
  })
})
