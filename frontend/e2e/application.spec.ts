import { test, expect } from './desktop'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, basename, join, resolve } from 'node:path'

async function toolRows(desktop: import('./desktop').Desktop) {
  // Streamed text can arrive before the atomic history commit; wait for terminal UI.
  await expect(desktop.page.getByRole('button', { name: 'Stop response', exact: true })).toHaveCount(0)
  const conversations = (await desktop.api('/api/conversations')).data
  const messages = (await desktop.api(`/api/conversations/${conversations[0].id}/messages`)).data.messages
  return messages.flatMap((message: { tool_calls?: unknown[] }) => message.tool_calls || [])
}

// Exercise the shared catalog through real settings persistence and task snapshots.
test('model labels agree across screens and scheduled selections survive default changes', async ({ desktop }, testInfo) => {
  const { page } = desktop
  const catalog = (await desktop.api('/api/settings/model-options')).data
  const connection = catalog.providers.find((item: { id: string }) => item.id === 'openai')
  const first = connection.models[0]
  const second = connection.models[1]
  const label = `${connection.labels[first]} · ${connection.label}`
  const otherLabel = `${connection.labels[second]} · ${connection.label}`
  const composerModel = page.getByRole('button', { name: 'Model', exact: true })
  await composerModel.click()
  await page.getByRole('option', { name: label, exact: true }).click()
  await expect.poll(async () => (await desktop.api('/api/settings')).data.llm.model_name).toBe(first)
  // Capture the same control at both supported window sizes for layout review.
  await desktop.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(800, 700))
  await composerModel.click()
  await page.screenshot({ path: testInfo.outputPath('model-compact.png') })
  await page.keyboard.press('Escape')
  await desktop.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1200, 800))
  await page.screenshot({ path: testInfo.outputPath('model-expanded.png') })

  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
  await settings.locator('nav').getByRole('button', { name: 'Model', exact: true }).click()
  await expect(settings.getByRole('button', { name: 'Default model', exact: true })).toContainText(label)
  await settings.locator('nav').getByRole('button', { name: 'Activity log', exact: true }).click()
  const deleteData = settings.getByRole('button', { name: 'Delete Data', exact: true })
  await deleteData.click()
  const confirmation = page.getByRole('dialog', { name: 'Delete runtime data?', exact: true })
  await expect(confirmation.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused()
  await confirmation.screenshot({ path: testInfo.outputPath('themed-confirmation.png') })
  await page.keyboard.press('Escape')
  await expect(confirmation).toHaveCount(0)
  await expect(settings).toBeVisible()
  await expect(deleteData).toBeFocused()
  await settings.getByRole('button', { name: 'Close settings', exact: true }).click()

  const lightTheme = page.getByRole('button', { name: 'Switch to light mode', exact: true }).last()
  if (await lightTheme.isVisible()) await lightTheme.click()
  await page.getByRole('button', { name: 'Create scheduled task', exact: true }).click()
  const taskDialog = page.getByRole('dialog', { name: 'New scheduled task' })
  // Exercise the native folder IPC without opening a system picker in the test profile.
  await desktop.app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
  }, desktop.root)
  await taskDialog.getByRole('button', { name: 'Choose scheduled task folder' }).click()
  await expect(taskDialog.getByRole('textbox', { name: 'Workspace', exact: true })).toHaveValue(desktop.root)
  await desktop.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(800, 700))
  await expect(taskDialog.getByRole('button', { name: 'Create task', exact: true })).toBeInViewport()
  const workspaceBox = await taskDialog.getByRole('textbox', { name: 'Workspace', exact: true }).boundingBox()
  const modelBox = await taskDialog.getByRole('button', { name: 'Scheduled task model', exact: true }).boundingBox()
  expect(Math.abs(workspaceBox!.x - modelBox!.x)).toBeLessThan(2)
  await page.screenshot({ path: testInfo.outputPath('schedule-compact.png') })
  await desktop.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1200, 800))
  await page.screenshot({ path: testInfo.outputPath('schedule-expanded.png') })
  await taskDialog.getByRole('textbox', { name: 'Title', exact: true }).fill('Pinned model selection')
  await taskDialog.getByRole('textbox', { name: 'Prompt', exact: true }).fill('[e2e:recover]')
  await taskDialog.getByRole('button', { name: 'Scheduled task model', exact: true }).click()
  await page.getByRole('option', { name: label, exact: true }).click()
  await taskDialog.getByRole('button', { name: 'Create task', exact: true }).click()
  await expect(taskDialog).toHaveCount(0)
  await composerModel.click()
  await page.getByRole('option', { name: otherLabel, exact: true }).click()
  await expect.poll(async () => (await desktop.api('/api/settings')).data.llm.model_name).toBe(second)
  await desktop.close()
  await desktop.start()
  const tasks = (await desktop.api('/api/scheduled-tasks')).data
  const saved = tasks.find((item: { title: string }) => item.title === 'Pinned model selection')
  expect(saved.model_provider ?? saved.modelProvider).toBe('openai')
  expect(saved.model_name ?? saved.modelName).toBe(first)
  expect(saved.workspace_dir ?? saved.workspaceDir).toBe(desktop.root)
  await expect(desktop.page.getByRole('button', { name: 'Model', exact: true })).toContainText(otherLabel)
  expect(desktop.errors).toEqual([])
})

test('typing resumes after saving a model API key and closing settings', async ({ desktop }, testInfo) => {
  const { page } = desktop
  await desktop.send('recover')
  await expect(page.getByText('Fixture recover completed.', { exact: false }).last()).toBeVisible()
  for (const theme of ['dark', 'light']) {
    const toggle = page.getByRole('button', { name: `Switch to ${theme} mode`, exact: true }).last()
    if (await toggle.isVisible()) await toggle.click()
    await page.screenshot({ path: testInfo.outputPath(`chat-${theme}.png`) })
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const preview = page.getByRole('dialog', { name: 'Settings', exact: true })
    await expect(preview.getByRole('button', { name: 'Close settings', exact: true })).toBeVisible()
    await preview.screenshot({ path: testInfo.outputPath(`settings-${theme}.png`) })
    await preview.locator('nav').getByRole('button', { name: 'Connections', exact: true }).click()
    await preview.screenshot({ path: testInfo.outputPath(`connections-${theme}.png`) })
    await preview.getByRole('button', { name: 'Close settings', exact: true }).click()
  }
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  await composer.fill('Draft before settings')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
  await settings.getByRole('button', { name: /Connections/ }).click()
  await settings.getByPlaceholder('OpenAI API Key').fill('sk-monaw-e2e-updated-fixture-only')
  // Simulate slow post-save checks and the settings refresh after closing.
  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/diagnostics/**', async (route) => { await pending; await route.fallback() })
  await page.route('**/api/settings', async (route) => {
    if (route.request().method() === 'GET') await pending
    await route.fallback()
  })
  const refresh = page.waitForResponse((response) => response.url().endsWith('/api/settings')
    && response.request().method() === 'GET')
  try {
    await settings.getByRole('button', { name: 'Save changes', exact: true }).click()
    await expect(settings.getByRole('button', { name: 'Saved', exact: true })).toBeDisabled()
    await settings.getByRole('button', { name: 'Close settings', exact: true }).click()
    await expect(settings).toHaveCount(0)
    await expect(composer).toBeFocused()
    await page.keyboard.press('End')
    await page.keyboard.type(' and after settings')
    await expect(composer).toHaveValue('Draft before settings and after settings')
  } finally {
    release()
  }
  // Finishing the refresh must not steal focus or replace the user's draft.
  await refresh
  await expect(composer).toBeFocused()
  await page.keyboard.type(' after refresh')
  await expect(composer).toHaveValue('Draft before settings and after settings after refresh')
  expect(desktop.errors).toEqual([])
})

test('authenticated startup, streamed response, and persistence after reopening', async ({ desktop }, testInfo) => {
  const { page, port } = desktop
  expect((await page.request.get(`http://127.0.0.1:${port}/api/settings`)).status()).toBe(401)
  const windows = await desktop.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
  expect(windows).toBe(1)
  expect(await page.evaluate(() => ({
    require: typeof (window as unknown as { require?: unknown }).require,
    process: typeof (window as unknown as { process?: unknown }).process,
    bridge: window.electronAPI?.isElectron,
  }))).toEqual({ require: 'undefined', process: 'undefined', bridge: true })
  expect(await page.evaluate(async () => new Promise<boolean>((done) => {
    const blocked = 'http://127.0.0.1:1/not-monaw'
    const timer = setTimeout(() => { document.removeEventListener('securitypolicyviolation', handler); done(false) }, 1500)
    function handler(event: SecurityPolicyViolationEvent) {
      if (event.effectiveDirective !== 'connect-src' || event.blockedURI !== blocked) return
      clearTimeout(timer)
      document.removeEventListener('securitypolicyviolation', handler)
      done(true)
    }
    document.addEventListener('securitypolicyviolation', handler)
    void fetch(blocked).catch(() => {})
  }))).toBe(true)
  const response = page.waitForResponse((r) => r.url().endsWith('/api/chat') && r.request().method() === 'POST')
  await desktop.send('stream')
  await desktop.started('stream')
  await expect(page.getByRole('button', { name: 'Stop response', exact: true })).toBeVisible()
  await desktop.signal('stream.release')
  const events = await (await response).text()
  expect((events.match(/event: token\n/g) || []).length).toBeGreaterThan(1)
  expect(events.indexOf('event: token')).toBeLessThan(events.indexOf('event: done'))
  await expect(page.getByText('Fixture stream completed.', { exact: false }).last()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Stop response', exact: true })).toHaveCount(0)
  const conversations = (await desktop.api('/api/conversations')).data
  expect(conversations).toHaveLength(1)
  const workingFolder = conversations[0].workspace_dir
  expect(dirname(workingFolder)).toBe(join(desktop.root, 'workspace'))
  expect(basename(workingFolder)).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  expect(conversations[0].workspace_is_default).toBe(true)
  await expect(page.getByText('Default workspace', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Choose working folder' })).toHaveCount(0)
  const messages = (await desktop.api(`/api/conversations/${conversations[0].id}/messages`)).data.messages
  expect(messages.some((m: { role: string; content: string }) => m.role === 'assistant' && m.content.includes('Fixture stream completed.'))).toBe(true)
  const context = page.getByRole('button', { name: /^Context usage/ })
  await expect(context).toBeVisible()
  const ringBox = await context.boundingBox()
  const sendBox = await page.getByRole('button', { name: 'Send message', exact: true }).boundingBox()
  expect(Math.abs(ringBox!.height - sendBox!.height)).toBeLessThan(1)
  await context.click()
  await expect(context).toHaveAttribute('aria-expanded', 'true')
  await context.click()
  for (const theme of ['light', 'dark']) {
    const toggle = page.getByRole('button', { name: `Switch to ${theme} mode`, exact: true }).last()
    if (await toggle.isVisible()) await toggle.click()
    await page.screenshot({ path: testInfo.outputPath(`chat-controls-${theme}.png`) })
  }
  await desktop.close()
  await desktop.start()
  await desktop.page.getByText('[e2e:stream]', { exact: true }).last().click()
  await expect(desktop.page.getByText('Fixture stream completed.', { exact: false }).last()).toBeVisible()
  await expect(desktop.page.getByRole('button', { name: 'Choose working folder' })).toHaveCount(0)
  await expect(desktop.page.getByText('Default workspace', { exact: true })).toHaveCount(0)
  expect((await desktop.api('/api/conversations')).data[0].workspace_dir).toBe(workingFolder)
  expect(desktop.errors).toEqual([])
})

test('approved file action runs once through the real execution gate', async ({ desktop }) => {
  await desktop.send('allow')
  await expect(desktop.page.getByRole('button', { name: 'Approve', exact: true })).toBeVisible()
  expect(await readFile(join(desktop.root, 'workspace', 'allow.txt'), 'utf8').catch(() => null)).toBeNull()
  await desktop.page.getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(desktop.page.getByText('Fixture allow completed.', { exact: false }).last()).toBeVisible()
  expect(await readFile(join(desktop.root, 'workspace', 'allow.txt'), 'utf8')).toBe('one change\n')
  const rows = await toolRows(desktop)
  expect(rows.filter((row: { tool_name: string; status: string }) => row.tool_name === 'fs_append' && row.status === 'complete')).toHaveLength(1)
})

test('consequential approval displays exact scope and dispatches once through the real gate', async ({ desktop }) => {
  await desktop.send('exact-action')
  const approve = desktop.page.getByRole('button', { name: 'Approve once', exact: true })
  await expect(approve).toBeVisible()
  await expect(desktop.page.getByText('https://fixture.example', { exact: true })).toBeVisible()
  await expect(desktop.page.getByRole('list', { name: 'Selected files' })).toContainText('report.pdf')
  const pending = (await desktop.api('/api/approvals/pending')).data
  expect(pending).toHaveLength(1)
  expect(pending[0].action_descriptor).toMatchObject({ human_only: true, action_kind: 'upload', data_scope: { file_count: 1 } })
  expect(pending[0].payload).toEqual({})
  const dispatched = async () => (await readFile(join(desktop.root, 'control', 'events.jsonl'), 'utf8'))
    .split('\n').filter((line) => line.includes('exact_action_dispatched')).length
  expect(await dispatched()).toBe(0)
  const decision = desktop.page.waitForResponse((response) => response.url().endsWith(`/approvals/${pending[0].id}/approve`))
  await approve.click()
  const response = await decision
  expect(response.status(), await response.text()).toBe(200)
  await expect(desktop.page.getByText('Fixture exact-action completed.', { exact: false }).last()).toBeVisible()
  expect(await dispatched()).toBe(1)
  expect((await desktop.api(`/api/approvals/${pending[0].id}/approve`, {})).status).not.toBe(200)
  expect(await dispatched()).toBe(1)
  expect(desktop.errors).toEqual([])
})

test('rejected file action is visible and leaves the disposable file unchanged', async ({ desktop }) => {
  const target = join(desktop.root, 'workspace', 'deny.txt')
  await writeFile(target, 'original\n')
  await desktop.send('deny')
  await desktop.page.getByRole('button', { name: 'Reject', exact: true }).click()
  await expect(desktop.page.getByText('Rejected', { exact: true })).toBeVisible()
  await expect(desktop.page.getByText('Fixture deny completed.', { exact: false }).last()).toBeVisible()
  await expect(desktop.page.getByText(/could not be saved/)).toHaveCount(0)
  expect(await readFile(target, 'utf8')).toBe('original\n')
  const rows = await toolRows(desktop)
  expect(rows.some((row: { tool_name: string; status: string }) => row.tool_name === 'fs_append' && row.status !== 'complete')).toBe(true)
})

test('starting a new chat leaves the running turn to finish in the background', async ({ desktop }) => {
  await desktop.send('stream')
  await desktop.started('stream')
  await desktop.page.locator('button[aria-label="New chat"][tabindex="0"]').click()
  await expect(desktop.page.getByRole('textbox', { name: 'Message', exact: true })).toBeEnabled()
  await desktop.signal('stream.release')
  await expect.poll(async () => {
    const conversations = (await desktop.api('/api/conversations')).data
    if (!conversations.length) return ''
    const messages = (await desktop.api(`/api/conversations/${conversations[0].id}/messages`)).data.messages
    return messages.at(-1)?.content ?? ''
  }, { timeout: 30_000 }).toContain('Fixture stream completed.')
  await desktop.page.getByText('[e2e:stream]', { exact: true }).last().click()
  await expect(desktop.page.getByText('Fixture stream completed.', { exact: false }).last()).toBeVisible()
})

test('a finished file opens from the reply, also after a restart', async ({ desktop }) => {
  const file = join(desktop.root, 'workspace', 'Trip plan.md')
  await writeFile(file, '# Trip plan')
  // Record what would open; no other app starts during the test.
  const opened = async (action: () => Promise<void>) => {
    await desktop.app.evaluate(({ shell }) => {
      const target = shell as typeof shell & { opened: string[] }
      target.opened = []
      target.openPath = async (path) => { target.opened.push(path); return '' }
    })
    await action()
    await expect.poll(() => desktop.app.evaluate(({ shell }) => (shell as typeof shell & { opened: string[] }).opened.length)).toBe(1)
    return desktop.app.evaluate(({ shell }) => (shell as typeof shell & { opened: string[] }).opened[0])
  }
  const card = () => desktop.page.getByRole('button', { name: 'Open Trip plan.md' })
  await desktop.send('deliver')
  await expect(card()).toBeVisible()
  expect(resolve(await opened(() => card().click()))).toBe(resolve(file))
  expect(resolve(await opened(() => desktop.page.getByRole('link', { name: 'Trip plan.md' }).click()))).toBe(resolve(file))

  await desktop.close()
  await desktop.start()
  await desktop.page.getByText('[e2e:deliver]').first().click()
  await expect(card()).toBeVisible()
  expect(resolve(await opened(() => card().click()))).toBe(resolve(file))

  await rm(file)
  await card().click()
  await expect(desktop.page.getByRole('alert')).toContainText('The file was moved, renamed or deleted.')
})

test('stop retains a completed sibling and cancels unfinished parallel work', async ({ desktop }) => {
  await desktop.send('parallel')
  await desktop.started('parallel')
  // The step at work is named while the reply runs, before any result is saved.
  await expect(desktop.page.getByRole('button', { name: /Using e2e barrier.*2 tool calls/ })).toBeVisible()
  await desktop.page.getByRole('button', { name: 'Stop response', exact: true }).click()
  await expect(desktop.page.getByRole('button', { name: 'Stop response', exact: true })).toHaveCount(0)
  await expect.poll(async () => {
    const rows = await toolRows(desktop)
    return rows.map((row: { tool_name: string; status: string }) => `${row.tool_name}:${row.status}`).sort()
  }).toEqual(['e2e_barrier:cancelled', 'fs_read:complete'])
  const rows = await toolRows(desktop)
  expect(rows.find((row: { tool_name: string }) => row.tool_name === 'fs_read').output).toContain('Completed sibling evidence')
})

test('schedule created in the UI stays disabled after active completion and application restart', async ({ desktop }) => {
  const title = 'Disposable recurring task'
  await desktop.page.getByRole('button', { name: 'Create scheduled task', exact: true }).click()
  const dialog = desktop.page.getByRole('dialog', { name: 'New scheduled task' })
  await dialog.getByRole('textbox', { name: 'Title', exact: true }).fill(title)
  await dialog.getByRole('textbox', { name: 'Prompt', exact: true }).fill('[e2e:schedule]')
  await dialog.getByRole('button', { name: 'Every so often', exact: true }).click()
  await dialog.getByRole('spinbutton', { name: 'Interval value' }).fill('1')
  await dialog.getByRole('button', { name: 'Create task', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  const task = (await desktop.api('/api/scheduled-tasks')).data[0]
  await desktop.page.getByRole('button', { name: `Scheduled task actions for ${title}` }).click()
  await desktop.page.getByRole('menuitem', { name: 'Run now', exact: true }).click()
  await desktop.started('schedule')
  await desktop.page.getByRole('button', { name: `Scheduled task actions for ${title}` }).click()
  await desktop.page.getByRole('menuitem', { name: 'Disable', exact: true }).click()
  await expect.poll(async () => (await desktop.api('/api/scheduled-tasks')).data[0].enabled).toBe(false)
  await desktop.signal('schedule.release')
  await expect.poll(async () => (await desktop.api(`/api/scheduled-tasks/${task.id}/runs`)).data[0]?.status).toBe('succeeded')
  await expect(desktop.page.getByText('Fixture schedule completed.', { exact: false }).last()).toBeVisible()
  await desktop.close()
  await writeFile(join(desktop.root, 'control', 'clock-offset'), '180')
  await desktop.start()
  const ticks = Number(await readFile(join(desktop.root, 'control', 'scheduler-ticks'), 'utf8'))
  await expect.poll(async () => Number(await readFile(join(desktop.root, 'control', 'scheduler-ticks'), 'utf8'))).toBeGreaterThan(ticks + 2)
  const saved = (await desktop.api('/api/scheduled-tasks')).data[0]
  expect(saved.enabled).toBe(false)
  expect(saved.nextRunAt).toBe('')
  expect((await desktop.api(`/api/scheduled-tasks/${task.id}/runs`)).data).toHaveLength(1)
  expect((await desktop.events()).filter((event) => event.kind === 'model' && event.scenario === 'schedule')).toHaveLength(1)
})

test('a lost run-now response reconciles in the UI without accepting a second run', async ({ desktop }) => {
  const title = 'Lost response task'
  const created = await desktop.api('/api/scheduled-tasks', {
    title, prompt: '[e2e:schedule]', scheduleKind: 'interval', intervalSeconds: 3600, timezone: 'UTC',
  })
  expect(created.status).toBe(200)
  const task = created.data
  let posts = 0
  await desktop.page.route(`**/api/scheduled-tasks/${task.id}/run`, async (route) => {
    posts++
    const accepted = await route.fetch()
    expect(accepted.status()).toBe(200)
    await route.abort('failed')
  })
  await desktop.page.getByRole('button', { name: `Scheduled task actions for ${title}` }).click()
  await desktop.page.getByRole('menuitem', { name: 'Run now', exact: true }).click()
  await desktop.started('schedule')
  await desktop.page.getByRole('button', { name: 'Check run', exact: true }).click()
  await expect(desktop.page.getByRole('button', { name: 'Check run', exact: true })).toHaveCount(0)
  expect(posts).toBe(1)
  const runs = (await desktop.api(`/api/scheduled-tasks/${task.id}/runs`)).data
  expect(runs).toHaveLength(1)
  const conversations = (await desktop.api('/api/conversations')).data
  expect(conversations).toHaveLength(1)
  expect(runs[0].conversationId).toBe(conversations[0].id)
  await desktop.signal('schedule.release')
  await expect.poll(async () => (await desktop.api(`/api/scheduled-tasks/${task.id}/runs`)).data[0]?.status).toBe('succeeded')
  await expect(desktop.page.getByText('Fixture schedule completed.', { exact: false }).last()).toBeVisible()
  expect((await desktop.events()).filter((event) => event.kind === 'model' && event.scenario === 'schedule')).toHaveLength(1)
})

test('backend interruption is visible and recovery does not repeat a completed file action', async ({ desktop }) => {
  expect((await desktop.api('/api/settings', { permissions: { mode: 'full_access' } }, 'PUT')).status).toBe(200)
  await desktop.send('interrupt')
  await desktop.started('interrupt')
  const target = join(desktop.root, 'workspace', 'interrupt.txt')
  expect(await readFile(target, 'utf8')).toBe('one change\n')
  await desktop.signal('restart.request')
  await expect(desktop.page.getByText('Stopped with an error', { exact: true })).toBeVisible()
  await expect.poll(async () => desktop.api('/api/settings').then((r) => r.status, () => 0)).toBe(200)
  // The finished file change is verified, so the run can continue; a typed message is still sent instead.
  await expect(desktop.page.getByRole('button', { name: 'Continue execution', exact: true })).toBeVisible()
  await desktop.send('recover')
  await expect(desktop.page.getByText('Fixture recover completed.', { exact: false }).last()).toBeVisible()
  expect(await readFile(target, 'utf8')).toBe('one change\n')
  const events = await desktop.events()
  expect(events.filter((event) => event.kind === 'restart')).toHaveLength(1)
  expect(events.filter((event) => event.kind === 'model' && event.scenario === 'interrupt')).toHaveLength(2)
})

test('a page Monaw made is looked at, fixed and looked at again before the reply finishes', async ({ desktop }, testInfo) => {
  await desktop.send('web-page')
  const approve = desktop.page.getByRole('button', { name: 'Approve', exact: true })
  await approve.click()
  await expect(approve).toHaveCount(0)
  await approve.click({ timeout: 45_000 })
  await expect(desktop.page.getByText('Looked at the page 2 times.')).toBeVisible({ timeout: 45_000 })
  await expect(desktop.page.getByText(/^Paused:/)).toHaveCount(0)
  const rows = await toolRows(desktop)
  const patch = rows.find((row: { tool_name: string }) => row.tool_name === 'fs_patch')
  expect(JSON.parse(patch.output)).toMatchObject({ status: 'ok', verification_result: 'completed' })
  const preview = rows.find((row: { tool_name: string }) => row.tool_name === 'preview_file')
  // This PC may have neither Chrome nor Edge; the reply then still finishes.
  if (!preview.output.includes('browser_not_found')) {
    expect(preview.output).toContain('On a phone the page is')
    const sent = (await desktop.events()).filter((event) => event.kind === 'pictures_sent').at(-1)
    const look = [[1280, 800], [390, expect.any(Number)]]
    expect(sent?.sizes).toEqual([...look, ...look])
  }
  await desktop.page.getByRole('button', { name: /tool calls?$/ }).click()
  await expect(desktop.page.getByRole('button', { name: /^Looked at .*index\.html/ })).toHaveCount(2)
  await expect(desktop.page.getByRole('button', { name: /^Wrote file .*index\.html/ })).toBeVisible()
  await desktop.page.getByRole('button', { name: /^Edited .*index\.html/ }).click()
  await expect(desktop.page.getByText('Changed 1 place in the file and checked.')).toBeVisible()
  await expect(desktop.page.getByText('verification_result')).toBeHidden()
  for (const theme of ['dark', 'light']) {
    const toggle = desktop.page.getByRole('button', { name: `Switch to ${theme} mode`, exact: true }).last()
    if (await toggle.isVisible()) await toggle.click()
    await desktop.page.screenshot({ path: testInfo.outputPath(`tool-names-${theme}.png`) })
  }
})
