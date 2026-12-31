import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { format } from 'node:util'
import { createInterface } from 'node:readline/promises'
import { loadConfig } from './core/config.ts'
import { createCrashLog, mirrorConsole, type CrashLog } from './core/crashLog.ts'
import { errorMessage } from './core/errors.ts'
import { openBrowser } from './gui/adapters/openBrowser.ts'
import { startGuiServer } from './gui/server.ts'

function defaultConfigPath(): string {
  return resolve(process.cwd(), 'organizer.config.json')
}

async function runGui(configPath: string): Promise<void> {
  const gui = await startGuiServer({ configPath, crashLog })
  console.log(`Plex Media Organizer beží na ${gui.url}`)
  console.log('Ukonči ho tlačidlom Ukončiť v prehliadači, Ctrl+C alebo zatvorením tohto okna.')
  openBrowser(gui.url, process.platform, (argv) => {
    Bun.spawn(argv, { stdio: ['ignore', 'ignore', 'ignore'] })
  })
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

async function waitForEnter(message: string): Promise<void> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout })
  await prompt.question(message)
  prompt.close()
}

// Errors land next to the config until a config names the logs folder (followCrashLogTo).
// A failed log write goes straight to stderr: console.error is mirrored into the same log.
const crashLog: CrashLog = createCrashLog(dirname(defaultConfigPath()), () => new Date(), (error) => {
  process.stderr.write(`Zápis do logu chýb zlyhal: ${format(error)}
`)
})
let exitReason = 'program skončil'

function installCrashHooks(): void {
  mirrorConsole(crashLog, console)
  const crash = (kind: string) => (error: unknown) => {
    exitReason = kind
    // console.error is mirrored, so this also writes the crash log.
    console.error(`${kind}:`, error)
    process.exit(1)
  }
  process.on('uncaughtException', crash('Neočakávaná chyba'))
  process.on('unhandledRejection', crash('Nezachytená chyba'))
  process.on('exit', (code) => crashLog.runInterrupted(`${exitReason}, kód ${code}`))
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
    process.exitCode = 1
    await waitForEnter('Stlač Enter pre zatvorenie okna.')
  }
}

void main()
