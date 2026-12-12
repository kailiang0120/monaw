import { expect, test } from './desktop'

test('pending file approval actions stay visible at minimum window size', async ({ desktop }) => {
  const { page } = desktop
  await desktop.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(800, 600))
  await desktop.send('recover')
  await expect(page.getByText('Fixture recover completed.', { exact: false }).last()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeVisible()
  await desktop.send('allow')

  const approve = page.getByRole('button', { name: 'Approve', exact: true })
  const reject = page.getByRole('button', { name: 'Reject', exact: true })
  // A Playwright click would silently scroll the card into view. Verify both
  // controls are fully visible before interacting, including after a reflow.
  await expect(approve).toBeInViewport({ ratio: 1 })
  await expect(reject).toBeInViewport({ ratio: 1 })
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  await composer.fill(Array.from({ length: 7 }, (_, i) => `Draft line ${i + 1}`).join('\n'))
  await expect(approve).toBeInViewport({ ratio: 1 })
  await expect(reject).toBeInViewport({ ratio: 1 })
  await expect(composer).toBeFocused()
  await approve.click()
  await expect(page.getByText('Fixture allow completed.', { exact: false }).last()).toBeVisible()
})
