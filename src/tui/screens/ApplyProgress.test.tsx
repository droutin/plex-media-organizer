import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { render } from 'ink'
import { fakeMetadataWriter, matrixFields } from '../../core/testing/metadataFakes.ts'
import type { PlanRow, StepActivity } from '../../core/types.ts'
import { ApplyProgress } from './ApplyProgress.tsx'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plexorg-tui-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

test('shows the current file with what is happening to it', async () => {
  const video = join(dir, 'Heat (1995).mkv')
  await writeFile(video, 'x')
  const row: PlanRow = {
    runId: 'r1', timestamp: 't1', mode: 'Apply', action: 'WriteTags', mediaType: 'Movie',
    source: video, destination: video, status: 'Planned', confidence: 'High', reason: '',
    payload: { kind: 'matroskaTags', segmentTitle: 'Heat', tagsXml: '', coverUrl: null, fields: matrixFields() },
  }
  let lastFrame = ''
  // debug mode writes every frame whole and at once
  const stdout = Object.assign(new PassThrough(), { columns: 200, rows: 50 })
  stdout.on('data', (frame: Buffer) => {
    lastFrame = frame.toString()
  })
  const seen: string[] = []
  const lookAtScreen = async () => {
    await Bun.sleep(20)
    seen.push(lastFrame.split('\n').find((line) => line.startsWith('Heat (1995).mkv')) ?? lastFrame)
  }
  const writer = fakeMetadataWriter({
    writeMatroskaTags: async (_path, _payload, onActivity) => {
      await lookAtScreen()
      const activities: StepActivity[] = [{ kind: 'rewriting', percent: 43 }, { kind: 'waitingForFile' }]
      for (const activity of activities) {
        onActivity(activity)
        await lookAtScreen()
      }
      return { status: 'Written', reason: '', backupPath: null }
    },
  })

  await new Promise<void>((resolve) => {
    const { unmount } = render(
      <ApplyProgress
        rows={[row]}
        writer={writer}
        journal={{ path: join(dir, 'run.csv'), record: () => undefined }}
        onStep={() => undefined}
        onFinished={() => {
          unmount()
          resolve()
        }}
      />,
      { stdout: stdout as unknown as NodeJS.WriteStream, debug: true, patchConsole: false },
    )
  })

  expect(seen).toEqual([
    'Heat (1995).mkv: Pracujem…',
    'Heat (1995).mkv: Prepisujem súbor: 43 %',
    'Heat (1995).mkv: Čakám, kým iný program uvoľní súbor…',
  ])
})
