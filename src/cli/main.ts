import { Command } from 'commander'
import { render } from 'ink'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import React from 'react'
import { removeEmptyFolders } from '../core/applyPlan.ts'
import { loadConfig, type ResolvedConfig } from '../core/config.ts'
import { saveRunLog } from '../core/csvLog.ts'
import { createMetadataWriter } from '../core/metadata/metadataWriter.ts'
import { buildPlan } from '../core/planBuilder.ts'
import type { PlanRow, RunMode } from '../core/types.ts'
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

async function runApply(config: ResolvedConfig, rowsToApply: PlanRow[], runId: string, timestamp: string): Promise<void> {
  const writer = createMetadataWriter(config)
  const { waitUntilExit, unmount } = render(
    React.createElement(ApplyProgress, {
      rows: rowsToApply,
      writer,
      onFinished: (finishedRows: PlanRow[]) => {
        void (async () => {
          try {
            let allRows = finishedRows
            if (config.removeEmptyFolders) {
              const removedRows = await removeEmptyFolders(config.sourcePath, { runId, timestamp, mode: 'Apply' })
              allRows = [...finishedRows, ...removedRows]
            }
            await saveRunLog(config.logsPath, `plex-organizer-${runId}-apply.csv`, allRows)
          } catch (error) {
            console.error(error instanceof Error ? error.message : String(error))
            process.exitCode = 1
          } finally {
            await writer.dispose()
            unmount()
          }
        })()
      },
    }),
  )
  await waitUntilExit()
}

async function runTmdbLookup(config: ResolvedConfig, runId: string, timestamp: string, mode: RunMode): Promise<PlanRow[]> {
  return new Promise((resolve) => {
    const { unmount } = render(
      React.createElement(TmdbLookupProgress, {
        config,
        runId,
        timestamp,
        mode,
        onDone: (plan: PlanRow[]) => {
          unmount()
          resolve(plan)
        },
      }),
    )
  })
}

async function runPreviewOrApply(configPath: string, mode: RunMode): Promise<void> {
  if (!existsSync(configPath)) {
    await runConfigWizard(configPath)
  }
  const config = await loadConfig(configPath)
  const runId = makeRunId()
  const timestamp = new Date().toISOString()
  const plan =
    config.enableOnlineLookup && config.tmdbApiKey !== ''
      ? await runTmdbLookup(config, runId, timestamp, mode)
      : await buildPlan(config, runId, timestamp, mode)
  let alreadyLogged = false

  const { waitUntilExit, unmount } = render(
    React.createElement(PlanReview, {
      rows: plan,
      mode,
      onApply:
        mode === 'Apply'
          ? (rowsToApply: PlanRow[]) => {
              alreadyLogged = true
              unmount()
              void runApply(config, rowsToApply, runId, timestamp)
            }
          : undefined,
      onExit: () => unmount(),
    }),
  )
  await waitUntilExit()

  if (!alreadyLogged) {
    await saveRunLog(config.logsPath, `plex-organizer-${runId}-${mode.toLowerCase()}.csv`, plan)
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
    await runPreviewOrApply(resolve(options.config), 'Preview')
  })

program
  .command('apply')
  .description('Zobrazí plán a po potvrdení reálne presunie súbory')
  .option('--config <path>', 'cesta ku konfiguračnému súboru', defaultConfigPath())
  .action(async (options: { config: string }) => {
    await runPreviewOrApply(resolve(options.config), 'Apply')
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
  .description('Vráti presuny z vybraného CSV logu')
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
