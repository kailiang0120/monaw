import type { Page } from '@playwright/test'
import { expect, test } from './desktop'

async function screenshotThemes(page: Page, name: string) {
  const scheme = page.locator('meta[name="color-scheme"]')
  const before = await scheme.getAttribute('content')
  for (const theme of ['light', 'dark', before!]) {
    await scheme.evaluate((element, value) => element.setAttribute('content', value), theme)
    if (theme !== before || theme === 'dark') await page.screenshot({ path: `test-results/companion-ui/${name}-${theme}.png`, animations: 'disabled' })
  }
}

test('companion shares a reviewed snapshot, persists chat, hands off and closes without quitting', async ({ desktop }, testInfo) => {
  const { app, page } = desktop
  try {
    // Synthetic desktop content: this test never captures the operator's screen. On Windows the
    // backend takes the picture, and the Python fixture draws it instead.
    const captures = async () => process.platform === 'win32'
      ? (await desktop.events()).filter(event => event.kind === 'screen_capture').length
      : app.evaluate(({ desktopCapturer }) => (desktopCapturer as typeof desktopCapturer & { count: number }).count)
    await app.evaluate(({ desktopCapturer, screen, nativeImage }) => {
      const capture = desktopCapturer as typeof desktopCapturer & { count: number }
      capture.count = 0
      desktopCapturer.getSources = async () => {
        capture.count++
        return [{ id: 'screen:0:0', name: 'Test screen', display_id: String(screen.getAllDisplays()[0].id),
          thumbnail: nativeImage.createFromBitmap(Buffer.alloc(64, 180), { width: 4, height: 4 }), appIcon: nativeImage.createEmpty() }]
      }
    })
    const created = app.waitForEvent('window')
    await page.getByRole('button', { name: 'Open mascot companion' }).click()
    const companion = await created
    companion.on('pageerror', error => desktop.errors.push(error.message))
    await expect(companion.getByRole('button', { name: 'Talk to Monaw' })).toBeVisible()
    expect(await companion.evaluate(() => window.electronAPI?.isCompanion)).toBe(true)
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(2)
    expect(await captures()).toBe(0)
    await companion.getByRole('button', { name: 'Talk to Monaw' }).click()
    await expect(companion.getByRole('textbox', { name: 'Message Monaw' })).toBeVisible()
    await companion.screenshot({ path: testInfo.outputPath('companion-welcome.png') })
    await companion.getByRole('button', { name: 'Help with this screen' }).click()
    await expect(companion.getByText(/in the cloud \(OpenAI/)).toBeVisible()
    await screenshotThemes(companion, 'picker')
    await companion.getByRole('button', { name: 'Take snapshot' }).click()
    await expect(companion.getByAltText('Screen snapshot to review before sending')).toBeVisible()
    await companion.getByRole('button', { name: 'Review snapshot at full size' }).click()
    await expect(companion.getByRole('dialog', { name: 'Review screen snapshot' })).toBeVisible()
    await companion.getByRole('button', { name: 'Back to message' }).click()
    await companion.getByRole('textbox', { name: 'Message Monaw' }).fill('[e2e:recover] Explain this screen')
    if (process.platform === 'win32') await expect(companion.getByText(/1 private window is hidden/)).toBeVisible()
    await expect(companion.getByRole('checkbox', { name: /Let Monaw use tools/ })).not.toBeChecked()
    await expect(companion.getByText(/Whole screen, sent at/)).toBeVisible()
    await screenshotThemes(companion, 'review')
    await companion.getByRole('button', { name: 'Send message' }).click()
    // The fixture answers this way only when it is offered no tools.
    await expect(companion.getByText('Fixture auxiliary response')).toBeVisible()
    await expect(companion.getByText(/Answered from the screenshot only/)).toBeVisible()
    // The same picture again, this time with tools allowed for the request.
    await companion.getByRole('button', { name: 'Share the last snapshot again' }).click()
    // Only a part of it: that part keeps its own pixels instead of being made smaller.
    await companion.getByRole('button', { name: 'Choose an area' }).click()
    const review = companion.getByRole('dialog', { name: 'Review screen snapshot' })
    await review.getByRole('button', { name: 'Choose an area' }).click()
    const surface = (await review.getByRole('group', { name: 'Area to share' }).boundingBox())!
    await companion.mouse.move(surface.x + surface.width * 0.1, surface.y + surface.height * 0.1)
    await companion.mouse.down()
    await companion.mouse.move(surface.x + surface.width * 0.4, surface.y + surface.height * 0.4, { steps: 4 })
    await companion.mouse.up()
    await screenshotThemes(companion, 'area')
    await review.getByRole('button', { name: 'Use this area' }).click()
    await review.getByRole('button', { name: 'Back to message' }).click()
    await expect(companion.getByText(/Part of the screen, sent at \d+ × \d+/)).toBeVisible()
    await companion.getByRole('checkbox', { name: /Let Monaw use tools/ }).check()
    await companion.getByRole('textbox', { name: 'Message Monaw' }).fill('[e2e:recover] Look into it')
    await companion.getByRole('button', { name: 'Send message' }).click()
    await expect(companion.getByText('Fixture recover completed.')).toBeVisible()
    await expect(companion.getByRole('textbox', { name: 'Message Monaw' })).toBeEnabled()
    await companion.screenshot({ path: testInfo.outputPath('companion-answer.png') })
    const conversations = (await desktop.api('/api/conversations')).data
    const conversation = conversations.find((item: { title: string }) => item.title.includes('Companion'))
    expect(conversation).toBeTruthy()
    const messages = (await desktop.api(`/api/conversations/${conversation.id}/messages`)).data
    expect(JSON.stringify(messages)).toContain('screen-snapshot.png')
    if (process.platform === 'win32') {
      const events = await desktop.events()
      const [, , width, height] = events.find(event => event.kind === 'screen_capture')!.bounds as number[]
      const sent = events.filter(event => event.kind === 'pictures_sent').map(event => event.sizes as number[][])
      // One picture per message that shared one, and none left over from the message before.
      expect(sent.every(sizes => sizes.length === 1)).toBe(true)
      const [whole, part] = [sent[0][0], sent[sent.length - 1][0]]
      expect(whole[0] * whole[1]).toBeLessThanOrEqual(1024 * 576)
      expect(whole[0] / whole[1]).toBeCloseTo(width / height, 1)
      expect(Math.abs(part[0] - width * 0.3)).toBeLessThan(width * 0.02)
      expect(part[0] * part[1]).toBeLessThanOrEqual(1024 * 576)
    }
    expect(messages.messages[0].content).toBe('[e2e:recover] Explain this screen')
    await companion.getByRole('button', { name: 'Open full Monaw' }).click()
    await expect(page.getByText('Fixture recover completed.', { exact: true })).toBeVisible()
    await companion.getByRole('button', { name: 'Close companion and return to Monaw' }).click()
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('companion=1'))?.isVisible())).toBe(false)
    // Full app stays available; re-entry uses the existing companion and chat.
    await page.getByRole('button', { name: 'Open mascot companion' }).click()
    await expect(companion.getByText('Fixture recover completed.')).toBeVisible()
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(2)
    expect(await captures()).toBe(1)
    // Stop is a backend command, not merely disconnecting the companion's stream.
    await companion.getByRole('button', { name: 'New companion chat' }).click()
    await companion.getByRole('textbox', { name: 'Message Monaw' }).fill('[e2e:stream]')
    await companion.getByRole('button', { name: 'Send message' }).click()
    await desktop.started('stream')
    await companion.getByRole('button', { name: 'Stop task' }).click()
    await expect(companion.getByRole('textbox', { name: 'Message Monaw' })).toBeEnabled()
    await expect.poll(async () => (await desktop.api('/api/chat/runs')).data.length).toBe(0)
    await desktop.signal('stream.release')

    // Companion tasks use the ordinary approval gate and the same full-window chat.
    await companion.getByRole('button', { name: 'New companion chat' }).click()
    await companion.getByRole('textbox', { name: 'Message Monaw' }).fill('[e2e:exact-action]')
    await companion.getByRole('button', { name: 'Send message' }).click()
    await companion.getByRole('button', { name: 'Continue this task in Monaw' }).click()
    expect((await desktop.events()).filter(event => event.kind === 'exact_action_dispatched')).toHaveLength(0)
    await page.getByRole('button', { name: 'Approve once', exact: true }).click()
    await expect(companion.getByText('Fixture exact-action completed.')).toBeVisible()
    expect((await desktop.events()).filter(event => event.kind === 'exact_action_dispatched')).toHaveLength(1)
    expect(desktop.errors).toEqual([])
  } finally {
    // A failed assertion must not leave an interactive approval blocking shutdown.
    const runs = (await desktop.api('/api/chat/runs')).data
    for (const run of runs) await desktop.api('/api/chat/stop', { run_id: run.run_id })
  }
})

test('closing the mascot returns to the main window as it was, and only Quit stops Monaw', async ({ desktop }) => {
  const { app, page } = desktop
  const windows = () => app.evaluate(({ BrowserWindow }) => {
    const all = BrowserWindow.getAllWindows()
    const describe = (mascot: boolean) => {
      const w = all.find(item => item.webContents.getURL().includes('companion=1') === mascot)
      return w && { visible: w.isVisible(), minimized: w.isMinimized(), maximized: w.isMaximized(), fullScreen: w.isFullScreen(), bounds: w.getBounds() }
    }
    return { count: all.length, main: describe(false), mascot: describe(true) }
  })
  const actOnMain = (action: 'maximize' | 'unmaximize' | 'enterFullScreen' | 'leaveFullScreen' | 'minimize' | 'close') =>
    app.evaluate(({ BrowserWindow }, action) => {
      const w = BrowserWindow.getAllWindows().find(item => !item.webContents.getURL().includes('companion=1'))!
      if (action === 'enterFullScreen' || action === 'leaveFullScreen') w.setFullScreen(action === 'enterFullScreen')
      else w[action]()
    }, action)
  const enter = () => page.getByRole('button', { name: 'Open mascot companion' }).click()

  // An existing conversation and an unsent draft must survive every round trip.
  await desktop.send('recover')
  await expect(page.getByText('Fixture recover completed.', { exact: true })).toBeVisible()
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  await expect(composer).toBeEnabled()
  await composer.fill('Unsent main draft')

  const created = app.waitForEvent('window')
  await enter()
  const companion = await created
  companion.on('pageerror', error => desktop.errors.push(error.message))
  const closeButton = companion.getByRole('button', { name: 'Close companion and return to Monaw' })
  const osClose = () => app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find(item => item.webContents.getURL().includes('companion=1'))!.close()
  })
  const expectReturned = async (before: Awaited<ReturnType<typeof windows>>['main']) => {
    await expect.poll(async () => (await windows()).main).toEqual(before)
    const after = await windows()
    expect(after.mascot?.visible).toBe(false)
    expect(after.count).toBe(2)
    await expect(composer).toHaveValue('Unsent main draft')
    await expect(page.getByText('Fixture recover completed.', { exact: true })).toBeVisible()
    expect((await desktop.api('/api/settings')).status).toBe(200)
  }
  await expect.poll(async () => (await windows()).main?.visible).toBe(false)
  await screenshotThemes(companion, 'mascot')

  // Dragging the mascot moves its window and does not open the chat. The test sets the cursor position itself.
  const start = (await windows()).mascot!.bounds
  const cursor = (x: number, y: number) => app.evaluate(({ screen }, point) => { screen.getCursorScreenPoint = () => point }, { x, y })
  // It starts in the outer corner, because every part of the mascot must take hold.
  await cursor(start.x + 13, start.y + 35)
  await companion.mouse.move(13, 35)
  await companion.mouse.down()
  await cursor(start.x - 187, start.y - 65)
  await companion.mouse.move(33, 45, { steps: 3 })
  await companion.mouse.up()
  await expect.poll(async () => (await windows()).mascot?.bounds).toEqual({ ...start, x: start.x - 200, y: start.y - 100 })
  await expect(companion.getByRole('button', { name: 'Talk to Monaw' })).toBeVisible()

  await closeButton.click()
  await expect.poll(async () => (await windows()).main?.visible).toBe(true)

  for (const [prepare, state, reset] of [
    [null, {}, null],
    ['maximize', { maximized: true }, 'unmaximize'],
    ['enterFullScreen', { fullScreen: true }, 'leaveFullScreen'],
  ] as const) {
    if (prepare) await actOnMain(prepare)
    await expect.poll(async () => (await windows()).main).toMatchObject({ visible: true, maximized: false, fullScreen: false, ...state })
    const before = (await windows()).main
    // Mascot button first, then an OS close request such as Alt+F4.
    for (const close of [() => closeButton.click(), osClose]) {
      await enter()
      await expect.poll(async () => { const w = await windows(); return [w.main?.visible, w.mascot?.visible] }).toEqual([false, true])
      await close()
      await expectReturned(before)
    }
    if (reset) await actOnMain(reset)
  }

  // The main window was reopened beside the mascot, then closed to the tray or minimized.
  for (const away of ['close', 'minimize'] as const) {
    await enter()
    await companion.getByRole('button', { name: 'Talk to Monaw' }).click()
    await companion.getByRole('button', { name: 'Open full Monaw' }).click()
    await expect.poll(async () => (await windows()).main?.visible).toBe(true)
    const before = (await windows()).main
    await actOnMain(away)
    await expect.poll(async () => (await windows()).main?.visible).toBe(false)
    await companion.getByRole('button', { name: 'Collapse companion' }).click()
    await closeButton.click()
    await expectReturned(before)
  }

  // Quit while the mascot is open: the fixture requires a clean exit and a stopped backend.
  await enter()
  await expect.poll(async () => (await windows()).mascot?.visible).toBe(true)
  expect(desktop.errors).toEqual([])
  await desktop.close()
})
