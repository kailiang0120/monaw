import { useEffect, useState } from 'react'
import { searchWorkspaceFiles, type WorkspaceFile } from '../lib/api/conversations'

export interface Mention {
  /** Where the `@` is. */
  start: number
  query: string
}

/** The `@name` being typed at the caret. An `@` inside a word, such as an email address, is not one. */
export function mentionAt(text: string, caret: number): Mention | null {
  const match = /(?:^|[^\w.%+\-/\\])@([^\s@"]*)$/.exec(text.slice(0, caret))
  return match ? { start: caret - match[1].length - 1, query: match[1] } : null
}

/** Replaces the typed `@name` with the chosen path. Returns the new text and where the caret goes. */
export function insertMention(text: string, mention: Mention, path: string): { text: string; caret: number } {
  const reference = /\s/.test(path) ? `@"${path}"` : `@${path}`
  const before = text.slice(0, mention.start) + reference + ' '
  const after = text.slice(mention.start + 1 + mention.query.length)
  return { text: before + after.replace(/^ /, ''), caret: before.length }
}

/** Files and folders in the working folder that match what is typed after `@`. */
export function useFileMentions(query: string | null, workspaceDir: string) {
  const [result, setResult] = useState<{ files: WorkspaceFile[]; complete: boolean; query: string } | null>(null)
  const [error, setError] = useState('')
  const open = query !== null

  useEffect(() => { setResult(null) }, [open, workspaceDir])
  useEffect(() => {
    if (query === null) return
    setError('')
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      searchWorkspaceFiles(workspaceDir, query, controller.signal)
        .then((found) => { if (!controller.signal.aborted) setResult({ ...found, query }) })
        .catch((cause: unknown) => {
          if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not list files')
        })
    }, 100)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [query, workspaceDir])

  return {
    files: result?.files ?? [],
    complete: result?.complete ?? true,
    loading: open && !error && result?.query !== query,
    error,
  }
}
