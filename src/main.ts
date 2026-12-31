import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { format } from 'node:util'
import { loadConfig } from './core/config.ts'
import { createCrashLog, mirrorConsole, type CrashLog } from './core/crashLog.ts'
import { errorMessage } from './core/errors.ts'
import { showErrorDialog } from './gui/adapters/errorDialog.ts'
import { openBrowser } from './gui/adapters/openBrowser.ts'
import { startGuiServer } from './gui/server.ts'

function defaultConfigPath(): string {
  return resolve(process.cwd(), 'organizer.config.json')
}

async function runGui(configPath: string): Promise<void> {
  const gui = await startGuiServer({ configPath, crashLog })
  console.log(`Plex Media Organizer beží na ${gui.url}`)
  console.log('Ukonči ho tlačidlom Ukončiť v prehliadači alebo cez Ctrl+C v termináli.')
  const opened = openBrowser(gui.url, process.platform, (argv) => {
    Bun.spawn(argv, { stdio: ['ignore', 'ignore', 'ignore'] })
  })
  if (!opened) {
    // The box blocks the server too, so the page loads only after OK.
    showErrorDialog(
      `Prehliadač sa nepodarilo otvoriť. Skopíruj toto okno cez Ctrl+C, stlač OK a otvor adresu:\n${gui.url}\n\n` +
        `Adresa je zapísaná aj v súbore ${crashLog.path()}`,
    )
  }
  // First Ctrl+C stops an apply after the current video or an undo after the current row and saves the log; a second one exits at once.
  let interrupted = false
  process.on('SIGINT', () => {
    if (interrupted) {
      exitReason = 'druhé Ctrl+C'
      process.exit(130)
    }
    interrupted = true
    console.log('Ukončujem po dokončení rozpracovanej operácie... (Ctrl+C znova = okamžite)')
    void gui.requestQuit()
  })
  await gui.quitRequested
  await gui.stop()
}

// Errors land next to the config until a config names the logs folder (followCrashLogTo).
// A failed log write goes straight to stderr: console.error is mirrored into the same log.
const crashLog: CrashLog = createCrashLog(dirname(defaultConfigPath()), () => new Date(), (error) => {
  process.stderr.write(`Zápis do logu chýb zlyhal: ${format(error)}
`)
})
let exitReason = 'program skončil'
let failed = false

function installCrashHooks(): void {
  mirrorConsole(crashLog, console)
  const crash = (kind: string) => (error: unknown) => {
    // console.error is mirrored, so this also writes the crash log.
    console.error(`${kind}:`, error)
    failAndExit(kind, `${kind}: ${errorMessage(error)}`)
  }
  process.on('uncaughtException', crash('Neočakávaná chyba'))
  process.on('unhandledRejection', crash('Nezachytená chyba'))
  process.on('exit', (code) => {
    if (!failed) crashLog.runInterrupted(`${exitReason}, kód ${code}`)
  })
}

// The box blocks and the user may kill the process instead of clicking OK, so the logs are written first.
function failAndExit(reason: string, message: string): void {
  if (failed) return
  failed = true
  crashLog.runInterrupted(`${reason}, kód 1`)
  showErrorDialog(`${message}\n\nPodrobnosti sú v súbore ${crashLog.path()}`)
  process.exit(1)
}

async function followCrashLogTo(configPath: string): Promise<void> {
  if (!existsSync(configPath)) return
  try {
    crashLog.setDir((await loadConfig(configPath)).logsPath)
  } catch (error) {
    console.warn(`Config sa nenačítal; chyby idú do ${crashLog.path()}.`, error)
  }
}

async function main(): Promise<void> {
  installCrashHooks()
  try {
    await followCrashLogTo(defaultConfigPath())
    await runGui(defaultConfigPath())
  } catch (error) {
    console.error(errorMessage(error))
    failAndExit('zlyhanie štartu', errorMessage(error))
  }
}

void main()
