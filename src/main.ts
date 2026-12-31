import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { format } from 'node:util'
import { loadConfig } from './core/config.ts'
import { createCrashLog, mirrorConsole, type CrashLog } from './core/crashLog.ts'
import { errorMessage } from './core/errors.ts'
import { showErrorDialog } from './gui/adapters/errorDialog.ts'
import { openBrowser } from './gui/adapters/openBrowser.ts'
import { claimInstance, extendPresence, instanceFilePath, type InstanceClaim } from './gui/runningInstance.ts'
import { startGuiServer } from './gui/server.ts'

function defaultConfigPath(): string {
  return resolve(process.cwd(), 'organizer.config.json')
}

// How long the server waits for a tab after the last one was closed, or was lost without a goodbye.
const PRESENCE_DELAYS = { closedDelayMs: 5_000, lostDelayMs: 30 * 60_000 }

function openPage(url: string): void {
  const opened = openBrowser(url, process.platform, (argv) => {
    // Windows kills an attached child together with this process, and a second start exits right after this.
    Bun.spawn(argv, { stdio: ['ignore', 'ignore', 'ignore'], detached: true })
  })
  if (!opened) {
    // The box blocks the server too, so the page loads only after OK.
    showErrorDialog(
      `Prehliadač sa nepodarilo otvoriť. Skopíruj toto okno cez Ctrl+C, stlač OK a otvor adresu:\n${url}\n\n` +
        `Adresa je zapísaná aj v súbore ${crashLog.path()}`,
    )
  }
}

// Without a claim the program may run twice, which is better than not starting at all.
async function claimOrGoOn(configPath: string): Promise<InstanceClaim | null> {
  try {
    return await claimInstance(instanceFilePath(configPath))
  } catch (error) {
    console.warn('Nedá sa overiť, či program už beží. Spúšťam ho aj tak.', error)
    return null
  }
}

async function openRunning(url: string): Promise<void> {
  try {
    await extendPresence(url)
  } catch (error) {
    console.warn('Bežiacemu programu sa nepodarilo predĺžiť čakanie na stránku.', error)
  }
  openPage(url)
}

async function runGui(configPath: string): Promise<void> {
  const claim = await claimOrGoOn(configPath)
  if (claim?.kind === 'running') {
    await openRunning(claim.url)
    process.exit(0)
  }
  if (claim !== null) releaseClaim = claim.release
  const gui = await startGuiServer({ configPath, crashLog, presenceDelays: PRESENCE_DELAYS })
  try {
    await claim?.publish(gui.url)
  } catch (error) {
    console.warn('Adresu programu sa nepodarilo zapísať, druhé spustenie ju nenájde.', error)
  }
  console.log(`Plex Media Organizer beží na ${gui.url}`)
  console.log('Ukonči ho tlačidlom Ukončiť v prehliadači alebo cez Ctrl+C v termináli.')
  openPage(gui.url)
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
let releaseClaim = (): void => {}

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
    releaseClaim()
    if (!failed) crashLog.runInterrupted(`${exitReason}, kód ${code}`)
  })
}

// The box blocks, so everything that must happen comes first: the user may kill the process instead of
// clicking OK, and a second start must not open the page of a program that no longer answers.
function failAndExit(reason: string, message: string): void {
  if (failed) return
  failed = true
  crashLog.runInterrupted(`${reason}, kód 1`)
  releaseClaim()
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
