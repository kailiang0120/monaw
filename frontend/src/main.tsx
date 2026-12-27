import React from 'react'
import ReactDOM from 'react-dom/client'
import 'living-ink/css'
import 'living-ink/ink-copying-pencil.css'
import 'living-ink/ink-verdigris.css'
import 'living-ink/ink-black.css'
import 'living-ink/ink-water-lily.css'
import 'living-ink/ink-harbour.css'
import 'living-ink/ink-poolside.css'
import 'living-ink/ink-parasol.css'
import 'living-ink/ink-terrace.css'
import 'living-ink/ink-bouquet.css'
import 'living-ink/ink-meadow.css'
import './styles/ink-monaw.css'
import './styles/layout.css'
import './styles/globals.css'
import './styles/settings.css'
import './styles/chat.css'
import './styles/dialogs.css'
import './lib/livingInkBootstrap'
import { initializeThemeAndInk } from './lib/theme'
import App from './App'
import Companion from './features/companion/Companion'

initializeThemeAndInk()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {window.electronAPI?.isCompanion ? <Companion /> : <App />}
  </React.StrictMode>,
)
