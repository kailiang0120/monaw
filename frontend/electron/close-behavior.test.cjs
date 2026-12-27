const test = require('node:test')
const assert = require('node:assert/strict')
const { createCloseBehavior } = require('./close-behavior.cjs')

function fixture({ saved, tray = false, quitting = false, store = true } = {}) {
  const calls = [], handlers = {}, values = { closeBehavior: saved }
  const window = { webContents: { id: 1, send: channel => calls.push(channel) }, isMinimized: () => false }
  for (const name of ['hide', 'minimize', 'show', 'focus', 'restore']) window[name] = () => calls.push(name)
  const behavior = createCloseBehavior({
    store: store ? { get: key => values[key], set: (key, value) => { values[key] = value } } : null,
    ipcMain: { handle: (name, handler) => { handlers[name] = handler } },
    assertTrusted: event => { if (!event.trusted) throw new Error('Untrusted') },
    mainWindow: () => window, trayInUse: () => tray, quitting: () => quitting, quit: () => calls.push('quit'),
  })
  const close = () => { let prevented = false; behavior.onClose({ preventDefault: () => { prevented = true } }, window); return prevented }
  const invoke = (name, ...args) => handlers[name]({ trusted: true, sender: { id: 1 } }, ...args)
  return { calls, handlers, values, close, invoke }
}

test('without a choice, closing quits as before, or hides once the mascot was used', () => {
  for (const saved of [undefined, 'auto', 'nonsense']) {
    const plain = fixture({ saved })
    assert.equal(plain.close(), false)
    assert.deepEqual(plain.calls, [])
    const mascot = fixture({ saved, tray: true })
    assert.equal(mascot.close(), true)
    assert.deepEqual(mascot.calls, ['hide'])
  }
})

test('a saved choice applies with and without the mascot, and never blocks quitting', () => {
  for (const tray of [false, true]) {
    for (const saved of ['minimize', 'quit']) {
      const f = fixture({ saved, tray })
      assert.equal(f.close(), true)
      assert.deepEqual(f.calls, [saved])
    }
  }
  for (const saved of ['ask', 'minimize', 'quit']) assert.equal(fixture({ saved, quitting: true }).close(), false)
})

test('asking waits for the answer and saves it only when asked to', () => {
  const f = fixture({ saved: 'ask' })
  assert.equal(f.close(), true)
  assert.deepEqual(f.calls, ['show', 'focus', 'window:close-requested'])
  f.invoke('window:answer-close', 'shown', false)
  f.invoke('window:answer-close', 'cancel', true)
  assert.deepEqual([f.calls.length, f.values.closeBehavior], [3, 'ask'])
  f.invoke('window:answer-close', 'minimize', false)
  assert.deepEqual([f.calls.at(-1), f.values.closeBehavior], ['minimize', 'ask'])
  f.invoke('window:answer-close', 'quit', true)
  assert.deepEqual([f.calls.at(-1), f.values.closeBehavior], ['quit', 'quit'])
})

test('a page that cannot show the question does not keep the window open', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture({ saved: 'ask' })
  f.close()
  t.mock.timers.tick(1500)
  assert.equal(f.calls.at(-1), 'quit')
  const shown = fixture({ saved: 'ask' })
  shown.close(); shown.invoke('window:answer-close', 'shown', false)
  t.mock.timers.tick(5000)
  assert.equal(shown.calls.includes('quit'), false)
})

test('only the trusted main window may read or change the choice, and only to a known value', () => {
  const f = fixture()
  assert.equal(f.invoke('window:get-close-behavior'), 'auto')
  assert.equal(f.invoke('window:set-close-behavior', 'ask'), 'ask')
  assert.throws(() => f.invoke('window:set-close-behavior', 'explode'), /Invalid/)
  assert.throws(() => f.invoke('window:answer-close', 'quit'), /Invalid/)
  assert.throws(() => f.handlers['window:set-close-behavior']({ trusted: false, sender: { id: 1 } }, 'quit'), /Untrusted/)
  assert.throws(() => f.handlers['window:answer-close']({ trusted: true, sender: { id: 2 } }, 'quit', false), /Main window/)
  assert.throws(() => fixture({ store: false }).invoke('window:set-close-behavior', 'quit'), /could not be saved/)
})
