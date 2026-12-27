const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const { spawnSync } = require('node:child_process')
const path = require('node:path')
const { endAfterSaving, encryptionKeySaved, QUIT_DONE } = require('./final-exit.cjs')

function quit(session, { platform = 'win32', ready = true, keySaved = true } = {}) {
  const app = Object.assign(new EventEmitter(), { isReady: () => ready }), steps = []
  endAfterSaving({
    app, platform, keySaved: () => keySaved, getSession: () => session(steps),
    log: { warn: () => steps.push('warned'), log: text => steps.push(text) },
    endLater: () => steps.push('ends later'), pause: ms => steps.push(ms >= 200 ? 'paused' : 'too short'), end: () => steps.push('ended'),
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

test('Electron ends the process itself while the encryption key is not on disk yet', () => {
  const steps = quit(() => { throw new Error('unused') }, { keySaved: false })
  assert.match(steps[0], /encryption key/)
  assert.deepEqual(steps.slice(1), [QUIT_DONE, 'ends later'])
})

test('a process whose main thread is stuck is still ended', () => {
  const started = Date.now()
  const result = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(require.resolve('./final-exit.cjs'))}).endFromAnotherThread(300)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20000)`], { timeout: 15000 })
  assert.equal(result.error, undefined)
  assert.ok(Date.now() - started < 10000)
})

test('the encryption key counts as saved only once Local State holds it', () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'monaw-key-')), file = path.join(userData, 'Local State')
  try {
    assert.equal(encryptionKeySaved(userData), false)
    for (const [content, saved] of [['{"os', false], ['{}', false], ['{"os_crypt":{"encrypted_key":"RFBBUEk="}}', true]]) {
      fs.writeFileSync(file, content)
      assert.equal(encryptionKeySaved(userData), saved)
    }
  } finally {
    fs.rmSync(userData, { recursive: true, force: true })
  }
})

test('other systems keep the normal Electron exit', () => {
  assert.deepEqual(quit(() => { throw new Error('unused') }, { platform: 'linux' }), [])
})
