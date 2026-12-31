/** Starts a detached process from an argv list; throws when the executable cannot be started. */
export type SpawnCommand = (argv: string[]) => void

/**
 * Opens the URL in the default browser. A failure warns and returns false instead of throwing, because the
 * server keeps serving the URL.
 */
export function openBrowser(url: string, platform: NodeJS.Platform, spawn: SpawnCommand): boolean {
  try {
    spawn(browserCommand(url, platform))
    return true
  } catch (error) {
    console.warn(`Prehliadač sa nepodarilo otvoriť, otvor adresu ručne: ${url}`, error)
    return false
  }
}

function browserCommand(url: string, platform: NodeJS.Platform): string[] {
  // rundll32 hands the URL to the default protocol handler without cmd.exe parsing `&`, `^` or quotes.
  if (platform === 'win32') return ['rundll32', 'url.dll,FileProtocolHandler', url]
  if (platform === 'darwin') return ['open', url]
  return ['xdg-open', url]
}
