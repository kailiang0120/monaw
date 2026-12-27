import { expect, test } from './desktop'

test('closing the main window follows the choice in Settings', async ({ desktop }) => {
  const { app, page } = desktop
  const main = () => app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    return window ? { visible: window.isVisible(), minimized: window.isMinimized() } : null
  })
  const osClose = () => app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close() })
  const restore = () => app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].restore() })
  const choose = async (option: string) => {
    await page.getByRole('button', { name: 'When you close the window' }).click()
    await page.getByRole('option', { name: option }).click()
  }

  await page.getByRole('button', { name: 'Settings', exact: true }).first().click()
  await page.getByRole('dialog', { name: 'Settings', exact: true }).locator('nav').getByRole('button', { name: 'Appearance' }).click()
  await expect(page.getByRole('button', { name: 'When you close the window' })).toHaveText(/Automatic/)
  await choose('Minimize')
  await expect(page.getByText(/its tasks keep running/)).toBeVisible()
  await osClose()
  await expect.poll(async () => (await main())?.minimized).toBe(true)
  await restore()
  expect((await desktop.api('/api/settings')).status).toBe(200)

  await choose('Ask every time')
  await osClose()
  const question = page.getByRole('dialog', { name: 'Close Monaw?' })
  await expect(question).toBeVisible()
  await question.getByRole('button', { name: 'Cancel' }).click()
  await expect(question).toBeHidden()
  // An unanswered question must not run out while it is on screen.
  await osClose()
  await expect(question).toBeVisible()
  await page.waitForTimeout(2000)
  expect(await main()).toEqual({ visible: true, minimized: false })
  await question.getByRole('checkbox', { name: 'Remember my choice' }).check()
  const closed = app.waitForEvent('close')
  await question.getByRole('button', { name: 'Quit Monaw' }).click()
  await closed

  // The remembered choice is still there after a restart.
  await desktop.start()
  await page.close().catch(() => {})
  expect(await desktop.page.evaluate(() => window.electronAPI!.getCloseBehavior!())).toBe('quit')
  expect(desktop.errors).toEqual([])
})

test('typing / lists skills and @ lists the files of the working folder', async ({ desktop }) => {
  const { page } = desktop
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  await composer.fill('/')
  // Only three of Monaw's own skills are offered
  await expect(page.getByRole('option', { name: /\/(browser-use|computer-use|skill-creator)/ })).toHaveCount(3)
  await expect(page.getByRole('option', { name: /\/(core|exec|filesystem|mcp-bridge|memory|scheduling|web-search)/ })).toHaveCount(0)
  await composer.fill('/brow')
  await page.getByRole('option', { name: /Browser use/ }).click()
  await expect(page.getByRole('button', { name: 'Remove Browser use skill' })).toBeVisible()
  // Also inside a message, without touching the rest of it
  await composer.pressSequentially('check this page /skill')
  await page.getByRole('option', { name: /\/skill-creator/ }).click()
  await expect(page.getByRole('button', { name: 'Remove Skill creator skill' })).toBeVisible()
  await expect(composer).toHaveValue('check this page ')
  for (let index = 0; index < 'this page '.length; index++) await composer.press('ArrowLeft')
  await composer.pressSequentially('@')
  await expect(page.getByRole('listbox', { name: 'Project files' })).toBeVisible()
  await composer.fill('')
  await composer.pressSequentially('[e2e:recover] look at @')
  const files = page.getByRole('listbox', { name: 'Project files' })
  await expect(files).toBeVisible()
  await composer.press('Escape')
  await expect(files).toBeHidden()
  await expect(composer).toHaveValue('[e2e:recover] look at @')
  expect(desktop.errors).toEqual([])
})

test('an API key saved seconds after the first start survives quitting at once', async ({ desktop }) => {
  // Chromium writes the encryption key to disk about ten seconds after it is made.
  await desktop.page.evaluate(() => window.electronAPI!.setCredential('google', 'e2e-first-start-key'))
  await desktop.close()
  await desktop.start()
  await desktop.page.evaluate(() => window.electronAPI!.applyStoredCredentials())
  expect((await desktop.api('/api/runs')).status).not.toBe(403)
  expect(desktop.mainOutput).not.toMatch(/decrypt/)
})
