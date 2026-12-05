import { useCallback, useEffect, useRef } from 'react'

export type PollTickResult = {
  done: boolean
  nextDelayMs?: number
}

/** Manage a single-flight recursive timeout polling loop with unmount and cancellation safety. */
export function usePollingLoop() {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const generationRef = useRef(0)

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const stop = useCallback(() => {
    generationRef.current += 1
    clearTimer()
  }, [clearTimer])

  const start = useCallback((tick: () => Promise<PollTickResult>, initialDelayMs: number) => {
    const generation = ++generationRef.current
    clearTimer()

    const run = async () => {
      if (generationRef.current !== generation) return
      const result = await tick()
      if (generationRef.current !== generation || result.done) return
      const nextDelay = result.nextDelayMs ?? initialDelayMs
      timerRef.current = setTimeout(() => { void run() }, nextDelay)
    }

    timerRef.current = setTimeout(() => { void run() }, initialDelayMs)
  }, [clearTimer])

  useEffect(() => () => {
    generationRef.current += 1
    clearTimer()
  }, [clearTimer])

  return { start, stop }
}
