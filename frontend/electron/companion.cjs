// One opt-in companion per process. Screenshots stay in renderer memory until Send.
// `captureDisplay` returns a picture with private windows already hidden; without it
// (systems where Monaw cannot find them) the picture is taken here, and says so.
const path = require('node:path')
const { windowOpenTarget } = require('./navigation-policy')

const MAX_CHAT_HEIGHT = 600

function clampBounds(bounds, workArea) {
  const width = Math.min(bounds.width, workArea.width)
  const height = Math.min(bounds.height, workArea.height)
  return { width, height,
    x: Math.round(Math.max(workArea.x, Math.min(bounds.x, workArea.x + workArea.width - width))),
    y: Math.round(Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - height))) }
}

function createCompanion({ BrowserWindow, screen, desktopCapturer, ipcMain, Tray, Menu,
  icon, preload, backendBaseUrl, useDevServer, assertTrusted, trustedUrl, openExternal,
  showMain, hideMain, quitting, quit, captureDisplay = null }) {
  let window = null
  let tray = null
  let expanded = false
  let chatHeight = MAX_CHAT_HEIGHT // the page asks for only what it shows, so no unseen area takes clicks
  let capturing = false
  let opening = null
  let drag = null
  let visibilityRevision = 0
  const alive = () => window && !window.isDestroyed()
  const dimensions = () => expanded ? { width: 380, height: chatHeight } : { width: 116, height: 140 }
  function resize() {
    if (!alive()) return
    const old = window.getBounds()
    const next = dimensions()
    const area = screen.getDisplayMatching(old).workArea
    window.setBounds(clampBounds({ ...next, x: old.x + old.width - next.width, y: old.y + old.height - next.height }, area))
  }
  function hide() { visibilityRevision++; drag = null; if (alive()) { window.webContents.send('companion:hidden'); window.hide() } }
  // The page only says when a drag starts, moves and ends. The position comes from the real
  // cursor, so the window stays under it on screens with different scaling.
  function move(phase) {
    if (phase === 'end') { drag = null; return }
    const cursor = screen.getCursorScreenPoint()
    if (phase === 'start') {
      const { x, y } = window.getBounds()
      drag = { x: cursor.x - x, y: cursor.y - y }
    } else if (drag) {
      window.setBounds(clampBounds({ ...dimensions(), x: cursor.x - drag.x, y: cursor.y - drag.y },
        screen.getDisplayNearestPoint(cursor).workArea))
    }
  }
  // Closing the mascot ends companion mode: bring the main window back first, then
  // put the mascot away. Quitting Monaw is a separate, explicit action (`quit`).
  function close() { showMain(''); hide() }
  function show() {
    if (opening) return opening
    opening = showWindow().finally(() => { opening = null })
    return opening
  }
  async function showWindow() {
    visibilityRevision++
    if (!alive()) {
      expanded = false
      const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
      const size = dimensions()
      window = new BrowserWindow({ ...clampBounds({ ...size, x: area.x + area.width - size.width - 24,
        y: area.y + area.height - size.height - 24 }, area),
        frame: false, transparent: true, backgroundColor: '#00000000', alwaysOnTop: true,
        resizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true,
        show: false, autoHideMenuBar: true, ...(icon ? { icon } : {}),
        webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true,
          additionalArguments: [`--monaw-backend-base-url=${backendBaseUrl}`, '--monaw-companion'] } })
      const own = window
      own.webContents.setWindowOpenHandler(({ url }) => {
        if (windowOpenTarget(url, { isTrustedRendererUrl: trustedUrl, backendBaseUrl }) === 'external') openExternal(url)
        return { action: 'deny' }
      })
      for (const event of ['will-navigate', 'will-frame-navigate', 'will-redirect']) {
        own.webContents.on(event, (e, url) => { if (!trustedUrl(url)) e.preventDefault() })
      }
      own.on('close', event => { if (!quitting()) { event.preventDefault(); close() } })
      own.on('closed', () => { window = null })
      const openingRevision = visibilityRevision
      try {
        if (useDevServer) await own.loadURL('http://localhost:5275/?companion=1')
        else await own.loadFile(path.join(__dirname, '../dist/index.html'), { query: { companion: '1' } })
        if (alive() && visibilityRevision === openingRevision) { own.show(); hideMain() }
      } catch (error) { own.destroy(); throw error }
    } else { resize(); window.show(); window.focus() }
  }
  function installTray() {
    if (tray) return
    if (!icon) throw new Error('The Monaw tray icon is unavailable; reopen the app to restore it.')
    tray = new Tray(icon)
    tray.setToolTip('Monaw companion')
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Show companion', click: () => { void show().catch(() => showMain('')) } },
      { label: 'Open Monaw', click: () => showMain('') },
      { label: 'Hide companion', click: hide },
      { type: 'separator' },
      { label: 'Quit Monaw', click: quit },
    ]))
    tray.on('click', () => { void show().catch(() => showMain('')) })
  }
  async function captureUnfiltered(displayId) {
    const { size, scaleFactor = 1 } = screen.getAllDisplays().find(item => String(item.id) === displayId) ?? {}
    // Full size, so the user can share a readable part. The page makes the smaller picture that is sent.
    const thumbnailSize = size ? { width: Math.round(size.width * scaleFactor), height: Math.round(size.height * scaleFactor) } : { width: 1600, height: 1000 }
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize, fetchWindowIcons: false })
    const source = sources.find(item => item.display_id === displayId)
    if (!source || source.thumbnail.isEmpty()) throw new Error('Screen capture unavailable. Check your system screen-recording permission and try again.')
    return { dataUrl: source.thumbnail.toDataURL(), hiddenWindows: null }
  }
  function companionSender(event) {
    assertTrusted(event)
    if (!alive() || event.sender.id !== window.webContents.id) throw new Error('Companion window required')
  }
  ipcMain.handle('companion:show', async event => {
    assertTrusted(event)
    // Install the recovery path before hiding the main application.
    installTray(); await show(); if (alive() && window.isVisible()) hideMain(); return true
  })
  ipcMain.handle('companion:close', event => { companionSender(event); close(); return true })
  ipcMain.handle('companion:expand', (event, value, height = MAX_CHAT_HEIGHT) => {
    companionSender(event)
    if (typeof value !== 'boolean' || !Number.isInteger(height) || height < 200 || height > MAX_CHAT_HEIGHT) throw new Error('Invalid companion size')
    expanded = value; chatHeight = height; resize(); return true
  })
  ipcMain.handle('companion:move', (event, phase) => {
    companionSender(event)
    if (!['start', 'move', 'end'].includes(phase)) throw new Error('Invalid companion move')
    move(phase); return true
  })
  ipcMain.handle('companion:open-main', (event, conversationId = '') => {
    companionSender(event)
    if (typeof conversationId !== 'string' || !/^[A-Za-z0-9_-]{0,128}$/.test(conversationId)) throw new Error('Invalid conversation')
    showMain(conversationId); return true
  })
  ipcMain.handle('companion:displays', event => {
    companionSender(event)
    return screen.getAllDisplays().map((display, index) => ({ id: String(display.id), label: display.label || `Display ${index + 1}` }))
  })
  ipcMain.handle('companion:capture', async (event, displayId) => {
    companionSender(event)
    if (typeof displayId !== 'string' || !screen.getAllDisplays().some(d => String(d.id) === displayId)) throw new Error('Choose an available display')
    if (capturing) throw new Error('A capture is already in progress')
    capturing = true
    const revision = visibilityRevision
    const own = window
    const visible = own.isVisible()
    own.hide()
    try {
      // Give the compositor time to remove the companion from the snapshot.
      await new Promise(resolve => setTimeout(resolve, 180))
      const shot = captureDisplay ? await captureDisplay(displayId) : await captureUnfiltered(displayId)
      if (!alive() || visibilityRevision !== revision) throw new Error('Capture cancelled')
      return { ...shot, displayId, capturedAt: new Date().toISOString() }
    } finally {
      capturing = false
      if (!own.isDestroyed() && visible && visibilityRevision === revision) { own.show(); own.focus() }
    }
  })
  screen.on('display-removed', resize)
  screen.on('display-metrics-changed', resize)
  return { enabled: () => Boolean(tray), owns: contents => alive() && contents.id === window.webContents.id,
    dispose: () => { screen.removeListener('display-removed', resize); screen.removeListener('display-metrics-changed', resize); visibilityRevision++; tray?.destroy(); if (alive()) window.destroy() } }
}
module.exports = { createCompanion, clampBounds }
