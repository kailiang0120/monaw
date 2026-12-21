const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { createCompanion, clampBounds } = require('./companion.cjs')

function fixture({ capture, load, icon = 'icon.png' } = {}) {
  const windows = [], handlers = {}, trays = [], main = []
  const screen = Object.assign(new EventEmitter(), {
    getAllDisplays: () => [{ id: 7, workArea: { x: -1000, y: 0, width: 1000, height: 800 } }],
    getCursorScreenPoint: () => ({ x: -300, y: 500 }),
    getDisplayNearestPoint: () => screen.getAllDisplays()[0],
    getDisplayMatching: () => screen.getAllDisplays()[0],
  })
  class Window extends EventEmitter {
    constructor(options) {
      super(); this.options = options; this.bounds = options; this.visible = false; this.destroyed = false
      this.webContents = Object.assign(new EventEmitter(), { id: windows.length + 2,
        setWindowOpenHandler: handler => { this.open = handler }, send: (...args) => { this.sent = args } })
      windows.push(this)
    }
    getBounds() { return this.bounds }
    setBounds(value) { this.bounds = value }
    show() { this.visible = true }
    focus() {}
    hide() { this.visible = false }
    isVisible() { return this.visible }
    isDestroyed() { return this.destroyed }
    destroy() { this.destroyed = true; this.emit('closed') }
    async loadFile() { if (load) await load() }
  }
  class Tray extends EventEmitter {
    constructor() { super(); trays.push(this) }
    setToolTip() {}
    setContextMenu(menu) { this.menu = menu }
    destroy() { this.destroyed = true }
  }
  let captures = 0
  const controller = createCompanion({ BrowserWindow: Window, screen,
    desktopCapturer: { getSources: async () => {
      captures++; if (capture) return capture()
      assert.equal(windows[0].visible, false)
      return [{ display_id: '7', thumbnail: { isEmpty: () => false, toDataURL: () => 'data:image/png;base64,capture' } }]
    } },
    ipcMain: { handle: (name, handler) => { handlers[name] = handler } }, Tray,
    Menu: { buildFromTemplate: template => template }, icon, preload: 'preload.js',
    backendBaseUrl: 'http://127.0.0.1:8435', useDevServer: false,
    assertTrusted: e => { if (!e?.trusted) throw new Error('Untrusted') },
    trustedUrl: url => url.startsWith('file:'), openExternal: url => { main.push(url) },
    showMain: id => main.push(id), hideMain: () => main.push('hidden'), quitting: () => false, quit: () => main.push('quit') })
  const event = () => ({ trusted: true, sender: { id: windows[0]?.webContents.id ?? 1 } })
  return { controller, handlers, windows, trays, screen, main, event, captures: () => captures }
}

test('opt-in singleton, secure window, resize anchors on negative-coordinate monitor and tray recovery', async () => {
  const f = fixture()
  assert.equal(f.controller.enabled(), false)
  assert.equal(f.windows.length, 0)
  await f.handlers['companion:show'](f.event())
  const w = f.windows[0]
  assert.equal(f.controller.enabled(), true)
  assert.equal(f.captures(), 0)
  assert.deepEqual(w.open({ url: 'http://127.0.0.1:8435/api/files/private' }), { action: 'deny' })
  assert.equal(f.main.includes('http://127.0.0.1:8435/api/files/private'), false)
  assert.equal(w.options.transparent, true)
  assert.equal(w.options.alwaysOnTop, true)
  assert.deepEqual([w.options.webPreferences.sandbox, w.options.webPreferences.contextIsolation, w.options.webPreferences.nodeIntegration], [true, true, false])
  const right = w.bounds.x + w.bounds.width
  f.handlers['companion:expand'](f.event(), true)
  assert.equal(w.bounds.width, 380)
  assert.equal(w.bounds.x + w.bounds.width, right)
  f.handlers['companion:hide'](f.event())
  assert.equal(w.visible, false)
  assert.deepEqual(w.sent, ['companion:hidden'])
  f.trays[0].emit('click')
  assert.equal(w.visible, true)
  assert.equal(f.windows.length, 1)
  f.handlers['companion:open-main'](f.event(), 'chat-one')
  assert.equal(f.main.at(-1), 'chat-one')
  f.controller.dispose()
  assert.equal(w.destroyed, true)
  assert.equal(f.trays[0].destroyed, true)
  assert.equal(f.screen.listenerCount('display-removed'), 0)
})

test('bounds stay accessible on small or disconnected monitors', () => {
  assert.deepEqual(clampBounds({ x: -3000, y: 2000, width: 380, height: 600 }, { x: 0, y: 0, width: 320, height: 480 }), { x: 0, y: 0, width: 320, height: 480 })
})

test('capture requires a trusted companion and selected available display; no polling capture', async () => {
  const f = fixture()
  await assert.rejects(f.handlers['companion:show']({}), /Untrusted/)
  await f.handlers['companion:show'](f.event())
  await assert.rejects(f.handlers['companion:capture']({ trusted: true, sender: { id: 88 } }, '7'), /Companion/)
  await assert.rejects(f.handlers['companion:capture'](f.event(), 'unknown'), /available display/)
  assert.equal(f.captures(), 0)
  const image = await f.handlers['companion:capture'](f.event(), '7')
  assert.equal(image.dataUrl, 'data:image/png;base64,capture')
  assert.equal(image.displayId, '7')
  assert.equal(f.captures(), 1)
  assert.equal(f.windows[0].visible, true)
  assert.throws(() => f.handlers['companion:expand'](f.event(), 'true'), /Invalid/)
  assert.throws(() => f.handlers['companion:open-main'](f.event(), '../../file'), /Invalid/)
})

test('failed captures restore the companion and release the capture lock', async () => {
  const f = fixture({ capture: () => { throw new Error('Permission denied') } })
  await f.handlers['companion:show'](f.event())
  await assert.rejects(f.handlers['companion:capture'](f.event(), '7'), /Permission denied/)
  assert.equal(f.windows[0].visible, true)
  await assert.rejects(f.handlers['companion:capture'](f.event(), '7'), /Permission denied/)
})

test('hiding during capture cancels the result without resurrecting the window', async () => {
  const f = fixture({ capture: () => {
    f.handlers['companion:hide'](f.event())
    return [{ display_id: '7', thumbnail: { isEmpty: () => false, toDataURL: () => 'private' } }]
  } })
  await f.handlers['companion:show'](f.event())
  const pending = f.handlers['companion:capture'](f.event(), '7')
  await assert.rejects(f.handlers['companion:capture'](f.event(), '7'), /in progress/)
  await assert.rejects(pending, /cancelled/)
  assert.equal(f.windows[0].visible, false)
})

test('load or tray failure leaves the main app reachable', async () => {
  const f = fixture({ load: () => { throw new Error('Could not load') } })
  await assert.rejects(f.handlers['companion:show'](f.event()), /Could not load/)
  assert.equal(f.main.includes('hidden'), false)
  assert.equal(f.windows[0].destroyed, true)
  const missingIcon = fixture({ icon: '' })
  await assert.rejects(missingIcon.handlers['companion:show'](missingIcon.event()), /icon/)
  assert.equal(missingIcon.windows.length, 0)
})
