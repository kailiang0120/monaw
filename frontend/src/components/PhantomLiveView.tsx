import { createContext, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Icon } from './ui/Icon'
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
    <div className="phantom-preview">
      {failed ? (
        <div className="ui-flex ui-wrap ui-center ui-justify-center ui-gap-2 ui-p-4 ui-text-s ui-ink-2">
          <span role="status">Preview unavailable</span>
          <button type="button" className="st-btn st-btn-secondary" onClick={() => setFailed(false)}>
            <Icon name="refresh" size={12} /> Retry
          </button>
        </div>
      ) : frame ? (
        <>
          <img
            src={frame.src}
            alt="Read-only browser preview"
            draggable={false}
            onError={() => setFailed(true)}
            style={{ width: 'auto', maxWidth: '100%', maxHeight: 'min(300px, 34vh)', objectFit: 'contain', marginInline: 'auto' }}
          />
          <div className="ui-flex ui-center ui-gap-2 ui-border-t ui-bg-raised ui-px-3 ui-py-2 ui-text-s ui-ink-2">
            <span className="st-dot st-dot-ok" aria-hidden />
            Live · Read-only
            <span className="ui-ml-auto ui-tabular">{frame.time}</span>
          </div>
        </>
      ) : <p className="ui-p-5 ui-text-center ui-text-s ui-ink-2" role="status">Loading preview…</p>}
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
    <div
      className="ui-w-full ui-text-s ui-ink-2"
      onKeyDown={event => {
        if (expanded && event.key === 'Escape') {
          event.stopPropagation()
          setExpanded(false)
          button.current?.focus()
        }
      }}
    >
      <div className="ui-flex ui-min-w-0 ui-center ui-gap-2">
        <span
          className={live ? 'ui-inline-flex ui-center ui-justify-center ui-shrink-0 ui-radius ui-accent-text' : 'ui-shrink-0 ui-inline-flex ui-center'}
          style={live ? { width: '24px', height: '24px', background: 'var(--accent-soft)' } : undefined}
        >
          <Icon name="globe" size={14} />
        </span>
        <span
          role={live ? 'status' : undefined}
          className={live ? 'ui-shrink-0 ui-text-control ui-font-medium ui-ink' : 'ui-shrink-0'}
        >
          {label}
        </span>
        {site && <span className="ui-truncate" title={site}>{site}</span>}
        {failed > 0 && <span className="ui-shrink-0 ui-warn-text">{failed} failed</span>}
        {!live && verified > 0 && !warning && !failed && <span className="ui-shrink-0 ui-ok-text">{verified} verified</span>}
        <button
          type="button"
          ref={button}
          aria-expanded={expanded}
          aria-controls={expanded ? id : undefined}
          aria-label={target ? 'Browser preview' : 'Browser details'}
          disabled={pausing}
          onClick={() => setExpanded(open => !open)}
          className="ghost-button ui-ml-auto ui-shrink-0"
        >
          {target ? 'Preview' : 'Details'}
          <Icon name="chevron-down" size={13} style={expanded ? { transform: 'rotate(180deg)' } : undefined} />
        </button>
        {onPause && (
          <button
            type="button"
            onClick={pause}
            disabled={pausing}
            title="Pause to take over in Chrome"
            aria-label="Pause to take over in Chrome"
            className="icon-btn"
          >
            <Icon name="pause" size={14} />
          </button>
        )}
      </div>
      {pauseFailed && <p role="alert" className="ui-mt-1 ui-warn-text">Could not pause. Check the task before taking over.</p>}
      {paused && <p className="ui-mt-1">Check the page in Chrome. When ready, choose Continue execution.</p>}
      {warning && <div className="ui-mt-1"><BrowserVerificationStatus outcome={warning} detail={warning.status !== 'executed'} /></div>}
      {expanded && (
        <div id={id}>
          {target ? <LiveFrame {...target} /> : (
            <div className="ui-mt-1">
              {sites.length > 1 && <p className="ui-mb-1 ui-break-words">{sites.join(' · ')}</p>}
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
