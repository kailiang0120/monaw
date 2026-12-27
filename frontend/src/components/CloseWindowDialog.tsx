import { useEffect, useRef, useState } from 'react'
import '../../electron/message-dialog.css'

/** Asks what closing the main window should do, when Settings says to ask. */
export function CloseWindowDialog() {
  const [asking, setAsking] = useState(false)
  const [remember, setRemember] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => window.electronAPI?.onCloseRequested?.(() => {
    void window.electronAPI?.answerClose?.('shown', false)
    setRemember(false)
    setAsking(true)
  }), [])
  useEffect(() => {
    if (asking && !dialog.current?.open) dialog.current?.showModal()
  }, [asking])

  if (!asking) return null
  const answer = (choice: 'cancel' | 'minimize' | 'quit') => {
    setAsking(false)
    void window.electronAPI?.answerClose?.(choice, remember)
  }
  return (
    <dialog
      ref={dialog} className="monaw-message" aria-labelledby="close-window-title" aria-describedby="close-window-message"
      onCancel={(event) => { event.preventDefault(); answer('cancel') }}
    >
      <h1 id="close-window-title" className="monaw-message-title">Close Monaw?</h1>
      <p id="close-window-message" className="monaw-message-body">
        Minimize keeps Monaw and its tasks running. Quit stops them.
      </p>
      <label className="monaw-message-remember">
        <input type="checkbox" className="check-box" checked={remember} onChange={(event) => setRemember(event.target.checked)} />
        Remember my choice
      </label>
      <div className="monaw-message-actions">
        <button type="button" className="monaw-message-button" onClick={() => answer('cancel')}>Cancel</button>
        <button type="button" className="monaw-message-button" onClick={() => answer('quit')}>Quit Monaw</button>
        <button type="button" className="monaw-message-button monaw-message-primary" autoFocus onClick={() => answer('minimize')}>Minimize</button>
      </div>
    </dialog>
  )
}
