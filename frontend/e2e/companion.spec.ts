import { expect, test } from './desktop'

test('companion shares a reviewed snapshot, persists chat, hands off and closes without quitting', async ({ desktop }, testInfo) => {
  const { app, page } = desktop
  try {
    // Synthetic desktop content: this test never captures the operator's screen.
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
    expect(await app.evaluate(({ desktopCapturer }) => (desktopCapturer as typeof desktopCapturer & { count: number }).count)).toBe(0)
    await companion.getByRole('button', { name: 'Talk to Monaw' }).click()
    await expect(companion.getByRole('textbox', { name: 'Message Monaw' })).toBeVisible()
    await companion.screenshot({ path: testInfo.outputPath('companion-welcome.png') })
    await companion.getByRole('button', { name: 'Help with this screen' }).click()
    await companion.getByRole('button', { name: 'Take snapshot' }).click()
    await expect(companion.getByAltText('Screen snapshot to review before sending')).toBeVisible()
    await companion.getByRole('button', { name: 'Review snapshot at full size' }).click()
    await expect(companion.getByRole('dialog', { name: 'Review screen snapshot' })).toBeVisible()
    await companion.getByRole('button', { name: 'Back to message' }).click()
    await companion.getByRole('textbox', { name: 'Message Monaw' }).fill('[e2e:recover] Explain this screen')
    await companion.getByRole('button', { name: 'Send message' }).click()
    await expect(companion.getByText('Fixture recover completed.')).toBeVisible()
    await expect(companion.getByRole('textbox', { name: 'Message Monaw' })).toBeEnabled()
    await companion.screenshot({ path: testInfo.outputPath('companion-answer.png') })
    const conversations = (await desktop.api('/api/conversations')).data
    const conversation = conversations.find((item: { title: string }) => item.title.includes('Companion'))
    expect(conversation).toBeTruthy()
    const messages = (await desktop.api(`/api/conversations/${conversation.id}/messages`)).data
    expect(JSON.stringify(messages)).toContain('screen-snapshot.png')
    await companion.getByRole('button', { name: 'Open full Monaw' }).click()
    await expect(page.getByText('Fixture recover completed.', { exact: true })).toBeVisible()
    await companion.getByRole('button', { name: 'Close companion and return to Monaw' }).click()
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('companion=1'))?.isVisible())).toBe(false)
    // Full app stays available; re-entry uses the existing companion and chat.
    await page.getByRole('button', { name: 'Open mascot companion' }).click()
    await expect(companion.getByText('Fixture recover completed.')).toBeVisible()
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(2)
    expect(await app.evaluate(({ desktopCapturer }) => (desktopCapturer as typeof desktopCapturer & { count: number }).count)).toBe(1)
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
