/** POSIX launches own a separate process group, including uv's Python child. */
function stopBackendGroup(proc, kill = process.kill.bind(process)) {
  if (!Number.isSafeInteger(proc?.pid) || proc.pid <= 1) return
  try { kill(-proc.pid, 'SIGKILL') }
  catch (error) {
    if (error.code !== 'ESRCH') throw error
  }
}
module.exports = { stopBackendGroup }
