import type { RunMode } from '../../../core/types.ts'

export type MainMenuChoice = RunMode | 'undo' | 'config'

const MENU_ITEMS: readonly { label: string; description: string; value: MainMenuChoice }[] = [
  { label: 'Náhľad', description: 'Vytvorí náhľad usporiadania bez presunu súborov', value: 'Preview' },
  { label: 'Usporiadať', description: 'Zobrazí plán a po potvrdení reálne presunie súbory', value: 'Apply' },
  {
    label: 'Doplniť metadáta',
    description: 'Zapíše metadáta z TMDb (tagy, .nfo, obrázky) k už usporiadanej knižnici, nič nepresúva',
    value: 'Tag',
  },
  {
    label: 'Vrátiť beh',
    description: 'Vráti presuny a zmaže vytvorené .nfo a obrázky z vybraného CSV logu',
    value: 'undo',
  },
  { label: 'Nastavenia', description: 'Vytvorí alebo prepíše organizer.config.json', value: 'config' },
]

export function MainMenu({ disabled, onSelect }: { disabled: boolean; onSelect: (choice: MainMenuChoice) => void }) {
  return (
    <section className="card">
      <h2>Čo chceš urobiť?</h2>
      <ul className="menu">
        {MENU_ITEMS.map((item) => (
          <li key={item.value}>
            <button type="button" className="menu-item" disabled={disabled} onClick={() => onSelect(item.value)}>
              <span className="menu-label">{item.label}</span>
              <span className="menu-description">{item.description}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
