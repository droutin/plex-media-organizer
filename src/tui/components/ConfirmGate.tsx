import { useState } from 'react'
import { Box, Text, useInput } from 'ink'
import TextInput from 'ink-text-input'

export interface ConfirmGateProps {
  word: string
  onConfirm: () => void
  onCancel: () => void
}

export function ConfirmGate({ word, onConfirm, onCancel }: ConfirmGateProps) {
  const [value, setValue] = useState('')

  useInput((_input, key) => {
    if (key.escape) onCancel()
  })

  return (
    <Box flexDirection="column">
      <Text>
        Pre pokračovanie napíš presne <Text bold>{word}</Text> (Esc = zrušiť):
      </Text>
      <TextInput
        value={value}
        onChange={setValue}
        onSubmit={(submitted) => {
          if (submitted.trim() === word) onConfirm()
          else onCancel()
        }}
      />
    </Box>
  )
}
