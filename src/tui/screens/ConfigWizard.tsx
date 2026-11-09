import { useState } from 'react'
import { Box, Text } from 'ink'
import TextInput from 'ink-text-input'
import SelectInput from 'ink-select-input'
import { loadConfigDraft, saveConfigDraft } from '../../core/configDraft.ts'
import { CONFIG_FIELDS, fieldPrompt, type ConfigDraft, type ConfigField } from '../../core/configFields.ts'

const YES_NO_OPTIONS = [
  { label: 'Áno', value: 'true' },
  { label: 'Nie', value: 'false' },
]

export interface ConfigWizardProps {
  configPath: string
  onDone: (configPath: string) => void
}

export function ConfigWizard({ configPath, onDone }: ConfigWizardProps) {
  const [stepIndex, setStepIndex] = useState(0)
  const [draft, setDraft] = useState<ConfigDraft>(() => loadConfigDraft(configPath))
  const [textValue, setTextValue] = useState('')
  const [saved, setSaved] = useState(false)

  const step = CONFIG_FIELDS[stepIndex]

  async function commit(nextDraft: ConfigDraft) {
    setDraft(nextDraft)
    if (stepIndex + 1 < CONFIG_FIELDS.length) {
      setStepIndex(stepIndex + 1)
      setTextValue('')
      return
    }
    await saveConfigDraft(configPath, nextDraft)
    setSaved(true)
    onDone(configPath)
  }

  if (saved || !step) {
    return <Text color="green">Konfigurácia uložená: {configPath}</Text>
  }

  if (step.kind === 'text' || step.kind === 'number') {
    const currentValue = textValue === '' ? String(draft[step.key]) : textValue
    return (
      <Box flexDirection="column">
        <StepPrompt field={step} />
        <TextInput
          value={currentValue}
          onChange={setTextValue}
          onSubmit={(value) => {
            if (step.kind === 'text') {
              void commit({ ...draft, [step.key]: value })
              return
            }
            const parsedNumber = Number(value)
            const parsed = value.trim() !== '' && !Number.isNaN(parsedNumber) ? parsedNumber : draft[step.key]
            void commit({ ...draft, [step.key]: parsed })
          }}
        />
      </Box>
    )
  }

  if (step.kind === 'select') {
    const initialIndex = Math.max(
      0,
      step.options.findIndex((option) => option.value === draft.contentType),
    )
    return (
      <Box flexDirection="column">
        <StepPrompt field={step} />
        <SelectInput
          items={[...step.options]}
          initialIndex={initialIndex}
          onSelect={(item) => void commit({ ...draft, contentType: item.value })}
        />
      </Box>
    )
  }

  return (
    <Box flexDirection="column">
      <StepPrompt field={step} />
      <SelectInput
        items={YES_NO_OPTIONS}
        initialIndex={draft[step.key] ? 0 : 1}
        onSelect={(item) => void commit({ ...draft, [step.key]: item.value === 'true' })}
      />
    </Box>
  )
}

function StepPrompt({ field }: { field: ConfigField }) {
  const { prompt, hint } = fieldPrompt(field)
  return (
    <>
      <Text>{prompt}</Text>
      {hint !== null && <Text dimColor>{hint}</Text>}
    </>
  )
}
