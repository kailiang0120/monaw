const assert = require('node:assert/strict')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')
const test = require('node:test')

const helperPath = path.join(__dirname, 'stdio-errors.cjs')

test('a closed parent stdout/stderr pipe does not crash Electron startup', async () => {
  const source = [
    `const { installStdioErrorHandlers } = require(${JSON.stringify(helperPath)})`,
    'installStdioErrorHandlers()',
    "setTimeout(() => { process.stdout.write('stdout'); process.stderr.write('stderr'); setTimeout(() => process.exit(0), 50) }, 50)",
  ].join(';')
  const child = spawn(process.execPath, ['-e', source], { stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.destroy()
  child.stderr.destroy()
  const result = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) => resolve({ code, signal }))
  })

  assert.deepEqual(result, { code: 0, signal: null })
})

test('unexpected stdio errors still fail loudly', () => {
  const source = [
    `const { installStdioErrorHandlers } = require(${JSON.stringify(helperPath)})`,
    'installStdioErrorHandlers()',
    "const error = new Error('unexpected stdout failure'); error.code = 'EIO'; process.stdout.emit('error', error)",
  ].join(';')
  const result = spawnSync(process.execPath, ['-e', source], { encoding: 'utf8' })

  assert.equal(result.status, 1)
  assert.match(result.stderr, /unexpected stdout failure/)
})
