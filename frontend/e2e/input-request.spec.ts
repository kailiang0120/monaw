import { expect, test } from './desktop'

for (const scenario of ['ask-input', 'handoff']) {
  test(`Full Access waits for ${scenario} and resumes the same task`, async ({ desktop }, testInfo) => {
    const { page } = desktop
    const handoff = scenario === 'handoff'
    const question = handoff ? 'Finish signing in to the example page in Chrome.' : 'Which project should I use?'
    const answer = handoff ? 'Done in Chrome' : 'Project Willow'
    const posts: string[] = []
    page.on('request', request => {
      if (request.method() === 'POST' && request.url().endsWith('/api/chat')) posts.push(request.url())
    })
    expect((await desktop.api('/api/settings', { permissions: { mode: 'full_access' } }, 'PUT')).status).toBe(200)
    await desktop.send(scenario)
    const waiting = page.getByRole('status', { name: 'Needs your input' })
    await expect(waiting).toContainText(question)
    // Asked once, in the composer, not also in the transcript.
    await expect(page.locator('.chat-composer-shell').getByRole('status', { name: 'Needs your input' })).toBeVisible()
    await expect(page.locator('[aria-label="Chat transcript"]').getByText(question)).toHaveCount(0)
    const [run] = (await desktop.api('/api/chat/runs')).data
    expect(run.run_id).toBeTruthy()
    expect((await desktop.events()).find(event => event.kind === 'input_protocol')).toMatchObject({
      full_access: true, identity: true, tool_available: true,
    })
    await expect(page.getByRole('button', { name: 'Stop response' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0)
    expect((await desktop.events()).filter(event => event.kind === 'model')).toHaveLength(1)
    if (!handoff) {
      await page.locator('button[aria-label="New chat"][tabindex="0"]').click()
      await expect(waiting).toHaveCount(0)
      await page.getByText(`[e2e:${scenario}]`, { exact: true }).last().click()
      await expect(waiting).toContainText(question)
      await expect(page.locator('[aria-label="Chat transcript"]').getByText(`[e2e:${scenario}]`, { exact: true })).toHaveCount(1)
    }
    await page.screenshot({ path: testInfo.outputPath('waiting.png') })

    const delivery = page.waitForRequest(request => request.url().endsWith('/api/chat/steer') && request.method() === 'POST')
    if (handoff) {
      await page.getByRole('button', { name: 'Done in Chrome', exact: true }).click()
    } else {
      const input = page.getByRole('textbox', { name: 'Message', exact: true })
      await input.fill(answer)
      await input.press('Enter')
    }
    expect((await delivery).postDataJSON()).toMatchObject({
      run_id: run.run_id, input_request_id: expect.stringMatching(/.+/), message: answer,
    })
    await expect(waiting).toHaveCount(0)
    await expect(page.getByText(`Fixture ${scenario} completed.`, { exact: false }).last()).toBeVisible()
    expect(posts).toHaveLength(1)
    await expect.poll(async () => (await desktop.api(`/api/runs/${run.run_id}`)).data.status).toBe('completed')
    const saved = (await desktop.api(`/api/conversations/${run.conversation_id}/messages`)).data.messages
    expect(saved.map((row: { content: string }) => row.content)).toEqual([
      `[e2e:${scenario}]`, question, answer, `Fixture ${scenario} completed.`,
    ])
  })
}
