import { Command } from 'commander'
import { render } from 'ink'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import React from 'react'
import { removeEmptyFolders } from '../core/applyPlan.ts'
import { loadConfig, metadataOutputsEnabled, type ResolvedConfig } from '../core/config.ts'
import { saveRunLog } from '../core/csvLog.ts'
import { createMetadataWriter } from '../core/metadata/metadataWriter.ts'
import { buildPlan, buildTagPlan } from '../core/planBuilder.ts'
import type { EnrichmentProgress, PlanRow, RunMode } from '../core/types.ts'
import { ApplyProgress } from '../tui/screens/ApplyProgress.tsx'
import { ConfigWizard } from '../tui/screens/ConfigWizard.tsx'
import { PlanReview } from '../tui/screens/PlanReview.tsx'
import { TmdbLookupProgress } from '../tui/screens/TmdbLookupProgress.tsx'
import { UndoPicker } from '../tui/screens/UndoPicker.tsx'

function defaultConfigPath(): string {
  return resolve(process.cwd(), 'organizer.config.json')
}

function makeRunId(): string {
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

async function runConfigWizard(configPath: string): Promise<void> {
  const { waitUntilExit, unmount } = render(
    React.createElement(ConfigWizard, { configPath, onDone: () => unmount() }),
  )
  await waitUntilExit()
}

async function runApply(
  config: ResolvedConfig,
  rowsToApply: PlanRow[],
  runId: string,
  timestamp: string,
  mode: RunMode,
): Promise<void> {
  const writer = createMetadataWriter(config)
  const { waitUntilExit, unmount } = render(
    React.createElement(ApplyProgress, {
      rows: rowsToApply,
      writer,
      onFinished: (finishedRows: PlanRow[]) => {
        void (async () => {
          try {
            let allRows = finishedRows
            if (mode === 'Apply' && config.removeEmptyFolders) {
              const removedRows = await removeEmptyFolders(config.sourcePath, { runId, timestamp, mode })
              allRows = [...finishedRows, ...removedRows]
            }
            await saveRunLog(config.logsPath, runLogName(runId, mode), allRows)
          } catch (error) {
            console.error(error instanceof Error ? error.message : String(error))
            process.exitCode = 1
          } finally {
            try {
              await writer.dispose()
            } catch (error) {
              console.error(`Upratanie dočasných súborov zlyhalo: ${error instanceof Error ? error.message : String(error)}`)
            }
            unmount()
          }
        })()
      },
    }),
  )
  await waitUntilExit()
}

function runLogName(runId: string, mode: RunMode): string {
  return `plex-organizer-${runId}-${mode.toLowerCase()}.csv`
}

type PlanLoader = (onProgress?: (progress: EnrichmentProgress) => void) => Promise<PlanRow[]>

async function runTmdbLookup(loadPlan: PlanLoader): Promise<PlanRow[]> {
  return new Promise((resolve) => {
    const { unmount } = render(
      React.createElement(TmdbLookupProgress, {
        loadPlan,
        onDone: (plan: PlanRow[]) => {
          unmount()
          resolve(plan)
        },
      }),
    )
  })
}

async function runPlanFlow(configPath: string, mode: RunMode): Promise<void> {
  if (!existsSync(configPath)) {
    await runConfigWizard(configPath)
  }
  const config = await loadConfig(configPath)
  if (mode === 'Tag' && !metadataOutputsEnabled(config)) {
    throw new Error(
      'plexorg tag potrebuje enableOnlineLookup, tmdbApiKey a aspoň jedno z writeFileTags/writeNfo/downloadArtwork (plexorg config).',
    )
  }
  const runId = makeRunId()
  const timestamp = new Date().toISOString()
  const loadPlan: PlanLoader = (onProgress) =>
    mode === 'Tag'
      ? buildTagPlan(config, runId, timestamp, { onProgress })
      : buildPlan(config, runId, timestamp, mode, { onProgress })
  const plan = config.enableOnlineLookup && config.tmdbApiKey !== '' ? await runTmdbLookup(loadPlan) : await loadPlan()
  const applyRun = { started: false, done: Promise.resolve() }

  const { waitUntilExit, unmount } = render(
    React.createElement(PlanReview, {
      rows: plan,
      mode,
      onApply:
        mode === 'Preview'
          ? undefined
          : (rowsToApply: PlanRow[]) => {
              applyRun.started = true
              unmount()
              applyRun.done = runApply(config, rowsToApply, runId, timestamp, mode)
            },
      onExit: () => unmount(),
    }),
  )
  await waitUntilExit()
  await applyRun.done

  if (!applyRun.started) {
    await saveRunLog(config.logsPath, runLogName(runId, mode), plan)
  }
}

async function runDebugPlan(configPath: string): Promise<void> {
  const config = await loadConfig(configPath)
  const runId = makeRunId()
  const timestamp = new Date().toISOString()
  const plan = await buildPlan(config, runId, timestamp, 'Preview')

  for (const row of plan) {
    console.log(`[${row.status}] ${row.mediaType} ${row.source} -> ${row.destination} (${row.confidence}) ${row.reason}`)
  }

  const fileName = `plex-organizer-${runId}-debug.csv`
  const savedPath = await saveRunLog(config.logsPath, fileName, plan)
  console.log(`\nSpolu: ${plan.length} riadkov. CSV: ${savedPath}`)
}

async function runUndo(configPath: string): Promise<void> {
  const config = await loadConfig(configPath)
  const { waitUntilExit, unmount } = render(
    React.createElement(UndoPicker, { logsPath: config.logsPath, onExit: () => unmount() }),
  )
  await waitUntilExit()
}

const program = new Command()
program.name('plexorg').description('Organizér médií pre Plex')

program
  .command('preview')
  .description('Vytvorí náhľad usporiadania bez presunu súborov')
  .option('--config <path>', 'cesta ku konfiguračnému súboru', defaultConfigPath())
  .action(async (options: { config: string }) => {
    await runPlanFlow(resolve(options.config), 'Preview')
  })

program
  .command('apply')
  .description('Zobrazí plán a po potvrdení reálne presunie súbory')
  .option('--config <path>', 'cesta ku konfiguračnému súboru', defaultConfigPath())
  .action(async (options: { config: string }) => {
    await runPlanFlow(resolve(options.config), 'Apply')
  })

program
  .command('tag')
  .description('Zapíše metadáta z TMDb (tagy, .nfo, obrázky) k už usporiadanej knižnici, nič nepresúva')
  .option('--config <path>', 'cesta ku konfiguračnému súboru', defaultConfigPath())
  .action(async (options: { config: string }) => {
    await runPlanFlow(resolve(options.config), 'Tag')
  })

program
  .command('debug')
  .description('Vytvorí plán bez TUI a vypíše ho do konzoly aj CSV (na ladenie)')
  .option('--config <path>', 'cesta ku konfiguračnému súboru', defaultConfigPath())
  .action(async (options: { config: string }) => {
    await runDebugPlan(resolve(options.config))
  })

program
  .command('undo')
  .description('Vráti presuny a zmaže vytvorené .nfo a obrázky z vybraného CSV logu')
  .option('--config <path>', 'cesta ku konfiguračnému súboru', defaultConfigPath())
  .action(async (options: { config: string }) => {
    await runUndo(resolve(options.config))
  })

program
  .command('config')
  .description('Interaktívne vytvorí alebo prepíše organizer.config.json')
  .option('--config <path>', 'cesta ku konfiguračnému súboru', defaultConfigPath())
  .action(async (options: { config: string }) => {
    await runConfigWizard(resolve(options.config))
  })

async function main(): Promise<void> {
  try {
    await program.parseAsync(process.argv)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}

void main()
