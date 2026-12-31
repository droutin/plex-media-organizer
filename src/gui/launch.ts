import { claimInstance, extendPresence, type InstanceClaim } from './runningInstance.ts'

type Ui = {
  openPage: (url: string) => void
  showError: (message: string) => void
}

export type Launch =
  | { kind: 'start'; claim: Extract<InstanceClaim, { kind: 'claimed' }> | null }
  | { kind: 'exit'; code: 0 | 1 }

/** Decides whether this program starts its server, and serves the user itself when another program has the config. */
export async function prepareLaunch(file: string, ui: Ui, limits?: Parameters<typeof claimInstance>[1]): Promise<Launch> {
  const claim = await claimOrGoOn(file, limits)
  switch (claim?.kind) {
    case undefined:
      return { kind: 'start', claim: null }
    case 'claimed':
      return { kind: 'start', claim }
    case 'running':
      await openRunning(claim.url, ui.openPage)
      return { kind: 'exit', code: 0 }
    case 'starting':
      console.warn('Iný program s tým istým configom sa spúšťa, ale neodpovedá. Tento končí.')
      ui.showError('Plex Media Organizer sa už spúšťa, ale zatiaľ neodpovedá. Skús to znova o chvíľu.')
      return { kind: 'exit', code: 1 }
  }
}

// Without a claim the program may run twice, which is better than not starting at all.
async function claimOrGoOn(file: string, limits: Parameters<typeof claimInstance>[1]): Promise<InstanceClaim | null> {
  try {
    return await claimInstance(file, limits)
  } catch (error) {
    console.warn('Nedá sa overiť, či program už beží. Spúšťam ho aj tak.', error)
    return null
  }
}

async function openRunning(url: string, openPage: Ui['openPage']): Promise<void> {
  try {
    await extendPresence(url)
  } catch (error) {
    console.warn('Bežiacemu programu sa nepodarilo predĺžiť čakanie na stránku.', error)
  }
  openPage(url)
}
