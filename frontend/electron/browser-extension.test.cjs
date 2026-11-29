const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')

function extensionFixture() {
  const storage = {}
  const windows = new Map()
  const calls = []
  const events = {}
  const event = (name) => ({ addListener(listener) { events[name] = listener } })
  let nextId = 20
  const chrome = {
    runtime: {
      getURL: (file) => `chrome-extension://fixture/${file}`,
      onMessage: event('message'), onStartup: event('startup'), onInstalled: event('installed'),
    },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
    alarms: { onAlarm: event('alarm'), create: () => {} },
    storage: { session: {
      get: async (key) => ({ [key]: storage[key] }),
      set: async (values) => Object.assign(storage, values),
    } },
    windows: {
      onRemoved: event('windowRemoved'),
      create: async (options) => {
        calls.push(['create', options])
        const id = nextId++
        const window = { id, tabs: [{ id: id + 100, windowId: id, active: true }] }
        windows.set(id, window)
        return window
      },
      get: async (id) => { if (!windows.has(id)) throw Error('closed'); return windows.get(id) },
      getLastFocused: async () => ({ id: 7 }),
      update: async (...args) => { calls.push(['focus', ...args]); return {} },
    },
    tabs: {
      onRemoved: event('tabRemoved'),
      query: async () => [...windows.values()].flatMap((window) => window.tabs),
      update: async (tabId, props) => {
        const tab = [...windows.values()].flatMap((window) => window.tabs).find((item) => item.id === tabId) || { id: tabId, windowId: -1 }
        return Object.assign(tab, props)
      },
      group: async () => 1,
    },
    tabGroups: { query: async () => [], update: async () => {} },
    debugger: {
      onEvent: event('debugEvent'), onDetach: event('debugDetach'),
      attach: async (target, version) => calls.push(['attach', target, version]),
      sendCommand: async (target, method, params) => { calls.push(['cdp', target, method, params]); return { ok: true } },
      detach: async () => {},
    },
  }
  const context = vm.createContext({ chrome, fetch: async () => ({ ok: false }), setTimeout, clearTimeout, setInterval, clearInterval })
  const code = fs.readFileSync(path.join(__dirname, '..', '..', 'browser-extension', 'service_worker.js'), 'utf8')
  vm.runInContext(`${code}\nglobalThis.testHandle = handle;`, context)
  return { chrome, context, storage, windows, calls, events }
}

test('Phantom windows stay unfocused and route CDP without activating them', async () => {
  const fixture = extensionFixture()
  const [first, second] = await Promise.all([
    fixture.context.testHandle('tabs.create', { phantom: true }),
    fixture.context.testHandle('tabs.create', { phantom: true }),
  ])
  assert.deepEqual(fixture.calls.filter(([name]) => name === 'create').map(([, options]) => JSON.parse(JSON.stringify(options))), [
    { url: 'about:blank', focused: false, state: 'normal' },
    { url: 'about:blank', focused: false, state: 'normal' },
  ])
  assert.equal(first.phantom, true)
  assert.equal(second.focusedWindow, false)
  assert.deepEqual([...fixture.storage.phantomWindowIds].sort(), [first.windowId, second.windowId].sort())
  const list = await fixture.context.testHandle('tabs.list', {})
  assert.equal(list.length, 2)
  assert.ok(list.every((tab) => tab.phantom && !tab.focusedWindow))
  await fixture.context.testHandle('cdp', { tabId: first.id, method: 'Page.captureScreenshot', params: {} })
  await fixture.context.testHandle('cdp', { tabId: first.id, method: 'Input.dispatchMouseEvent', params: { type: 'mousePressed' } })
  assert.equal(fixture.calls.filter(([name]) => name === 'attach').length, 1)
  assert.equal(fixture.calls.filter(([name]) => name === 'cdp').length, 2)
  assert.equal(fixture.calls.filter(([name]) => name === 'focus').length, 0)
  fixture.windows.delete(first.windowId)
  fixture.events.windowRemoved(first.windowId)
  const remaining = await fixture.context.testHandle('tabs.list', {})
  assert.deepEqual([...fixture.storage.phantomWindowIds], [second.windowId])
  assert.equal(remaining.length, 1)
  assert.equal(remaining[0].phantom, true)
})

test('a window closed during creation cannot leave a stale Phantom identity', async () => {
  const fixture = extensionFixture()
  const create = fixture.chrome.windows.create
  fixture.chrome.windows.create = async (options) => {
    const window = await create(options)
    fixture.windows.delete(window.id)
    fixture.events.windowRemoved(window.id)
    return window
  }
  await fixture.context.testHandle('tabs.create', { phantom: true })
  assert.deepEqual([...fixture.storage.phantomWindowIds], [])
  assert.equal((await fixture.context.testHandle('tabs.list', {})).length, 0)
})

test('manifest version is bumped for Phantom update detection and concurrent attach is deduplicated', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'browser-extension', 'manifest.json'), 'utf8'))
  assert.equal(manifest.version, '1.1.0')
  const fixture = extensionFixture()
  const created = await fixture.context.testHandle('tabs.create', { phantom: true })
  const originalAttach = fixture.chrome.debugger.attach
  let releaseAttach
  fixture.chrome.debugger.attach = (target, version) => new Promise((resolve) => {
    releaseAttach = () => resolve(originalAttach(target, version))
  })
  const first = fixture.context.testHandle('cdp', { tabId: created.id, method: 'Page.enable', params: {} })
  const second = fixture.context.testHandle('cdp', { tabId: created.id, method: 'Runtime.enable', params: {} })
  await new Promise((resolve) => setTimeout(resolve, 10))
  releaseAttach()
  await Promise.all([first, second])
  assert.equal(fixture.calls.filter(([name]) => name === 'attach').length, 1)
  assert.equal(fixture.calls.filter(([name]) => name === 'cdp').length, 2)
  const activated = await fixture.context.testHandle('tabs.activate', { tabId: created.id })
  assert.equal(activated.phantom, true)
})
