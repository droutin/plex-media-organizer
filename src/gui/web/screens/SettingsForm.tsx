import { useEffect, useState, type FormEvent } from 'react'
import { CONFIG_FIELDS, type ConfigDraft, type ConfigField } from '../../../core/configFields.ts'
import { getConfig, saveConfig } from '../api.ts'

export interface SettingsFormProps {
  firstRun: boolean
  onSaved: () => void
  onBack: () => void
  onError: (error: unknown) => void
}

export function SettingsForm({ firstRun, onSaved, onBack, onError }: SettingsFormProps) {
  const [draft, setDraft] = useState<ConfigDraft | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let cancelled = false
    getConfig().then(
      (state) => {
        if (!cancelled) setDraft(state.draft)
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
      {firstRun && <p className="notice">Konfigurácia ešte neexistuje. Ulož nastavenia a pokračuj.</p>}
      {CONFIG_FIELDS.map((field) => (
        <FieldInput key={field.key} field={field} draft={draft} onChange={setDraft} />
      ))}
      <div className="actions">
        <button type="submit" className="primary" disabled={saving}>
          Uložiť
        </button>
        <button type="button" onClick={onBack} disabled={saving}>
          Späť
        </button>
      </div>
    </form>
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
  switch (field.kind) {
    case 'text':
      return (
        <div className="field">
          <label htmlFor={id}>{field.label}</label>
          <input
            id={id}
            type="text"
            value={draft[field.key]}
            onChange={(event) => onChange({ ...draft, [field.key]: event.target.value })}
          />
        </div>
      )
    case 'number':
      return (
        <div className="field">
          <label htmlFor={id}>{field.label}</label>
          <NumberInput id={id} value={draft[field.key]} onCommit={(value) => onChange({ ...draft, [field.key]: value })} />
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
        </div>
      )
    case 'boolean':
      return (
        <div className="field checkbox">
          <label htmlFor={id}>
            <input
              id={id}
              type="checkbox"
              checked={draft[field.key]}
              onChange={(event) => onChange({ ...draft, [field.key]: event.target.checked })}
            />
            <span>{field.label}</span>
          </label>
        </div>
      )
  }
}

/** Keeps the last valid number while the text is empty or not a number, and restores it on blur. */
function NumberInput({ id, value, onCommit }: { id: string; value: number; onCommit: (value: number) => void }) {
  const [text, setText] = useState(String(value))
  return (
    <input
      id={id}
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
