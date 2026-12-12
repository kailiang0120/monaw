import { createContext, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChevronDown, Globe2, Pause, RefreshCw } from 'lucide-react'
import type { Message } from '../hooks/useChat'
import type { BrowserPreview } from '../lib/api/chatStream'
import { apiFetch, BASE } from '../lib/api/client'
import type { RunSnapshot } from '../lib/api/runs'
import { browserActivity } from '../lib/browserActivity'
import { BrowserVerificationStatus } from './BrowserVerificationStatus'
import { ToolCallScroller } from './chat/MessageToolActivity'

export const BrowserControls = createContext<{
  run: RunSnapshot | null
  onAction: (action: 'pause') => Promise<void>
} | null>(null)

type Target = { runId: string; page: BrowserPreview }
type Frame = { src: string; time: string }

function LiveFrame({ runId, page: { page_id, origin } }: Target) {
  const [frame, setFrame] = useState<Frame | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let request: AbortController | undefined
    let timer: number
    const stop = () => {
      window.clearTimeout(timer)
      request?.abort()
      request = undefined
    }
    const refresh = async () => {
      const controller = new AbortController()
      request = controller
      timer = window.setTimeout(() => controller.abort(), 10000)
      try {
        const response = await apiFetch(`${BASE}/api/runs/${encodeURIComponent(runId)}/live-view`, {
          signal: controller.signal, cache: 'no-store',
        })
        if (!response.ok) throw new Error()
        const data = await response.json()
        if (request !== controller) return
        const captured = new Date(data.captured_at)
        if (controller.signal.aborted || data.available !== true || data.capture_mode !== 'browser_live'
          || data.freshness !== 'live' || data.browser_preview?.page_id !== page_id
          || data.browser_preview?.origin !== origin || !['image/jpeg', 'image/png'].includes(data.mime_type)
          || !data.image_base64 || !Number.isFinite(captured.getTime())) throw new Error()
        setFrame({ src: `data:${data.mime_type};base64,${data.image_base64}`, time: captured.toLocaleTimeString() })
        window.clearTimeout(timer)
        timer = window.setTimeout(refresh, 1000)
      } catch {
        if (request !== controller) return
        stop()
        setFrame(null)
        setFailed(true)
      }
    }
    const syncVisibility = () => {
      stop()
      setFrame(null)
      if (!document.hidden && !failed) void refresh()
    }
    syncVisibility()
    document.addEventListener('visibilitychange', syncVisibility)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', syncVisibility)
    }
  }, [runId, page_id, origin, failed])

  return (
    <div className="mt-2 overflow-hidden rounded-xl border border-st-border bg-st-sunken">
      {failed ? (
        <div className="flex flex-wrap items-center justify-center gap-2 p-4 text-xs text-st-text-muted">
          <span role="status">Preview unavailable</span>
          <button type="button" className="flex items-center gap-1 rounded-md px-2 py-1 font-medium text-accent-light hover:bg-accent-soft"
            onClick={() => setFailed(false)}>
            <RefreshCw size={12} aria-hidden /> Retry
          </button>
        </div>
      ) : frame ? (
        <>
          <img src={frame.src} alt="Read-only browser preview" draggable={false} onError={() => setFailed(true)}
            className="mx-auto block max-h-[min(300px,34vh)] max-w-full object-contain" />
          <div className="flex items-center gap-2 border-t border-st-border bg-st-surface px-3 py-2 text-[11px] text-st-text-muted">
            <span className="h-1.5 w-1.5 rounded-full bg-st-ok" aria-hidden />
            Live · Read-only
            <span className="ml-auto tabular-nums">{frame.time}</span>
          </div>
        </>
      ) : <p className="p-5 text-center text-xs text-st-text-muted" role="status">Loading preview…</p>}
    </div>
  )
}

type Activity = ReturnType<typeof browserActivity>

function BrowserRow({ message, activity, target, onPause, paused, live }: {
  message: Message; activity: Activity; target?: Target; onPause?: () => Promise<void>; paused: boolean; live: boolean
}) {
  const { calls, action, verified, failed, warning, sites } = activity
  const [expanded, setExpanded] = useState(false)
  const [pausing, setPausing] = useState(false)
  const [pauseFailed, setPauseFailed] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const id = useId()
  const site = target ? new URL(target.page.origin).hostname : !live && sites.length === 1 ? sites[0] : ''
  const label = paused ? 'Browser paused' : live && action ? action : live && target ? 'Browser in background'
    : `Browser · ${calls.length} ${calls.length === 1 ? 'step' : 'steps'}`
  const pause = async () => {
    if (!onPause || pausing) return
    setExpanded(false)
    setPausing(true)
    setPauseFailed(false)
    try { await onPause() }
    catch { setPauseFailed(true) }
    finally { setPausing(false) }
  }

  return (
    <div className="w-full max-w-[482px] text-xs text-st-text-muted" onKeyDown={event => {
      if (expanded && event.key === 'Escape') {
        event.stopPropagation()
        setExpanded(false)
        button.current?.focus()
      }
    }}>
      <div className="flex min-w-0 items-center gap-2">
        <span className={live ? 'flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent-light' : 'shrink-0'}>
          <Globe2 size={14} aria-hidden />
        </span>
        <span role={live ? 'status' : undefined} className={live ? 'shrink-0 text-[13px] font-medium text-st-text' : 'shrink-0'}>{label}</span>
        {site && <span className="truncate" title={site}>{site}</span>}
        {failed > 0 && <span className="shrink-0 text-st-warn">{failed} failed</span>}
        {!live && verified > 0 && !warning && !failed && <span className="shrink-0 text-st-ok">{verified} verified</span>}
        <button type="button" ref={button} aria-expanded={expanded} aria-controls={expanded ? id : undefined}
          aria-label={target ? 'Browser preview' : 'Browser details'} disabled={pausing}
          onClick={() => setExpanded(open => !open)}
          className="ml-auto flex shrink-0 items-center gap-1 rounded-md px-2 py-1.5 font-medium hover:bg-st-hover hover:text-st-text">
          {target ? 'Preview' : 'Details'}
          <ChevronDown size={13} className={expanded ? 'rotate-180' : ''} aria-hidden />
        </button>
        {onPause && (
          <button type="button" onClick={pause} disabled={pausing} title="Pause to take over in Chrome"
            aria-label="Pause to take over in Chrome" className="shrink-0 rounded-md p-1.5 hover:bg-st-hover hover:text-st-text">
            <Pause size={14} aria-hidden />
          </button>
        )}
      </div>
      {pauseFailed && <p role="alert" className="mt-1 text-st-warn">Could not pause. Check the task before taking over.</p>}
      {paused && <p className="mt-1">Check the page in Chrome. When ready, choose Continue execution.</p>}
      {warning && <div className="mt-1"><BrowserVerificationStatus outcome={warning} detail={warning.status !== 'executed'} /></div>}
      {expanded && (
        <div id={id}>
          {target ? <LiveFrame {...target} /> : (
            <div className="mt-1">
              {sites.length > 1 && <p className="mb-1 break-words">{sites.join(' · ')}</p>}
              <ToolCallScroller key={message.id} messageId={message.id} toolCalls={calls} active={message.streaming && !paused} />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/** An inline disclosure scoped to a single assistant message and bound page. */
export function PhantomLiveView({ message }: { message: Message }) {
  const controls = useContext(BrowserControls)
  const run = controls?.run
  const activity = useMemo(() => browserActivity(
    message.toolCalls ?? message.activityItems?.flatMap(item => item.type === 'tool' ? [item.toolCall] : []) ?? [],
  ), [message.toolCalls, message.activityItems])
  if (!activity.calls.length) return null
  const sameRun = run && run.run_id === message.runId
  const paused = Boolean(sameRun && run.status === 'paused' && run.available_actions.includes('resume'))
  const active = Boolean(message.streaming && !message.inputRequest && (!run || (sameRun && run.status === 'running'))
    && !message.approvals?.some(item => item.type === 'required'))
  const target = active && message.runId && activity.page ? { runId: message.runId, page: activity.page } : undefined
  const onPause = target && controls && sameRun && run.available_actions.includes('pause')
    ? () => controls.onAction('pause') : undefined
  // Remount on binding changes so reopening always requires a fresh opt-in.
  const binding = target ? `${target.page.page_id}:${target.page.origin}` : 'details'
  return <BrowserRow key={`${message.id}:${message.runId}:${binding}`} message={message}
    activity={activity} target={target} onPause={onPause} paused={paused} live={active} />
}
