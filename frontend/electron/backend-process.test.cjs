const test = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { connect } = require('node:net')
const { stopBackendGroup } = require('./backend-process.cjs')

test('shutdown targets only the app-owned group and accepts an already-exited group', () => {
  const killed = []
  stopBackendGroup({ pid: 123 }, (...args) => killed.push(args))
  assert.deepEqual(killed, [[-123, 'SIGKILL']])
  for (const pid of [0, 1, -1, undefined, 1.5]) stopBackendGroup({ pid }, () => assert.fail('Unsafe group'))
  stopBackendGroup({ pid: 123 }, () => { throw Object.assign(new Error('Gone'), { code: 'ESRCH' }) })
})

test('quitting closes a live grandchild server as well as its launcher', { skip: process.platform === 'win32' }, async () => {
  const server = "require('node:net').createServer().listen(0, '127.0.0.1', function() { console.log(this.address().port) })"
  const launcher = "require('node:child_process').spawn(process.execPath, ['-e', " + JSON.stringify(server) + "], { stdio: ['ignore', 'inherit', 'inherit'] }); setInterval(() => {}, 1000)"
  const proc = spawn(process.execPath, ['-e', launcher], { detached: true, stdio: ['ignore', 'pipe', 'inherit'] })
  const exited = once(proc, 'exit')
  try {
    const [chunk] = await once(proc.stdout, 'data')
    const port = Number(String(chunk).trim())
    const alive = () => new Promise(resolve => {
      const socket = connect({ host: '127.0.0.1', port })
      socket.once('connect', () => { socket.destroy(); resolve(true) })
      socket.once('error', () => resolve(false))
    })
    assert.equal(await alive(), true)
    stopBackendGroup(proc)
    await exited
    assert.equal(await alive(), false)
  } finally { stopBackendGroup(proc) }
})
