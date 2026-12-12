import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from './desktop'

test('reports preserve row evidence, saved rules, history and a pinned schedule', async ({ desktop }, testInfo) => {
  const { page } = desktop
  await desktop.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(800, 600))
  await page.getByRole('button', { name: 'Compare reports', exact: true }).click()
  const dialog = page.getByRole('dialog')
  const button = (name: string) => dialog.getByRole('button', { name, exact: true })
  await button('Compare reports').click()
  await expect(dialog.getByText(/1 new stockouts/)).toBeVisible()
  await dialog.locator('summary').filter({ hasText: 'PEN-04' }).click()
  await expect(dialog.getByText(/Row 4 · PEN-04 · WH1 · 0 each/)).toBeVisible()
  await dialog.locator('summary').filter({ hasText: 'TEA-06' }).click()
  await dialog.getByRole('spinbutton').fill('6')
  await expect(dialog.getByText('2 × 6 = 12 each')).toBeVisible()
  await button('Remember rule').click()
  await expect(button('Match 2')).toBeVisible()
  await button('Save as workflow').click()
  await button('Save version 1').click()
  await expect(dialog.getByText(/Saved version 1/)).toBeVisible()
  await button('Run day 2').click()
  await expect(dialog.getByText(/1 recovered/)).toBeVisible()
  await expect(button('Match 2')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('report-compact.png') })
  await button('Close comparison').click()
  await page.getByRole('button', { name: 'Open playbook library' }).click()
  await button('Report workflows').click()
  await dialog.getByRole('combobox', { name: 'Saved report workflows' }).selectOption({ index: 1 })
  await button('History').click()
  await expect(dialog.getByText(/2026-12-11 · Verified/)).toBeVisible()
  await button('Back to inputs').click()

  const workspace = join(desktop.root, 'workspace')
  const header = 'SKU,Location,Quantity,Unit,Date\n'
  for (const day of ['2026-12-10', '2026-12-11']) {
    for (const side of ['shop', 'warehouse']) {
      await writeFile(join(workspace, side + '-' + day + '.csv'), header + '0017,WH1,' + (side === 'shop' ? '8' : '0') + ',each,' + day + '\n')
    }
  }
  await button('Local files').click()
  await dialog.getByLabel('Business date *').fill('2026-12-10')
  await button('Compare and save CSV').click()
  await dialog.getByText('Verified CSV').click()
  await expect(dialog.getByText(/Saved to/)).toBeVisible()
  await button('Save as workflow').click()
  await button('Save version 1').click()
  await button('Change inputs').click()
  await dialog.getByLabel('Business date *').fill('2026-12-11')
  await button('Compare and save CSV').click()
  await expect(dialog.getByText(/1 ongoing/)).toBeVisible()
  await expect(await readFile(join(workspace, 'shop-2026-12-11.csv'), 'utf8')).toBe(header + '0017,WH1,8,each,2026-12-11\n')
  await button('Schedule').click()
  await expect(dialog.getByText(/Expected on/)).toBeVisible()
  await button('Create task').click()
  await expect(dialog).toHaveCount(0)
  const tasks = (await desktop.api('/api/scheduled-tasks')).data
  expect(tasks[0].workflowBinding.version).toBe(1)
  expect(tasks[0].prompt).toBe('')
})
