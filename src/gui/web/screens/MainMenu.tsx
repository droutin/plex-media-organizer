import type { RunMode } from '../../../core/types.ts'
import { MODE_LABELS } from '../labels.ts'

export type MainMenuChoice = RunMode | 'undo' | 'config'

const MENU_ITEMS: readonly { label: string; description: string; value: MainMenuChoice }[] = [
  { label: MODE_LABELS.Preview, description: 'Ukáže, kam by sa videá presunuli. Nič sa nezmení.', value: 'Preview' },
  { label: MODE_LABELS.Apply, description: 'Ukáže plán a po potvrdení presunie videá do knižnice.', value: 'Apply' },
  {
    label: MODE_LABELS.Tag,
    description: 'Doplní tagy, NFO a obrázky z TMDb do už usporiadanej knižnice. Nič nepresúva.',
    value: 'Tag',
  },
  {
    label: 'Vrátiť beh',
    description: 'Vráti presuny a zmaže NFO a obrázky z niektorého predchádzajúceho behu.',
    value: 'undo',
  },
  { label: 'Nastavenia', description: 'Priečinky, rozpoznávanie a TMDb.', value: 'config' },
]

export function MainMenu({
  disabled,
  notice,
  onDismissNotice,
  onSelect,
}: {
  disabled: boolean
  notice: string | null
  onDismissNotice: () => void
  onSelect: (choice: MainMenuChoice) => void
}) {
  return (
    <section className="card">
      {notice !== null && (
        <div className="notice notice-row" role="status">
          <span>{notice}</span>
          <button type="button" onClick={onDismissNotice}>
            Zavrieť
          </button>
        </div>
      )}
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
