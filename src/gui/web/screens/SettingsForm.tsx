import { Check, CircleAlert, CircleCheck } from 'lucide-react'
import { useEffect, useState, type ComponentProps, type FormEvent } from 'react'
import { flushSync } from 'react-dom'
import type { ConfigProblem } from '../../../core/configCheck.ts'
import { CONFIG_FIELDS, CONFIG_GROUPS, CONFIG_TABS, type ConfigDraft, type ConfigField, type ConfigTab } from '../../../core/configFields.ts'
import { clearTmdbCache, getConfig, saveConfig } from '../api.ts'
import { BusyBar } from '../components/BusyBar.tsx'
import { Button } from '../components/Button.tsx'
import { Notice } from '../components/Notice.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { Tabs } from '../components/Tabs.tsx'
import { changeCount, firstProblemField, settingsSubtitle, unshownProblemText } from '../settingsView.ts'
import { ConfirmModal } from './ConfirmModal.tsx'

export interface SettingsFormProps {
  firstRun: boolean
  /** A run that writes goes on, so the settings cannot be saved. */
  isRunning: boolean
  /** Called once the settings are on the disk. */
  onSaved: () => void
  onError: (error: unknown) => void
}

export function SettingsForm({ firstRun, isRunning, onSaved, onError }: SettingsFormProps) {
  const [saved, setSaved] = useState<ConfigDraft | null>(null)
  const [draft, setDraft] = useState<ConfigDraft | null>(null)
  const [problems, setProblems] = useState<readonly ConfigProblem[]>([])
  const [tab, setTab] = useState<ConfigTab>('folders')
  const [tmdbCacheFile, setTmdbCacheFile] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let cancelled = false
    getConfig().then(
      (state) => {
        if (cancelled) return
        setSaved(state.draft)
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

  if (saved === null || draft === null) {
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
          showProblems(result.errors)
          break
        case 'saved': {
          setProblems([])
          setSaved(draft)
          onSaved()
          const state = await getConfig()
          setSaved(state.draft)
          // an edit made during the save stays, as an unsaved change
          setDraft((current) => (current === draft ? state.draft : current))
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

  function showProblems(found: readonly ConfigProblem[]) {
    const field = firstProblemField(found)
    // a field in a hidden panel cannot take the focus, so its tab has to be on the page first
    flushSync(() => {
      setProblems(found)
      if (field !== undefined) setTab(CONFIG_GROUPS[field.group].tab)
    })
    if (field !== undefined) document.getElementById(fieldId(field))?.focus()
    const unshown = unshownProblemText(found)
    if (unshown !== null) onError(new Error(unshown))
  }

  function edit(field: ConfigField, next: ConfigDraft) {
    setDraft(next)
    setProblems((current) => current.filter((problem) => problem.key !== field.key))
  }

  function discard() {
    setDraft(saved)
    setProblems([])
  }

  const changes = changeCount(saved, draft)

  return (
    // noValidate: the browser refuses to submit, without a word, when an input it finds invalid is in a hidden panel
    <form className="settings" noValidate onSubmit={(event) => void submit(event)}>
      <PageHeader
        title="Nastavenia"
        subtitle={settingsSubtitle({ firstRun, isRunning, changes })}
        actions={
          <>
            {saving && <BusyBar label="Ukladám nastavenia…" />}
            {changes > 0 && (
              <Button onClick={discard} disabled={saving}>
                Zahodiť zmeny
              </Button>
            )}
            <Button type="submit" kind="primary" icon={Check} disabled={saving || isRunning || (!firstRun && changes === 0)}>
              {firstRun ? 'Uložiť a pokračovať' : 'Uložiť'}
            </Button>
          </>
        }
      />
      <Tabs label="Časti nastavení" idBase="settings" tabs={CONFIG_TABS} active={tab} onChange={setTab} />
      <div className="settings-body">
        {(firstRun || isRunning) && (
          <div className="settings-notice">
            <Notice tone="info">
              {isRunning ? 'Kým beží usporiadanie, nastavenia sa nedajú uložiť.' : 'Pred prvým behom skontroluj priečinky a ulož nastavenia.'}
            </Notice>
          </div>
        )}
        {CONFIG_TABS.map(({ id }) => (
          <div key={id} role="tabpanel" id={`settings-panel-${id}`} aria-labelledby={`settings-tab-${id}`} hidden={id !== tab}>
            {Object.entries(CONFIG_GROUPS)
              .filter(([, group]) => group.tab === id)
              .map(([groupId, group]) => (
                <div key={groupId} className="settings-group" role="group" aria-labelledby={`settings-group-${groupId}`}>
                  <div className="settings-about">
                    <h2 id={`settings-group-${groupId}`}>{group.title}</h2>
                    <p>{group.description}</p>
                  </div>
                  <div className="settings-fields">
                    {CONFIG_FIELDS.filter((field) => field.group === groupId).map((field) => (
                      <FieldInput
                        key={field.key}
                        field={field}
                        draft={draft}
                        problem={problems.find((problem) => problem.key === field.key)?.message}
                        onChange={(next) => edit(field, next)}
                      />
                    ))}
                    {groupId === 'lookup' && <TmdbCacheControls file={tmdbCacheFile} onError={onError} />}
                  </div>
                </div>
              ))}
          </div>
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
      <h3>Uložené výsledky hľadania</h3>
      <span className="field-hint settings-cache-file">{file ?? 'Súbor cache sa určí po uložení nastavení.'}</span>
      <div className="settings-cache-actions">
        <Button disabled={file === null || isClearing} onClick={() => setConfirming(true)}>
          Vymazať TMDb cache
        </Button>
        <span role="status" className={cleared ? 'settings-cache-cleared' : 'muted'}>
          {isClearing && 'Mažem TMDb cache…'}
          {cleared && (
            <>
              <CircleCheck size={16} />
              TMDb cache je vymazaná.
            </>
          )}
        </span>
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
  problem,
  onChange,
}: {
  field: ConfigField
  draft: ConfigDraft
  /** What is wrong with the value; takes the place of the hint. */
  problem: string | undefined
  onChange: (next: ConfigDraft) => void
}) {
  const id = fieldId(field)
  const note = problem ?? field.hint
  const noteId = note === undefined ? undefined : `${id}-note`
  const described = { 'aria-describedby': noteId, 'aria-invalid': problem !== undefined }
  const noteText = note === undefined ? null : (
    <span id={noteId} className={problem === undefined ? 'field-hint' : 'settings-problem'}>
      {problem !== undefined && <CircleAlert size={16} />}
      {note}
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
            {...described}
            value={draft[field.key]}
            onChange={(event) => onChange({ ...draft, [field.key]: event.target.value })}
          />
          {noteText}
        </div>
      )
    case 'number':
      return (
        <div className="field">
          <label htmlFor={id}>{field.label}</label>
          <NumberInput
            id={id}
            described={described}
            value={draft[field.key]}
            onCommit={(value) => onChange({ ...draft, [field.key]: value })}
          />
          {noteText}
        </div>
      )
    case 'select':
      return (
        <div className="field">
          <label htmlFor={id}>{field.label}</label>
          <select
            id={id}
            {...described}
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
          {noteText}
        </div>
      )
    case 'boolean':
      return (
        <div className="field checkbox">
          <label htmlFor={id}>
            <span className="check">
              <input
                id={id}
                type="checkbox"
                {...described}
                checked={draft[field.key]}
                onChange={(event) => onChange({ ...draft, [field.key]: event.target.checked })}
              />
            </span>
            <span>{field.label}</span>
          </label>
          {noteText}
        </div>
      )
  }
}

/** Keeps the last valid number while the text is empty or not a number, and shows it again on blur. */
function NumberInput({
  id,
  described,
  value,
  onCommit,
}: {
  id: string
  described: Pick<ComponentProps<'input'>, 'aria-describedby' | 'aria-invalid'>
  value: number
  onCommit: (value: number) => void
}) {
  // null outside of typing, so a discarded change shows the saved number
  const [text, setText] = useState<string | null>(null)
  return (
    <input
      id={id}
      {...described}
      type="number"
      value={text ?? String(value)}
      onChange={(event) => {
        setText(event.target.value)
        const parsed = Number(event.target.value)
        if (event.target.value.trim() !== '' && !Number.isNaN(parsed)) onCommit(parsed)
      }}
      onBlur={() => setText(null)}
    />
  )
}

function fieldId(field: ConfigField): string {
  return `config-${field.key}`
}
