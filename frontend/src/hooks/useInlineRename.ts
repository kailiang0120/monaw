import { useCallback, useRef, useState } from 'react'

/** Shared inline rename state with in-flight deduplication and generation guards. */
export function useInlineRename<K extends string>({
  onCommit,
}: {
  onCommit?: (key: K, title: string) => void | Promise<boolean | void>
}) {
  const [editingKey, setEditingKey] = useState<K | null>(null)
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const renamingRef = useRef(new Set<K>())
  const generationRef = useRef(0)
  const onCommitRef = useRef(onCommit)
  onCommitRef.current = onCommit

  const start = useCallback((key: K, initialValue: string) => {
    generationRef.current += 1
    setEditingKey(key)
    setDraft(initialValue)
    setTimeout(() => inputRef.current?.select(), 0)
  }, [])

  const cancel = useCallback(() => {
    generationRef.current += 1
    setEditingKey(null)
  }, [])

  const commit = useCallback(async (key: K, noopValue?: string) => {
    if (renamingRef.current.has(key)) return
    const trimmed = draft.trim()
    if (!trimmed || !onCommitRef.current || (noopValue !== undefined && trimmed === noopValue)) {
      setEditingKey((current) => (current === key ? null : current))
      return
    }
    renamingRef.current.add(key)
    const generation = generationRef.current
    try {
      const saved = await onCommitRef.current(key, trimmed)
      if (saved !== false && generation === generationRef.current) {
        setEditingKey((current) => (current === key ? null : current))
      }
    } finally {
      renamingRef.current.delete(key)
    }
  }, [draft])

  return { editingKey, draft, setDraft, inputRef, start, commit, cancel }
}
