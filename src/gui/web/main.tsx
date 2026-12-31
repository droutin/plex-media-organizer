import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { keepPresence } from './presence.ts'

const container = document.getElementById('root')
if (container === null) throw new Error('Missing #root element.')
keepPresence()
createRoot(container).render(<App />)
