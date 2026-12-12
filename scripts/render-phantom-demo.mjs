// Render the actual chat message with concurrently captured
// isolated Chromium frames; no user desktop or signed-in profile is accessed.
import { createRequire } from 'node:module'
import { readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const frontend = path.join(root, 'frontend')
const require = createRequire(path.join(frontend, 'package.json'))
const { chromium } = require('@playwright/test')
const { createServer } = await import(pathToFileURL(require.resolve('vite')).href)
const directory = process.argv[2]
if (!directory) throw new Error('A temporary frame directory is required')

const moduleSource = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import '/src/styles/globals.css';
import { MessageBubble } from '/src/components/MessageBubble.tsx';
const h = React.createElement;
const message = {id: 'demo', role: 'assistant', runId: 'isolated-demo', streaming: true,
  content: 'Preparing the weekly report in Chrome.',
  toolCalls: [{id: 'open', tool: 'mcp__chrome-devtools__new_page', input: '{}', status: 'ok',
    browserPreview: window.__demoFrame.browser_preview}]};
createRoot(document.getElementById('root')).render(
  h('main', {className: 'demo-layout theme-dark'},
    h('header', {className: 'demo-header'},
      h('strong', null, 'MONAW'), h('span', null, 'Synthetic input · isolated Chromium')),
    h('section', {className: 'demo-editor'},
      h('img', {id: 'demo-editor-frame', alt: 'Isolated browser editor receiving synthetic typing'})),
    h('section', {className: 'chat-interface demo-chat'}, h(MessageBubble, {message})),
    h('footer', null, 'Captured in two isolated Chrome windows. Replayed in the Monaw chat interface.')));
`
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Phantom demonstration</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; color: #e6edf2; background: #111720; font: 16px 'Segoe UI', sans-serif; }
  .demo-layout { min-block-size: 100vh; display: grid; grid-template-columns: 1fr 524px; grid-template-rows: auto 1fr auto; gap: 18px; padding: 25px; }
  .demo-header, footer { grid-column: 1 / -1; }
  .demo-chat { background: var(--st-bg); border-radius: 12px; padding: 20px; }
  .demo-chat img { max-width: 100%; }
  .demo-header { display: flex; flex-wrap: wrap; gap: 18px; align-items: center; color: #9aafbd; }
  .demo-header strong { color: #85e1b6; letter-spacing: .13em; }
  .demo-editor { min-inline-size: 0; overflow: hidden; border: 1px solid #344553; border-radius: 12px; background: #171f2b; }
  .demo-editor img { display: block; inline-size: 100%; block-size: auto; }
  footer { color: #90a5b2; font-size: 13px; }
</style></head><body><div id="root"></div><script type="module" src="/@id/__x00__phantom-demo"></script></body></html>`

const plugin = {
  name: 'isolated-phantom-demo',
  resolveId(id) { return id === '\0phantom-demo' ? id : null },
  load(id) { return id === '\0phantom-demo' ? moduleSource : null },
  configureServer(server) {
    server.middlewares.use(async (request, response, next) => {
      if (request.url !== '/__phantom_demo__') return next()
      try {
        response.setHeader('Content-Type', 'text/html; charset=utf-8')
        response.end(await server.transformIndexHtml(request.url, html))
      } catch (error) { next(error) }
    })
  },
}

const server = await createServer({ root: frontend, configFile: path.join(frontend, 'vite.config.ts'),
  plugins: [plugin], server: { host: '127.0.0.1', port: 0, strictPort: false } })
let browser
try {
  await server.listen()
  const address = server.httpServer.address()
  if (!address || typeof address === 'string') throw new Error('Vite did not expose a local port')
  const localUrl = `http://127.0.0.1:${address.port}`
  const candidates = process.platform === 'win32'
    ? ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe']
    : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
  const executablePath = process.env.MONAW_TEST_CHROME || candidates.find(existsSync)
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}),
    args: ['--disable-background-networking', '--no-first-run'] })
  const page = await browser.newPage({ viewport: { width: 1120, height: 700 }, deviceScaleFactor: 1 })
  await page.route('**/*', route => new URL(route.request().url()).origin === localUrl ? route.continue() : route.abort())
  const first = (await readFile(path.join(directory, 'browser-0.png'))).toString('base64')
  await page.addInitScript(initial => {
    window.electronAPI = { getControlSession: async () => ({ token: 'isolated-demo', expiresAt: Date.now() + 600000 }) }
    window.__demoFrame = { available: true, image_base64: initial, mime_type: 'image/png', freshness: 'live',
      capture_mode: 'browser_live', browser_preview: { page_id: '1', origin: 'http://127.0.0.1' }, captured_at: new Date().toISOString() }
    window.fetch = async () => new Response(JSON.stringify(window.__demoFrame), { headers: { 'Content-Type': 'application/json' } })
  }, first)
  await page.goto(`${localUrl}/__phantom_demo__`, { waitUntil: 'networkidle' })
  await page.getByRole('button', { name: 'Browser preview' }).click()
  for (let index = 0; index < 3; index++) {
    const encoded = (await readFile(path.join(directory, `browser-${index}.png`))).toString('base64')
    const editor = (await readFile(path.join(directory, `editor-${index}.png`))).toString('base64')
    await page.locator('#demo-editor-frame').evaluate((element, data) => { element.src = `data:image/png;base64,${data}` }, editor)
    await page.locator('#demo-editor-frame').evaluate(element => element.decode())
    await page.evaluate(data => { window.__demoFrame.image_base64 = data }, encoded)
    await page.waitForFunction(data => document.querySelector('article img[alt="Read-only browser preview"]')?.getAttribute('src') === `data:image/png;base64,${data}`, encoded, { timeout: 10000 })
    await writeFile(path.join(directory, `scene-${index}.png`), await page.screenshot())
  }
} finally {
  if (browser) await browser.close()
  await server.close()
}
