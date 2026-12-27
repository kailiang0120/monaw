// On Windows, Electron's timers sometimes stop once the last window is gone. Anything that still
// waits for them never finishes, Electron's own teardown included, and Monaw stayed in the
// background with no window. By `will-quit` Monaw's own quit steps are done, so this saves page
// data and ends the process in one go: no timers, promises or events in between.
// The process then always reports exit code 1; QUIT_DONE in the log tells it from a crash.
const fs = require('node:fs')
const path = require('node:path')
const { Worker } = require('node:worker_threads')

const QUIT_DONE = '[main] Quit steps finished'
// Page data is written on other threads. Without this pause the newest change was sometimes lost.
const SAVE_MS = 300
// How long Electron may take when it ends the process itself, which is normally well under a second.
const ELECTRON_EXIT_MS = 8000

// safeStorage's key lives in Chromium's `Local State`, which is first written about ten seconds after
// the key is made. Ending the process before that loses the key, and with it every saved API key and
// the identity that run history belongs to. Only Electron's own exit writes the file early.
function encryptionKeySaved(userData) {
  try {
    return Boolean(JSON.parse(fs.readFileSync(path.join(userData, 'Local State'), 'utf8')).os_crypt?.encrypted_key)
  } catch {
    return false
  }
}

// A thread of its own still has working timers when the main ones have stopped.
function endFromAnotherThread(ms = ELECTRON_EXIT_MS) {
  return new Worker(`setTimeout(() => process.kill(process.pid, 'SIGKILL'), ${Number(ms)})`, { eval: true })
}

function endAfterSaving({
  app, getSession, platform = process.platform, log = console,
  pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
  end = () => process.kill(process.pid, 'SIGKILL'),
  keySaved = () => encryptionKeySaved(app.getPath('userData')),
  endLater = endFromAnotherThread,
}) {
  if (platform !== 'win32') return
  app.on('will-quit', () => {
    // A second Monaw quits before Electron is ready and has made no key.
    if (app.isReady() && !keySaved()) {
      log.log('[main] First use: leaving the exit to Electron so the encryption key is saved')
      log.log(QUIT_DONE)
      endLater()
      return
    }
    try {
      const session = getSession()
      session.flushStorageData()
      session.cookies.flushStore().catch(() => {})
    } catch (error) {
      // A second Monaw quits before it has a session, and has nothing to save.
      if (app.isReady()) log.warn('[main] Could not save page data before quitting:', error.message)
    }
    log.log(QUIT_DONE)
    pause(SAVE_MS)
    end()
  })
}

module.exports = { endAfterSaving, encryptionKeySaved, endFromAnotherThread, QUIT_DONE }
