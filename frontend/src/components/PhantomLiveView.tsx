import { useEffect, useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { apiFetch, BASE } from '../lib/api/client'
import type { RunSnapshot } from '../lib/api/runs'

type Frame = { available: boolean; image_base64?: string | null; mime_type?: string | null; captured_at?: string | null; activity?: string | null; freshness?: 'live' | 'latest_tool_capture' | 'stale'; refresh_error?: string }

export function PhantomLiveView({ run }: { run: RunSnapshot | null }) {
  const [frame, setFrame] = useState<Frame | null>(null)
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState(true)
  const active = Boolean(run && run.status === 'running')
  useEffect(() => {
    setFrame(null)
    setError('')
    if (!active || !run) return
    let stopped = false
    let timer = 0
    const refresh = async () => {
      try {
        const response = await apiFetch(`${BASE}/api/runs/${encodeURIComponent(run.run_id)}/live-view`)
        if (!response.ok) throw new Error(`Preview unavailable (${response.status})`)
        const data = await response.json() as Frame
        if (!stopped) { setFrame(data); setError('') }
      } catch (cause) {
        if (!stopped) setError(cause instanceof Error ? cause.message : 'Preview unavailable')
      } finally {
        if (!stopped) timer = window.setTimeout(() => { void refresh() }, 1000)
      }
    }
    void refresh()
    return () => { stopped = true; window.clearTimeout(timer) }
  }, [active, run?.run_id])

  if (!active || !run) return null
  const src = frame?.available && frame.image_base64
    ? `data:${frame.mime_type || 'image/png'};base64,${frame.image_base64}`
    : ''
  return (
    <aside className="fixed bottom-24 right-5 z-30 w-72 overflow-hidden rounded-xl border border-white/10 bg-neutral-950/95 shadow-2xl" aria-label="Phantom live view">
      <div className="flex items-center justify-between border-b border-white/10 px-3 py-2">
        <span className="text-xs font-semibold text-neutral-100">Phantom Live View</span>
        <div className="flex items-center gap-2"><span className="flex items-center gap-1.5 text-[10px] text-emerald-300"><span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />Run active</span><button type="button" onClick={() => setExpanded((value) => !value)} aria-expanded={expanded} aria-label={expanded ? 'Collapse Phantom Live View' : 'Expand Phantom Live View'} className="rounded p-1 text-neutral-400 hover:bg-white/10 hover:text-white">{expanded ? <ChevronDown size={14} /> : <ChevronUp size={14} />}</button></div>
      </div>
      {expanded && <>
      <div className="flex aspect-video items-center justify-center bg-black">
        {src ? <img className="h-full w-full object-contain" src={src} alt="Latest captured frame from the active run" />
          : <p className="px-4 text-center text-xs text-neutral-400">{error || 'Waiting for the run to capture a frame…'}</p>}
      </div>
      <div className="flex justify-between gap-2 px-3 py-2 text-[10px] text-neutral-500">
        <span>{frame?.freshness === 'live' ? 'Live window refresh' : frame?.freshness === 'stale' ? 'Previous frame · refresh failed' : frame ? 'Latest tool capture' : 'Latest capture'}</span>
        <span className="min-w-0 flex-1 truncate text-right">{frame?.activity || ''}</span>
        <span>{frame?.captured_at ? new Date(frame.captured_at).toLocaleTimeString() : 'No frame yet'}</span>
      </div>
      </>}
    </aside>
  )
}
