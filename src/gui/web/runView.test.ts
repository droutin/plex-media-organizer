import { describe, expect, test } from 'bun:test'
import { end, endStep, finish, pictureRun, RUN_ORDER, runningRun } from './planFixtures.ts'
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
    expect(view.written).toEqual({ move: 12, sidecar: 10, tags: 12, nfo: 12, artwork: 12 })
    expect(view.current).toBeNull()
  })

  test('names a failed video, its step and the reason of the server', () => {
    const name = 'The Mentalist (2008) E09'
    const run = endStep(pictureRun(), name, 'WriteTags', 'Failed', 'Súbor používa iný program.')
    expect(runView(end(run)).failed).toMatchObject([{ label: 'The Mentalist E09', step: 'Tagy', reason: 'Súbor používa iný program.' }])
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
