import { useEffect, useState } from 'react'
import type { ConfigDraft } from '../../../core/configFields.ts'
import type { PlanOutputs } from '../../protocol.ts'
import { getConfig } from '../api.ts'
import { BusyBar } from '../components/BusyBar.tsx'
import { initialOutputs } from '../outputChoice.ts'
import { ConfirmModal } from './ConfirmModal.tsx'

type Settings = Pick<ConfigDraft, 'writeNfo' | 'downloadArtwork' | 'writeFileTags'>

const OUTPUTS: ReadonlyArray<{ key: keyof PlanOutputs; setting: keyof Settings; label: string; hint?: string }> = [
  { key: 'nfo', setting: 'writeNfo', label: 'NFO' },
  { key: 'artwork', setting: 'downloadArtwork', label: 'Obrázky' },
  { key: 'tags', setting: 'writeFileTags', label: 'Tagy (MKV a MP4)', hint: 'Zápis tagov trvá dlhšie.' },
]

export interface OutputsModalProps {
  /** Label of the button that opened the dialog. */
  action: string
  /** The choice of the previous plan in this session, or null before the first one. */
  last: PlanOutputs | null
  onConfirm: (outputs: PlanOutputs) => void
  onCancel: () => void
  onError: (error: unknown) => void
}

/** Asks which outputs a library plan writes; an output the settings turn off is shown unchecked and disabled. */
export function OutputsModal({ action, last, onConfirm, onCancel, onError }: OutputsModalProps) {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [outputs, setOutputs] = useState<PlanOutputs | null>(null)

  useEffect(() => {
    let cancelled = false
    getConfig().then(
      ({ draft }) => {
        if (cancelled) return
        setSettings(draft)
        setOutputs(initialOutputs(draft, last))
      },
      (error: unknown) => {
        if (cancelled) return
        onError(error)
        onCancel()
      },
    )
    return () => {
      cancelled = true
    }
  }, [])

  if (settings === null || outputs === null) {
    return (
      <ConfirmModal title="Čo zapísať?" confirmLabel="Pripraviť plán" confirmDisabled onConfirm={() => {}} onCancel={onCancel}>
        <BusyBar label="Načítavam nastavenia…" />
      </ConfirmModal>
    )
  }
  const chosen = outputs
  return (
    <ConfirmModal
      title="Čo zapísať?"
      confirmLabel="Pripraviť plán"
      confirmDisabled={!chosen.nfo && !chosen.artwork && !chosen.tags}
      onConfirm={() => onConfirm(chosen)}
      onCancel={onCancel}
    >
      <p>{action}</p>
      {OUTPUTS.map(({ key, setting, label, hint }) => {
        const enabled = settings[setting]
        const hintId = `output-hint-${key}`
        return (
          <div key={key} className="field checkbox">
            <label>
              <input
                type="checkbox"
                aria-describedby={hintId}
                checked={chosen[key]}
                disabled={!enabled}
                onChange={(event) => setOutputs({ ...chosen, [key]: event.target.checked })}
              />
              <span>{label}</span>
            </label>
            <div id={hintId} className="field-hint">
              {enabled ? hint : 'Vypnuté v nastaveniach.'}
            </div>
          </div>
        )
      })}
    </ConfirmModal>
  )
}
