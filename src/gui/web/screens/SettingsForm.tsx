import { Check } from 'lucide-react'
import { Fragment, useEffect, useState, type FormEvent } from 'react'
import { CONFIG_FIELDS, CONFIG_SECTIONS, type ConfigDraft, type ConfigField } from '../../../core/configFields.ts'
import { clearTmdbCache, getConfig, saveConfig } from '../api.ts'
import { BusyBar } from '../components/BusyBar.tsx'
import { Button } from '../components/Button.tsx'
import { Notice } from '../components/Notice.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { ConfirmModal } from './ConfirmModal.tsx'

export interface SettingsFormProps {
  firstRun: boolean
  /** A run that writes goes on, so the settings cannot be saved. */
  isRunning: boolean
  /** Called once the settings are on the disk. */
  onSaved: () => void
  onBack: () => void
  onError: (error: unknown) => void
}

export function SettingsForm({ firstRun, isRunning, onSaved, onBack, onError }: SettingsFormProps) {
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

  if (draft === null) {
    return (
      <>
        <PageHeader title="Nastavenia" />
        <div className="page-body">
          <BusyBar label="Načítavam nastavenia…" />
        </div>
      </>
    )
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (draft === null) return
    setSaving(true)
    try {
      const result = await saveConfig(draft)
      switch (result.kind) {
        case 'invalid':
          onError(new Error(result.errors.map(({ message }) => message).join(' ')))
          break
        case 'saved': {
          onSaved()
          const state = await getConfig()
          setDraft(state.draft)
          setTmdbCacheFile(state.tmdbCacheFile)
          break
        }
      }
    } catch (error) {
      onError(error)
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="settings" onSubmit={(event) => void submit(event)}>
      <PageHeader
        title="Nastavenia"
        actions={
          <>
            {saving && <BusyBar label="Ukladám nastavenia…" />}
            <Button onClick={onBack} disabled={saving}>
              Zrušiť
            </Button>
            <Button type="submit" kind="primary" icon={Check} disabled={saving || isRunning}>
              {firstRun ? 'Uložiť a pokračovať' : 'Uložiť'}
            </Button>
          </>
        }
      />
      <div className="page-body">
        {firstRun && <Notice tone="info">Pred prvým behom skontroluj priečinky a ulož nastavenia.</Notice>}
        {CONFIG_SECTIONS.map((section) => (
          <fieldset key={section}>
            <legend>{section}</legend>
            {CONFIG_FIELDS.filter((field) => field.section === section).map((field) => (
              <Fragment key={field.key}>
                <FieldInput field={field} draft={draft} onChange={setDraft} />
                {field.key === 'tmdbApiKey' && <TmdbCacheControls file={tmdbCacheFile} onError={onError} />}
              </Fragment>
            ))}
          </fieldset>
        ))}
      </div>
    </form>
  )
}

/** The cache file the saved settings use and the button that empties it. */
function TmdbCacheControls({ file, onError }: { file: string | null; onError: (error: unknown) => void }) {
  const [confirming, setConfirming] = useState(false)
  const [cleared, setCleared] = useState(false)
  const [isClearing, setIsClearing] = useState(false)

  async function clear() {
    setConfirming(false)
    setCleared(false)
    setIsClearing(true)
    try {
      await clearTmdbCache()
      setCleared(true)
    } catch (error) {
      onError(error)
    } finally {
      setIsClearing(false)
    }
  }

  return (
    <div className="field">
      <span className="field-hint">
        {file === null ? 'Súbor cache sa určí po uložení nastavení.' : <>Používaný súbor: <span className="path">{file}</span></>}
      </span>
      <div>
        <Button disabled={file === null || isClearing} onClick={() => setConfirming(true)}>
          Vymazať TMDb cache
        </Button>
      </div>
      <div className="busy-slot">
        {isClearing && <BusyBar label="Mažem TMDb cache…" />}
        {cleared && (
          <span role="status" className="success">
            TMDb cache je vymazaná.
          </span>
        )}
      </div>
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
