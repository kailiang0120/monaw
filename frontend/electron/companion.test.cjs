const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { createCompanion, clampBounds } = require('./companion.cjs')

function fixture({ capture, load, icon = 'icon.png', quitting = () => false, captureDisplay } = {}) {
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
    showMain: id => main.push(id), hideMain: () => main.push('hidden'), quitting, quit: () => main.push('quit'), captureDisplay })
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
  // A shorter chat keeps the mascot where it is: only the top edge moves.
  const bottom = w.bounds.y + w.bounds.height
  f.handlers['companion:expand'](f.event(), true, 300)
  assert.deepEqual([w.bounds.height, w.bounds.y + w.bounds.height, w.bounds.x + w.bounds.width], [300, bottom, right])
  f.handlers['companion:close'](f.event())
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

test('closing the mascot returns to the main window every time and never quits', async () => {
  const f = fixture()
  const button = () => f.handlers['companion:close'](f.event())
  const osClose = () => { // Alt+F4 or another OS close request
    let prevented = false
    f.windows[0].emit('close', { preventDefault: () => { prevented = true } })
    assert.equal(prevented, true)
  }
  for (const close of [button, osClose, button]) {
    await f.handlers['companion:show'](f.event())
    assert.equal(f.windows[0].visible, true)
    assert.equal(f.main.at(-1), 'hidden')
    f.main.length = 0
    close()
    assert.deepEqual(f.main, ['']) // shown once, with no conversation switch and no quit
    assert.equal(f.windows[0].visible, false)
  }
  assert.equal(f.windows.length, 1)
  assert.equal(f.windows[0].destroyed, false)
  assert.throws(() => f.handlers['companion:close']({ trusted: true, sender: { id: 88 } }), /Companion/)
})

test('the mascot follows the cursor while dragged, across displays and never off screen', async () => {
  const f = fixture()
  await f.handlers['companion:show'](f.event())
  const w = f.windows[0]
  const move = (phase, x, y) => { f.screen.getCursorScreenPoint = () => ({ x, y }); f.handlers['companion:move'](f.event(), phase) }
  const { x, y, width, height } = w.bounds
  move('move', -500, 300) // nothing was pressed yet
  assert.deepEqual([w.bounds.x, w.bounds.y], [x, y])
  move('start', x + 50, y + 70)
  move('move', x - 250, y - 130)
  assert.deepEqual(w.bounds, { x: x - 300, y: y - 200, width, height })
  move('move', -2000, -900)
  assert.deepEqual([w.bounds.x, w.bounds.y], [-1000, 0])
  f.screen.getDisplayNearestPoint = () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } })
  move('move', 650, 470)
  assert.deepEqual(w.bounds, { x: 600, y: 400, width, height })
  move('end', 650, 470)
  move('move', 900, 700)
  assert.deepEqual([w.bounds.x, w.bounds.y], [600, 400])
  assert.throws(() => f.handlers['companion:move'](f.event(), { x: 1 }), /Invalid/)
  assert.throws(() => f.handlers['companion:move']({ trusted: true, sender: { id: 88 } }, 'start'), /Companion/)
})

test('tray keeps hide, return and quit as separate actions', async () => {
  const f = fixture()
  await f.handlers['companion:show'](f.event())
  const choose = label => { f.main.length = 0; f.trays[0].menu.find(item => item.label === label).click() }
  choose('Hide companion')
  assert.deepEqual(f.main, [])
  assert.equal(f.windows[0].visible, false)
  choose('Open Monaw')
  assert.deepEqual(f.main, [''])
  choose('Quit Monaw')
  assert.deepEqual(f.main, ['quit'])
})

test('quitting the application closes the mascot without reopening the main window', async () => {
  let quitting = false
  const f = fixture({ quitting: () => quitting })
  await f.handlers['companion:show'](f.event())
  f.main.length = 0
  quitting = true
  f.windows[0].emit('close', { preventDefault: () => assert.fail('quit must not be blocked') })
  assert.deepEqual(f.main, [])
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
  for (const height of [0, 10_000, 300.5, '300', null]) assert.throws(() => f.handlers['companion:expand'](f.event(), true, height), /Invalid/)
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
    f.handlers['companion:close'](f.event())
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

test('a system that can find private windows takes the picture there and never falls back to an unfiltered one', async () => {
  let fail = false
  const f = fixture({ captureDisplay: async id => {
    assert.equal(id, '7'); assert.equal(f.windows[0].visible, false)
    if (fail) throw new Error('Could not hide private windows')
    return { dataUrl: 'data:image/png;base64,safe', hiddenWindows: 2 }
  } })
  await f.handlers['companion:show'](f.event())
  const shot = await f.handlers['companion:capture'](f.event(), '7')
  assert.deepEqual([shot.dataUrl, shot.hiddenWindows, shot.displayId], ['data:image/png;base64,safe', 2, '7'])
  fail = true
  await assert.rejects(f.handlers['companion:capture'](f.event(), '7'), /Could not hide/)
  assert.equal(f.windows[0].visible, true)
  assert.equal(f.captures(), 0)
})

test('without that ability the picture says that nothing was hidden', async () => {
  const f = fixture()
  await f.handlers['companion:show'](f.event())
  assert.equal((await f.handlers['companion:capture'](f.event(), '7')).hiddenWindows, null)
})
