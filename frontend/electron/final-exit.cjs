// On Windows, Electron's timers sometimes stop once the last window is gone. Anything that still
// waits for them never finishes, Electron's own teardown included, and Monaw stayed in the
// background with no window. By `will-quit` Monaw's own quit steps are done, so this saves page
// data and ends the process in one go: no timers, promises or events in between.
// The process then always reports exit code 1; QUIT_DONE in the log tells it from a crash.
const QUIT_DONE = '[main] Quit steps finished'
// Page data is written on other threads. Without this pause the newest change was sometimes lost.
const SAVE_MS = 300

function endAfterSaving({
  app, getSession, platform = process.platform, log = console,
  pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
  end = () => process.kill(process.pid, 'SIGKILL'),
}) {
  if (platform !== 'win32') return
  app.on('will-quit', () => {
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

module.exports = { endAfterSaving, QUIT_DONE }
