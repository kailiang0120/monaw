const test = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { connect } = require('node:net')
const { stopBackendGroup, stopBackendTree } = require('./backend-process.cjs')

test('shutdown targets only the app-owned group and accepts an already-exited group', () => {
  const killed = []
  stopBackendGroup({ pid: 123 }, (...args) => killed.push(args))
  assert.deepEqual(killed, [[-123, 'SIGKILL']])
  for (const pid of [0, 1, -1, undefined, 1.5]) stopBackendGroup({ pid }, () => assert.fail('Unsafe group'))
  stopBackendGroup({ pid: 123 }, () => { throw Object.assign(new Error('Gone'), { code: 'ESRCH' }) })
})

test('a stuck Windows process list cannot keep Monaw from quitting', () => {
  const calls = []
  let killed = 0
  const proc = { pid: 123, kill: () => { killed++ } }
  const start = (...args) => { calls.push(args); return { on() {}, unref() { calls.push('unref') } } }
  const run = result => (command, args, options) => { assert.ok(options.timeout > 0 && options.timeout <= 5000); return result }

  assert.equal(stopBackendTree(proc, { start, run: run({ status: null, error: Object.assign(new Error('slow'), { code: 'ETIMEDOUT' }) }) }).timedOut, true)
  assert.deepEqual(calls[0].slice(0, 2), ['taskkill', ['/pid', '123', '/t', '/f']])
  assert.equal(calls[0][2].detached, true)
  assert.equal(calls[1], 'unref')
  assert.equal(killed, 0)

  assert.equal(stopBackendTree(proc, { start, run: run({ status: 0 }) }).timedOut, false)
  assert.equal(killed, 0)
  stopBackendTree(proc, { start, run: run({ status: 128 }) })
  assert.equal(killed, 1)
  assert.equal(calls.length, 2)
})

test('quitting on Windows ends the launcher and what it started', { skip: process.platform !== 'win32' }, async () => {
  const child = "setInterval(() => {}, 1000); console.log(process.pid)"
  const launcher = "require('node:child_process').spawn(process.execPath, ['-e', " + JSON.stringify(child) + "], { stdio: ['ignore', 'inherit', 'inherit'] }); setInterval(() => {}, 1000)"
  const proc = spawn(process.execPath, ['-e', launcher], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] })
  const closed = once(proc, 'close')
  const [chunk] = await once(proc.stdout, 'data')
  assert.equal(stopBackendTree(proc).timedOut, false)
  await closed
  assert.throws(() => process.kill(Number(String(chunk).trim()), 0), { code: 'ESRCH' })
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
