import type { ResolvedConfig } from '../config.ts'
import { isPlexorgNfoFile } from './kodiNfo.ts'
import { isMkvToolNixAvailable, mkvToolNixPaths } from './mkvToolNix.ts'
import { readMp4AtomOrder } from './mp4Layout.ts'
import { runProcess } from './runProcess.ts'

export type MkvPropertyHandler = 'icaros' | 'other'

export interface MetadataEnvironment {
  mkvToolNixAvailable: boolean
  mkvPropertyHandler: MkvPropertyHandler
  isPlexorgNfo(path: string): boolean
  isMoovBeforeMdat(path: string): boolean
}

export const ICAROS_PROPERTY_HANDLER_CLSID = '{0C08E3BB-D10B-4CC9-B1B3-701F5BE9D6EC}'
const MKV_PROPERTY_HANDLER_KEY =
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\PropertySystem\\PropertyHandlers\\.mkv'

export function mkvPropertyHandlerFromRegQuery(output: string): MkvPropertyHandler {
  return output.toUpperCase().includes(ICAROS_PROPERTY_HANDLER_CLSID) ? 'icaros' : 'other'
}

async function detectMkvPropertyHandler(): Promise<MkvPropertyHandler> {
  try {
    const result = await runProcess('reg', ['query', MKV_PROPERTY_HANDLER_KEY, '/ve'])
    return result.exitCode === 0 ? mkvPropertyHandlerFromRegQuery(result.stdout) : 'other'
  } catch {
    // no reg.exe (non-Windows): the plan row then carries the "install Icaros" note
    return 'other'
  }
}

function isMoovBeforeMdat(path: string): boolean {
  try {
    return readMp4AtomOrder(path) === 'moovFirst'
  } catch {
    // unreadable here means the write itself fails at apply time with its own reason
    return false
  }
}

export async function detectMetadataEnvironment(config: ResolvedConfig): Promise<MetadataEnvironment> {
  return {
    mkvToolNixAvailable: isMkvToolNixAvailable(mkvToolNixPaths(config.mkvToolNixPath)),
    mkvPropertyHandler: await detectMkvPropertyHandler(),
    isPlexorgNfo: isPlexorgNfoFile,
    isMoovBeforeMdat,
  }
}
