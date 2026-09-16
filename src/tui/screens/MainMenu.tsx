import { Box, Text } from 'ink'
import SelectInput from 'ink-select-input'

export type MainMenuChoice = 'preview' | 'apply' | 'tag' | 'undo' | 'config' | 'exit'

const MENU_ITEMS: Array<{ label: string; value: MainMenuChoice }> = [
  { label: 'Náhľad (preview)', value: 'preview' },
  { label: 'Usporiadať (apply)', value: 'apply' },
  { label: 'Doplniť metadáta (tag)', value: 'tag' },
  { label: 'Vrátiť beh (undo)', value: 'undo' },
  { label: 'Nastavenia (config)', value: 'config' },
  { label: 'Koniec', value: 'exit' },
]

export interface MainMenuProps {
  onSelect: (choice: MainMenuChoice) => void
}

export function MainMenu({ onSelect }: MainMenuProps) {
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text bold>Plex Media Organizer</Text>
      <SelectInput items={MENU_ITEMS} onSelect={(item) => onSelect(item.value)} />
    </Box>
  )
}
