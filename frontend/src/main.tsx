import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import Companion from './features/companion/Companion'
import './styles/globals.css'
import './styles/settings.css'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {window.electronAPI?.isCompanion ? <Companion /> : <App />}
  </React.StrictMode>
)
