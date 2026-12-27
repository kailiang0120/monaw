import { expect, it } from 'vitest'
import { toolResultSentence } from './toolResult'

it.each([
  ['task_plan', { status: 'error', error: 'site: not verified.' }, true, 'The plan was not updated: site: not verified.'],
  ['task_plan', { status: 'ok', task: { steps: [{ status: 'done' }, { status: 'pending' }] } }, false, '1 of 2 planned steps done.'],
  ['preview_file', { status: 'ok', images: [1, 2], problems: ['x'] }, false, 'Looked at 2 pictures and found 1 problem.'],
  ['preview_file', { status: 'ok', images: [1], problems: [] }, false, 'Looked at 1 picture and found no problems.'],
  ['fs_patch', { status: 'ok', replacements: 1, verification_result: 'completed' }, false, 'Changed 1 place in the file and checked.'],
  ['fs_patch', { status: 'ok', replacements: 2 }, false, 'Changed 2 places in the file.'],
  ['fs_write', { status: 'ok', verification_result: 'completed' }, false, 'Saved and checked.'],
  ['exec', { status: 'ok', exit_code: 0, error: '' }, false, 'The command finished without errors.'],
  ['exec', { status: 'error', exit_code: 1, error: 'Command exited with code 1.' }, true, 'Command exited with code 1.'],
])('describes a %s result', (tool, output, failed, expected) => {
  expect(toolResultSentence(tool, JSON.stringify(output), failed)).toBe(expected)
})

it('never shows JSON that history cut short', () => {
  expect(toolResultSentence('exec', '{"status": "error", "stdo', true)).toBe('This step did not finish.')
  expect(toolResultSentence('exec', 'Error: no such tool', true)).toBe('no such tool')
})
