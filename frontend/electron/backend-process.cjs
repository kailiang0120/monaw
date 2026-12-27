const { spawn, spawnSync } = require('node:child_process')

/**
 * Windows: end the backend and everything it started. This blocks the app, so it has a limit:
 * Windows can be slow to list processes, and Monaw must still quit.
 */
function stopBackendTree(proc, { run = spawnSync, start = spawn, timeout = 5000 } = {}) {
  const args = ['/pid', String(proc.pid), '/t', '/f']
  const options = { windowsHide: true, stdio: 'ignore' }
  const started = Date.now()
  const result = run('taskkill', args, { ...options, timeout })
  const timedOut = result.error?.code === 'ETIMEDOUT'
  if (timedOut) {
    // Let a second one finish after Monaw has gone. Ending only the launcher here would orphan its children.
    const rest = start('taskkill', args, { ...options, detached: true })
    rest.on('error', () => {})
    rest.unref()
  } else if (result.error || result.status !== 0) {
    try { proc.kill() } catch { /* The backend may have exited just before. */ }
  }
  return { timedOut, ms: Date.now() - started }
}

/** POSIX launches own a separate process group, including uv's Python child. */
function stopBackendGroup(proc, kill = process.kill.bind(process)) {
  if (!Number.isSafeInteger(proc?.pid) || proc.pid <= 1) return
  try { kill(-proc.pid, 'SIGKILL') }
  catch (error) {
    if (error.code !== 'ESRCH') throw error
  }
}
module.exports = { stopBackendGroup, stopBackendTree }
