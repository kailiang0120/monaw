import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Locator } from '@playwright/test'
import { test, expect, type Desktop } from './desktop'

const KEY = 'local-e2e-fixture-key'
type ChatRequest = { model: string; stream?: boolean; tools?: { function: { name: string } }[]; messages: { role: string; content: unknown }[] }

/** A loopback server that answers like Ollama, so the production adapter runs end to end. */
class FakeOllama {
  chats: ChatRequest[] = []
  disconnects = 0
  readPath = ''
  slow = false
  authorization = new Set<string>()
  private server?: Server
  port = 0

  /** The key it requires, the models it lists, and the context each is loaded with. */
  constructor(private key = '', private models = ['agent:8b', 'plain:1b'], private context = 65_536) {}

  async listen() {
    this.server = createServer((request, response) => { void this.handle(request, response) })
    await new Promise<void>((done) => this.server!.listen(this.port, '127.0.0.1', done))
    this.port = (this.server.address() as AddressInfo).port
  }

  async close() {
    const server = this.server
    this.server = undefined
    if (!server) return
    server.closeAllConnections()
    await new Promise<void>((done) => server.close(() => done()))
  }

  private async handle(request: IncomingMessage, response: ServerResponse) {
    let text = ''
    for await (const chunk of request) text += chunk
    const body = text ? JSON.parse(text) : {}
    const json = (status: number, value: unknown) => {
      response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
    }
    const path = request.url!
    const { models } = this
    this.authorization.add(request.headers.authorization ?? '')
    if (this.key && request.headers.authorization !== `Bearer ${this.key}`) return json(401, { error: { message: 'unauthorized' } })
    if (path === '/v1/models') return json(200, { object: 'list', data: models.map((id) => ({ id, object: 'model' })) })
    if (path === '/api/version') return json(200, { version: '0.12.0' })
    if (path === '/api/ps') return json(200, { models: models.map((name) => ({ name, model: name, context_length: this.context })) })
    if (path === '/api/show') {
      return json(200, {
        capabilities: body.model !== 'plain:1b' ? ['completion', 'tools', 'thinking'] : ['completion'],
        model_info: { 'fixture.context_length': 131_072 },
      })
    }
    if (path !== '/v1/chat/completions') return json(404, { error: 'not found' })
    this.chats.push(body)
    await this.chat(body, response)
  }

  private async chat(body: ChatRequest, response: ServerResponse) {
    response.on('close', () => { if (!response.writableEnded) this.disconnects += 1 })
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const send = (delta: unknown, finish_reason: string | null = null) => response.write(`data: ${JSON.stringify({
      id: 'fixture', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`)
    const end = (reason: string) => { send({}, reason); response.end('data: [DONE]\n\n') }
    const last = body.messages.at(-1)!
    const prompt = JSON.stringify(body.messages.filter((message) => message.role === 'user').at(-1)?.content)
    if (this.slow || prompt.includes('[local:long]')) {
      for (let index = 0; index < 600 && !response.destroyed; index += 1) {
        send({ content: `word${index} ` })
        await new Promise((done) => setTimeout(done, 50))
      }
      return end('stop')
    }
    if (prompt.includes('[local:read]') && last.role !== 'tool') {
      send({ reasoning: 'PRIVATE-REASONING' })
      const call = (fields: object) => send({ tool_calls: [{ index: 0, ...fields }] })
      const input = JSON.stringify({ path: this.readPath })
      call({ id: 'call-1', type: 'function', function: { name: 'fs_read', arguments: input.slice(0, 5) } })
      call({ function: { arguments: input.slice(5) } })
      return end('tool_calls')
    }
    if (last.role === 'tool') {
      for (const piece of ['The file says: ', String(last.content).includes('Completed sibling evidence') ? 'evidence found.' : 'evidence missing.']) send({ content: piece })
      return end('stop')
    }
    for (const piece of ['Plain ', 'local ', 'answer.']) send({ content: piece })
    end('stop')
  }
}

async function ask(desktop: Desktop, text: string) {
  await desktop.page.getByRole('textbox', { name: 'Message', exact: true }).fill(text)
  await desktop.page.getByRole('button', { name: 'Send message', exact: true }).click()
}

async function settled(desktop: Desktop) {
  await expect(desktop.page.getByRole('button', { name: 'Stop response', exact: true })).toHaveCount(0)
}

async function latestAnswer(desktop: Desktop): Promise<string> {
  const [conversation] = (await desktop.api('/api/conversations')).data
  const { messages } = (await desktop.api(`/api/conversations/${conversation.id}/messages`)).data
  return messages.filter((message: { role: string }) => message.role === 'assistant').at(-1)?.content ?? ''
}

async function openConnections(desktop: Desktop) {
  await desktop.page.getByRole('button', { name: 'Settings', exact: true }).click()
  const settings = desktop.page.getByRole('dialog', { name: 'Settings', exact: true })
  await settings.locator('nav').getByRole('button', { name: 'Connections', exact: true }).click()
  return settings
}

async function saveSettings(settings: Locator) {
  await settings.getByRole('button', { name: /^Save/ }).click()
  await expect(settings.getByText('Settings saved.', { exact: true })).toBeVisible()
}

test('local models from two services run full and essential tools, stop, survive a restart, and never fall back to the cloud', async ({ desktop }, testInfo) => {
  const ollama = new FakeOllama(KEY)
  const studio = new FakeOllama('', ['small:4b'], 12_288)
  ollama.readPath = studio.readPath = join(desktop.root, 'workspace', 'read.txt')
  await ollama.listen()
  await studio.listen()
  const llm = async () => (await desktop.api('/api/settings')).data.llm
  try {
    const { page } = desktop
    const settings = await openConnections(desktop)
    await settings.getByRole('button', { name: 'Add Ollama', exact: true }).click()
    await settings.getByRole('textbox', { name: 'Server address', exact: true }).fill(`127.0.0.1:${ollama.port}`)
    await settings.getByRole('button', { name: 'Test connection', exact: true }).click()
    await expect(settings.getByRole('alert')).toContainText('key')
    await settings.getByLabel('API key (optional)', { exact: true }).fill(KEY)
    await settings.getByRole('button', { name: 'Test connection', exact: true }).click()
    await expect(settings.getByText('Connected to Ollama', { exact: true })).toBeVisible()
    await settings.getByRole('button', { name: 'Add agent:8b', exact: true }).click()
    await settings.getByRole('button', { name: 'Add plain:1b', exact: true }).click()
    // Cancelling a test stops the work on the user's server, not only the wait in Monaw.
    ollama.slow = true
    await settings.getByRole('button', { name: 'Test agent:8b', exact: true }).click()
    await expect.poll(() => ollama.chats.length).toBe(1)
    await settings.getByRole('button', { name: 'Cancel test', exact: true }).click()
    await expect.poll(() => ollama.disconnects).toBe(1)
    ollama.slow = false
    await settings.getByRole('button', { name: 'Test agent:8b', exact: true }).click()
    // The fixture answers without calling the check tool, which the test must report.
    await expect(settings.getByText(/its tool call did not work/)).toBeVisible()
    await settings.getByRole('button', { name: 'Make default: agent:8b', exact: true }).click()

    await settings.getByRole('button', { name: 'Add LM Studio', exact: true }).click()
    await settings.getByRole('textbox', { name: 'Server address', exact: true }).fill(`127.0.0.1:${studio.port}`)
    await settings.getByRole('button', { name: 'Test connection', exact: true }).click()
    await settings.getByRole('button', { name: 'Add small:4b', exact: true }).click()
    // 12,288 tokens are too few for the full tools; the user, not Monaw, chooses the smaller set.
    await settings.getByRole('button', { name: 'Use Essential tools', exact: true }).click()
    await expect(settings.getByRole('region', { name: 'small:4b' })).toContainText('Works as essential tools')
    await settings.getByRole('region', { name: 'small:4b' }).scrollIntoViewIfNeeded()
    await settings.screenshot({ path: testInfo.outputPath('service-editor.png') })
    await saveSettings(settings)
    const saved = await llm()
    const [first, second] = saved.local_services
    expect([first.name, second.name]).toEqual(['Ollama', 'LM Studio'])
    expect([saved.provider, saved.model_name]).toEqual([`local:${first.id}`, 'agent:8b'])
    await expect.poll(async () => (await desktop.api('/api/settings')).data.api_keys.local_services).toEqual([first.id])
    await settings.getByRole('button', { name: 'Close settings', exact: true }).click()
    // The key reaches neither the settings file nor the log, and no service but its own.
    expect(await readFile(join(desktop.root, 'runtime', 'settings.json'), 'utf8')).not.toContain(KEY)
    expect(await readFile(join(desktop.root, 'runtime', 'backend.log'), 'utf8').catch(() => '')).not.toContain(KEY)

    const model = page.getByRole('button', { name: 'Model', exact: true })
    await expect(model).toContainText('agent:8b · Ollama')
    await ask(desktop, '[local:read] What does read.txt say?')
    await expect(page.getByText('The file says: evidence found.', { exact: false }).last()).toBeVisible()
    await settled(desktop)
    expect(await latestAnswer(desktop)).toBe('The file says: evidence found.')
    expect(ollama.chats.at(-1)!.tools!.length).toBeGreaterThan(20)
    // Private reasoning is not replayed to the model or saved in the answer.
    expect(JSON.stringify(ollama.chats)).not.toContain('PRIVATE-REASONING')

    await ask(desktop, '[local:long] Write a lot')
    await expect(page.getByText('word5', { exact: false }).last()).toBeVisible()
    await page.getByRole('button', { name: 'Stop response', exact: true }).click()
    await settled(desktop)
    await expect.poll(() => ollama.disconnects).toBe(2)

    // The other service, with essential tools, in the same conversation.
    await model.click()
    await expect(page.getByText('Ollama · on this computer', { exact: true })).toBeVisible()
    await expect(page.getByText('LM Studio · on this computer', { exact: true })).toBeVisible()
    await expect(page.getByRole('option', { name: 'agent:8b · Ollama', exact: true })).toBeInViewport()
    await page.screenshot({ path: testInfo.outputPath('model-picker.png') })
    await page.getByRole('option', { name: 'small:4b · LM Studio · essential tools', exact: true }).click()
    await expect.poll(async () => (await llm()).model_name).toBe('small:4b')
    expect((await llm()).local_services).toEqual(saved.local_services)
    await ask(desktop, '[local:read] Read it again')
    await expect.poll(() => studio.chats.at(-1)?.messages.at(-1)?.role).toBe('tool')
    await settled(desktop)
    expect(await latestAnswer(desktop)).toBe('The file says: evidence found.')
    expect(studio.chats.at(-1)!.tools!.map((tool) => tool.function.name)).toEqual(['fs_list', 'fs_search', 'fs_read', 'fs_patch', 'fs_write'])
    expect([...studio.authorization].join()).not.toContain(KEY)
    // Essential tools are the user's choice, not a limit to warn about on every reply.
    await expect(page.getByRole('note')).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('essential-tools.png') })

    await model.click()
    await page.getByRole('option', { name: 'plain:1b · Ollama · chat only', exact: true }).click()
    await expect.poll(async () => (await llm()).model_name).toBe('plain:1b')
    await ask(desktop, 'Hello there')
    await expect(page.getByText('Plain local answer.', { exact: false }).last()).toBeVisible()
    await settled(desktop)
    await expect(page.getByRole('note')).toContainText('Chat only: plain:1b')
    await expect(model).toContainText('plain:1b · Ollama · chat only')
    expect(ollama.chats.at(-1)!.tools).toBeUndefined()

    await desktop.close()
    // Quitting Monaw leaves the user's server running.
    expect((await fetch(`http://127.0.0.1:${ollama.port}/v1/models`, { headers: { Authorization: `Bearer ${KEY}` } })).status).toBe(200)
    await desktop.start()
    const restarted = desktop.page.getByRole('button', { name: 'Model', exact: true })
    await expect(restarted).toContainText('plain:1b · Ollama')
    await expect.poll(async () => (await desktop.api('/api/settings')).data.api_keys.local_services).toEqual([first.id])
    expect((await llm()).local_services).toEqual(saved.local_services)
    // Before the server is asked again, the picker still shows the mode the user chose.
    await restarted.click()
    await expect(desktop.page.getByRole('option', { name: 'small:4b · LM Studio · essential tools', exact: true })).toBeVisible()
    await desktop.page.keyboard.press('Escape')
    // The earlier reply still says that it had no tools.
    await desktop.page.getByText(/What does read\.txt say/).last().click()
    await expect(desktop.page.getByRole('note')).toHaveCount(1)
    await expect(desktop.page.getByRole('note')).toContainText('Chat only: plain:1b')
    await ask(desktop, 'Hello after restart')
    await expect(desktop.page.getByText('Plain local answer.', { exact: false }).last()).toBeVisible()
    await settled(desktop)
    await expect(desktop.page.getByRole('note').last()).toContainText('Chat only: plain:1b')

    await ollama.close()
    await ask(desktop, 'Are you there?')
    await expect(desktop.page.getByText(/Can't reach the local model server/).last()).toBeVisible()
    await settled(desktop)
    const continueButton = desktop.page.getByRole('button', { name: 'Continue execution' })
    await expect(continueButton).toBeVisible()
    expect(await latestAnswer(desktop)).toContain('Nothing was sent to a cloud model')
    // Once the server is back, Continue answers the same message without sending it again.
    await ollama.listen()
    await continueButton.click()
    await expect.poll(() => latestAnswer(desktop)).toBe('Plain local answer.')
    await settled(desktop)
    // Only messages near the view are rendered, so look at the last one.
    await expect(desktop.page.getByRole('note').last()).toContainText('Chat only: plain:1b')
    expect(JSON.stringify(ollama.chats.at(-1)!.messages).split('Are you there?')).toHaveLength(2)

    // Removing the service in use keeps the choice, explains it, and deletes the key.
    const reopened = await openConnections(desktop)
    await reopened.getByRole('button', { name: 'Edit Ollama', exact: true }).click()
    await reopened.getByRole('button', { name: 'Remove service Ollama', exact: true }).click()
    await expect(reopened.getByText(/Your default model, plain:1b, is in this service/)).toBeVisible()
    await reopened.screenshot({ path: testInfo.outputPath('service-removed.png') })
    await saveSettings(reopened)
    await reopened.getByRole('button', { name: 'Close settings', exact: true }).click()
    await expect(restarted).toContainText('plain:1b · removed service')
    expect((await desktop.api('/api/settings')).data.api_keys.local_services).toEqual([])
    const asked = ollama.chats.length
    await ask(desktop, 'Still there?')
    await expect(desktop.page.getByText(/local service this model belonged to was removed/).last()).toBeVisible()
    await settled(desktop)
    expect(ollama.chats).toHaveLength(asked)
    // The cloud fixture provider records every request it receives.
    expect((await desktop.events()).filter((event) => event.kind === 'model')).toEqual([])
    expect(desktop.errors).toEqual([])
  } finally {
    await ollama.close()
    await studio.close()
  }
})

test('local services are managed by keyboard, in a narrow window, and in both themes', async ({ desktop }, testInfo) => {
  const server = new FakeOllama('', ['qwen3:8b', 'gemma3:4b'], 16_384)
  await server.listen()
  try {
    const { page } = desktop
    const settings = await openConnections(desktop)
    const card = settings.getByText('Local models', { exact: true })
    const resize = (width: number, height: number) => desktop.app.evaluate(
      ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(size[0], size[1]), [width, height],
    )
    const capture = async (name: string) => {
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value
          document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', value)
          for (const surface of Array.from(document.querySelectorAll('.theme-dark, .theme-light'))) {
            surface.classList.toggle('theme-dark', value === 'dark')
            surface.classList.toggle('theme-light', value === 'light')
          }
        }, theme)
        await settings.screenshot({ path: testInfo.outputPath(`${name}-${theme}.png`), animations: 'disabled' })
      }
    }
    await card.scrollIntoViewIfNeeded()
    await capture('empty')

    // Add, name, connect and add a model without the mouse.
    await settings.getByRole('button', { name: 'Add Ollama', exact: true }).press('Enter')
    await expect(settings.getByRole('textbox', { name: 'Name', exact: true })).toBeFocused()
    await page.keyboard.press('Tab')
    const address = settings.getByRole('textbox', { name: 'Server address', exact: true })
    await expect(address).toBeFocused()
    await address.fill(`127.0.0.1:${server.port}`)
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await expect(settings.getByRole('button', { name: 'Test connection', exact: true })).toBeFocused()
    await page.keyboard.press('Enter')
    await settings.getByRole('button', { name: 'Add qwen3:8b', exact: true }).press('Enter')
    await settings.getByRole('button', { name: 'Tools for qwen3:8b', exact: true }).press('Enter')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(settings.getByRole('region', { name: 'qwen3:8b' })).toContainText('Works as essential tools')
    await settings.getByRole('button', { name: 'Options for qwen3:8b', exact: true }).press('Enter')
    await settings.getByRole('textbox', { name: 'Name', exact: true }).scrollIntoViewIfNeeded()
    await capture('editor')
    await settings.getByRole('region', { name: 'qwen3:8b' }).scrollIntoViewIfNeeded()
    await capture('models')

    // The smallest window has no sideways scrolling and nothing cut off.
    await resize(800, 600)
    const overflow = () => settings.evaluate((dialog) => Array.from(dialog.querySelectorAll<HTMLElement>('.local-service, .local-service *'))
      .filter((item) => item.clientWidth > 40 && item.scrollWidth > item.clientWidth + 1 && getComputedStyle(item).overflowX !== 'visible' && item.tagName !== 'INPUT')
      .map((item) => item.className || item.tagName))
    expect(await overflow()).toEqual([])
    await capture('narrow')
    await resize(1200, 800)

    // A second service with the same name can't be saved, and says why.
    await settings.getByRole('button', { name: 'Add Ollama', exact: true }).click()
    const name = settings.getByRole('textbox', { name: 'Name', exact: true })
    await expect(name).toHaveValue('Ollama 2')
    await name.fill('ollama')
    await expect(settings.getByText('Another service has this name. Choose a different one.', { exact: true })).toBeVisible()
    await expect(settings.getByRole('button', { name: /^Save/ })).toBeDisabled()
    await expect(settings.getByText('Give each local service its own name before saving.', { exact: true })).toBeVisible()
    await capture('duplicate')
    await name.fill('Workshop PC')
    await settings.getByRole('textbox', { name: 'Server address', exact: true }).fill('192.168.1.5:11434')
    await expect(settings.getByText(/192\.168\.1\.5 is not this computer/)).toBeVisible()
    await settings.getByRole('button', { name: 'Close Workshop PC', exact: true }).click()
    await capture('list')
    await saveSettings(settings)
    // Saving once more after an unrelated edit keeps the services exactly as they were.
    const before = (await desktop.api('/api/settings')).data.llm.local_services
    expect(before.map((item: { name: string }) => item.name)).toEqual(['Ollama', 'Workshop PC'])
    expect(before[0].options['qwen3:8b'].tool_mode).toBe('essential')
    expect(desktop.errors).toEqual([])
  } finally {
    await server.close()
  }
})
