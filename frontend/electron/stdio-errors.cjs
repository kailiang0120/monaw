'use strict'

function handleStreamError(error) {
  if (error && error.code === 'EPIPE') return
  throw error
}

function installStdioErrorHandlers(target = process) {
  for (const stream of [target.stdout, target.stderr]) {
    if (stream && typeof stream.on === 'function') {
      stream.on('error', handleStreamError)
    }
  }
}

module.exports = { installStdioErrorHandlers }
