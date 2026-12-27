function count(value: number, one: string, many = `${one}s`): string {
  return `${value} ${value === 1 ? one : many}`
}

/** What a finished tool call led to, in one sentence. The raw result stays available below it. */
export function toolResultSentence(tool: string, output: string, failed: boolean): string {
  let result: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(output)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) result = parsed
  } catch { /* plain text, or history cut short */ }

  const error = typeof result.error === 'string' ? result.error.trim() : ''
  if (failed || result.status === 'error') {
    const plain = /^\s*[{[]/.test(output) ? '' : output.replace(/^error:\s*/i, '').trim()
    const reason = (error || plain).replace(/\s+/g, ' ')
    const text = reason.length > 300 ? `${reason.slice(0, 299)}…` : reason
    if (tool === 'task_plan') return text ? `The plan was not updated: ${text}` : 'The plan was not updated.'
    return text || 'This step did not finish.'
  }

  if (tool === 'task_plan') {
    const steps = (result.task as { steps?: unknown } | undefined)?.steps
    if (Array.isArray(steps) && steps.length) {
      const done = steps.filter((step) => step?.status === 'done').length
      return `${done} of ${count(steps.length, 'planned step')} done.`
    }
  }
  if (tool === 'preview_file' && Array.isArray(result.images)) {
    const problems = Array.isArray(result.problems) ? result.problems.length : 0
    return `Looked at ${count(result.images.length, 'picture')} and found ${problems ? count(problems, 'problem') : 'no problems'}.`
  }
  if (result.changed === false) return 'The file already had this content.'
  const checked = result.verification_result === 'completed' ? ' and checked' : ''
  if (typeof result.replacements === 'number') return `Changed ${count(result.replacements, 'place')} in the file${checked}.`
  if (checked) return 'Saved and checked.'
  if (typeof result.count === 'number') return `Found ${count(result.count, 'item')}.`
  if (typeof result.exit_code === 'number') return 'The command finished without errors.'
  return 'Finished.'
}
