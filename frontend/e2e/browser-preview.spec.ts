import { expect, test } from './desktop'

test('the first turn can preview a bound browser inline without a floating window', async ({ desktop }, testInfo) => {
  const { page } = desktop
  const target = { page_id: '7', origin: 'https://studio.example' }
  // Keep the real streaming transport and run controls. Only supply the browser
  // events and frame so the desktop test never needs a signed-in Chrome profile.
  await page.evaluate(target => {
    const fetch = window.fetch.bind(window)
    window.fetch = async (resource, init) => {
      const response = await fetch(resource, init)
      if (String(resource).endsWith('/live-view') && response.ok) {
        return Response.json({
          available: true, capture_mode: 'browser_live', freshness: 'live', browser_preview: target,
          mime_type: 'image/png', image_base64: image, captured_at: new Date().toISOString(),
        })
      }
      if (!String(resource).endsWith('/api/chat') || !response.ok || !response.body) return response
      const call = { tool: 'mcp__chrome-devtools__new_page', call_id: 'browser-demo' }
      const events = [
        ['tool_start', { ...call, input: { url: target.origin + '/report?token=private' } }],
        ['tool_end', { ...call, status: 'ok', output: '{}', browser_preview: target }],
        ['tool_start', { tool: 'mcp__chrome-devtools__take_snapshot', call_id: 'read-demo', input: { pageId: 7 } }],
      ].map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('')
      const stream = response.body.pipeThrough(new TransformStream({
        start(controller) { controller.enqueue(new TextEncoder().encode(events)) },
      }))
      return new Response(stream, { headers: response.headers })
    }
    const canvas = document.createElement('canvas')
    canvas.width = 480
    canvas.height = 260
    const context = canvas.getContext('2d')!
    context.fillStyle = '#f1f4ed'
    context.fillRect(0, 0, 480, 260)
    context.fillStyle = '#395033'
    context.font = '20px system-ui'
    context.fillText('Example browser page', 32, 54)
    const image = canvas.toDataURL().split(',')[1]
  }, target)

  let captures = 0
  page.on('request', request => {
    if (request.method() === 'GET' && request.url().endsWith('/live-view')) captures++
  })
  await desktop.send('stream')
  await desktop.started('stream')
  const reply = page.getByRole('article', { name: 'Monaw response' }).last()
  const preview = reply.getByRole('button', { name: 'Browser preview' })
  const frame = reply.getByRole('img', { name: 'Read-only browser preview' })
  await expect(preview).toHaveAttribute('aria-expanded', 'false')
  await expect(reply.getByRole('button', { name: 'Pause to take over in Chrome' })).toBeVisible()
  await expect(reply).toContainText('studio.example')
  await expect(reply).not.toContainText('private')
  expect(captures).toBe(0)
  await page.screenshot({ path: testInfo.outputPath('collapsed.png') })
  await preview.click()
  await expect.poll(() => captures).toBeGreaterThan(0)
  await expect(frame).toBeInViewport()
  await page.screenshot({ path: testInfo.outputPath('expanded.png') })
  await preview.press('Escape')
  await expect(frame).toHaveCount(0)
  await expect(preview).toBeFocused()
  await preview.click()
  await expect(frame).toBeVisible()
  expect(captures).toBeGreaterThanOrEqual(2)
  await desktop.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(800, 600))
  await expect.poll(() => page.evaluate(() => window.innerHeight)).toBeLessThanOrEqual(600)
  await expect(preview).toBeInViewport({ ratio: 1 })
  await expect(frame).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: testInfo.outputPath('compact.png') })
  await desktop.signal('stream.release')
  await expect(reply.getByRole('button', { name: 'Browser details' })).toHaveAttribute('aria-expanded', 'false')
  await expect(frame).toHaveCount(0)
  await expect(reply).toContainText('Fixture stream completed.')
  await expect(reply.getByRole('button', { name: 'More reply actions' })).toBeVisible()
})
