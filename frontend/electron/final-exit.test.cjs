const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')
const { endAfterSaving, QUIT_DONE } = require('./final-exit.cjs')

function quit(session, { platform = 'win32', ready = true } = {}) {
  const app = Object.assign(new EventEmitter(), { isReady: () => ready }), steps = []
  endAfterSaving({
    app, platform, getSession: () => session(steps),
    log: { warn: () => steps.push('warned'), log: text => steps.push(text) },
    pause: ms => steps.push(ms >= 200 ? 'paused' : 'too short'), end: () => steps.push('ended'),
  })
  app.emit('will-quit', {})
  return steps
}

test('page data is saved and the process ends before will-quit returns', () => {
  // Read right after the event: timers may never fire again, so nothing may be left for later.
  assert.deepEqual(quit(steps => ({
    flushStorageData: () => steps.push('storage'),
    cookies: { flushStore: () => { steps.push('cookies'); return new Promise(() => {}) } },
  })), ['storage', 'cookies', QUIT_DONE, 'paused', 'ended'])
})

test('a failed save cannot keep Monaw running', () => {
  const gone = () => { throw new Error('gone') }
  assert.deepEqual(quit(gone), ['warned', QUIT_DONE, 'paused', 'ended'])
  // A second launch quits before Electron is ready. That is normal and not worth a warning.
  assert.deepEqual(quit(gone, { ready: false }), [QUIT_DONE, 'paused', 'ended'])
})

test('other systems keep the normal Electron exit', () => {
  assert.deepEqual(quit(() => { throw new Error('unused') }, { platform: 'linux' }), [])
})
