// What the main window's close button does, chosen in Settings > Appearance.
// "auto" keeps the original behaviour: quit, or hide to the tray once the mascot was used.
const BEHAVIORS = ['auto', 'ask', 'minimize', 'quit']
const STORE_KEY = 'closeBehavior'
const ASK_TIMEOUT_MS = 1500

function createCloseBehavior({ store, ipcMain, assertTrusted, mainWindow, trayInUse, quitting, quit }) {
  let unanswered = null
  const current = () => {
    const saved = store?.get(STORE_KEY)
    return BEHAVIORS.includes(saved) ? saved : 'auto'
  }
  function save(value) {
    if (!BEHAVIORS.includes(value)) throw new Error('Invalid close behavior')
    if (!store) throw new Error('This choice could not be saved.')
    store.set(STORE_KEY, value)
    return value
  }
  function settled() { clearTimeout(unanswered); unanswered = null }
  function closeAutomatically() { if (trayInUse()) mainWindow()?.hide(); else quit() }

  function ask(window) {
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
    window.webContents.send('window:close-requested')
    // A page that is still loading or has stopped cannot show the question. It must not keep the window open.
    settled()
    unanswered = setTimeout(() => { unanswered = null; closeAutomatically() }, ASK_TIMEOUT_MS)
  }

  function onClose(event, window) {
    if (quitting()) return
    const behavior = current()
    if (behavior === 'auto' && !trayInUse()) return // the ordinary close, which ends Monaw
    event.preventDefault()
    if (behavior === 'auto') window.hide()
    else if (behavior === 'minimize') window.minimize()
    else if (behavior === 'quit') quit()
    else ask(window)
  }

  function mainSender(event) {
    assertTrusted(event)
    if (event.sender.id !== mainWindow()?.webContents.id) throw new Error('Main window required')
  }
  ipcMain.handle('window:get-close-behavior', event => { mainSender(event); return current() })
  ipcMain.handle('window:set-close-behavior', (event, value) => { mainSender(event); return save(value) })
  ipcMain.handle('window:answer-close', (event, answer, remember) => {
    mainSender(event)
    if (!['shown', 'cancel', 'minimize', 'quit'].includes(answer) || typeof remember !== 'boolean') throw new Error('Invalid close answer')
    settled()
    if (answer === 'shown' || answer === 'cancel') return
    // Failing to remember must not undo the choice itself.
    if (remember) { try { save(answer) } catch (error) { console.warn('[main] Could not save the close choice:', error.message) } }
    if (answer === 'minimize') mainWindow().minimize()
    else quit()
  })
  return { onClose }
}
module.exports = { createCloseBehavior }
