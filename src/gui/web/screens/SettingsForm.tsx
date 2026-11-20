import { Fragment, useEffect, useState, type FormEvent } from 'react'
import { CONFIG_FIELDS, CONFIG_SECTIONS, type ConfigDraft, type ConfigField } from '../../../core/configFields.ts'
import { clearTmdbCache, getConfig, saveConfig } from '../api.ts'
import { ConfirmModal } from './ConfirmModal.tsx'

export interface SettingsFormProps {
  firstRun: boolean
  onSaved: () => void
  onBack: () => void
  onError: (error: unknown) => void
}

export function SettingsForm({ firstRun, onSaved, onBack, onError }: SettingsFormProps) {
  const [draft, setDraft] = useState<ConfigDraft | null>(null)
  const [tmdbCacheFile, setTmdbCacheFile] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let cancelled = false
    getConfig().then(
      (state) => {
        if (cancelled) return
        setDraft(state.draft)
        setTmdbCacheFile(state.tmdbCacheFile)
      },
      (error: unknown) => {
        if (!cancelled) onError(error)
      },
    )
    return () => {
      cancelled = true
    }
  }, [])

  if (draft === null) return <p className="muted">Načítavam nastavenia…</p>

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (draft === null) return
    setSaving(true)
    try {
      await saveConfig(draft)
      onSaved()
    } catch (error) {
      onError(error)
      setSaving(false)
    }
  }

  return (
    <form className="card settings" onSubmit={(event) => void submit(event)}>
      <h2>Nastavenia</h2>
      {firstRun && <p className="notice">Pred prvým behom skontroluj priečinky a ulož nastavenia.</p>}
      {CONFIG_SECTIONS.map((section) => (
        <fieldset key={section}>
          <legend>{section}</legend>
          {CONFIG_FIELDS.filter((field) => field.section === section).map((field) => (
            <Fragment key={field.key}>
              <FieldInput field={field} draft={draft} onChange={setDraft} />
              {field.key === 'tmdbCachePath' && <TmdbCacheControls file={tmdbCacheFile} onError={onError} />}
            </Fragment>
          ))}
        </fieldset>
      ))}
      <div className="actions">
        <button type="button" onClick={onBack} disabled={saving}>
          Zrušiť
        </button>
        <button type="submit" className="primary" disabled={saving}>
          {firstRun ? 'Uložiť a pokračovať' : 'Uložiť'}
        </button>
      </div>
    </form>
  )
}

/** The cache file the saved settings use and the button that empties it. */
function TmdbCacheControls({ file, onError }: { file: string | null; onError: (error: unknown) => void }) {
  const [confirming, setConfirming] = useState(false)
  const [cleared, setCleared] = useState(false)

  async function clear() {
    setConfirming(false)
    try {
      await clearTmdbCache()
      setCleared(true)
    } catch (error) {
      setCleared(false)
      onError(error)
    }
  }

  return (
    <div className="field">
      <span className="field-hint">
        {file === null ? 'Súbor cache sa určí po uložení nastavení.' : <>Používaný súbor: <span className="path">{file}</span></>}
      </span>
      <div>
        <button type="button" disabled={file === null} onClick={() => setConfirming(true)}>
          Vymazať TMDb cache
        </button>
      </div>
      {cleared && (
        <span role="status" className="success">
          TMDb cache je vymazaná.
        </span>
      )}
      {confirming && (
        <ConfirmModal title="Vymazať TMDb cache?" confirmLabel="Vymazať" onConfirm={() => void clear()} onCancel={() => setConfirming(false)}>
          <p>Nasledujúci plán znova vyhľadá všetky názvy na TMDb.</p>
        </ConfirmModal>
      )}
    </div>
  )
}

function FieldInput({
  field,
  draft,
  onChange,
}: {
  field: ConfigField
  draft: ConfigDraft
  onChange: (next: ConfigDraft) => void
}) {
  const id = `config-${field.key}`
  const hintId = field.hint === undefined ? undefined : `${id}-hint`
  const hint = field.hint === undefined ? null : (
    <span id={hintId} className="field-hint">
      {field.hint}
    </span>
  )
  switch (field.kind) {
    case 'text':
      return (
        <div className="field">
          <label htmlFor={id}>{field.label}</label>
          <input
            id={id}
            type={field.secret ? 'password' : 'text'}
            autoComplete="off"
            aria-describedby={hintId}
            value={draft[field.key]}
            onChange={(event) => onChange({ ...draft, [field.key]: event.target.value })}
          />
          {hint}
        </div>
      )
    case 'number':
      return (
        <div className="field">
          <label htmlFor={id}>{field.label}</label>
          <NumberInput
            id={id}
            describedBy={hintId}
            value={draft[field.key]}
            onCommit={(value) => onChange({ ...draft, [field.key]: value })}
          />
          {hint}
        </div>
      )
    case 'select':
      return (
        <div className="field">
          <label htmlFor={id}>{field.label}</label>
          <select
            id={id}
            value={draft[field.key]}
            onChange={(event) => {
              const option = field.options.find((candidate) => candidate.value === event.target.value)
              if (option !== undefined) onChange({ ...draft, [field.key]: option.value })
            }}
          >
            {field.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          {hint}
        </div>
      )
    case 'boolean':
      return (
        <div className="field checkbox">
          <label htmlFor={id}>
            <input
              id={id}
              type="checkbox"
              aria-describedby={hintId}
              checked={draft[field.key]}
              onChange={(event) => onChange({ ...draft, [field.key]: event.target.checked })}
            />
            <span>{field.label}</span>
          </label>
          {hint}
        </div>
      )
  }
}

/** Keeps the last valid number while the text is empty or not a number, and restores it on blur. */
function NumberInput({
  id,
  describedBy,
  value,
  onCommit,
}: {
  id: string
  describedBy: string | undefined
  value: number
  onCommit: (value: number) => void
}) {
  const [text, setText] = useState(String(value))
  return (
    <input
      id={id}
      aria-describedby={describedBy}
      type="number"
      value={text}
      onChange={(event) => {
        setText(event.target.value)
        const parsed = Number(event.target.value)
        if (event.target.value.trim() !== '' && !Number.isNaN(parsed)) onCommit(parsed)
      }}
      onBlur={() => setText(String(value))}
    />
  )
}
