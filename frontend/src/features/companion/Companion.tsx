import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import idle from '../../assets/mascots/idle.webp'
import thinking from '../../assets/mascots/thinking.webp'
import still from '../../assets/mascots/mascot.png'
import { Icon } from '../../components/ui/Icon'
import { startChatStream } from '../../lib/api/chatStream'
import { createConversation, deleteConversation } from '../../lib/api/conversations'
import { destinationLabel, fetchScreenDestination, type ScreenDestination } from '../../lib/api/screen'
import { discardUpload, uploadAttachment } from '../../lib/api/uploads'
import type { UploadedAttachment } from '../../lib/api/types'
import { genieFinished, motionAllowed, moveGenie } from './genie'
import { SnapshotReview } from './SnapshotReview'
import { renderPicture, type Area, type Picture } from './snapshotPicture'
import { fetchChatRuns, newRunId, stopChatRun } from '../../lib/api/steering'
import { subscribeThemeSync } from '../../lib/theme'
import './companion.css'

type Snapshot = { dataUrl: string; displayId: string; capturedAt: string; hiddenWindows: number | null }
type Line = { role: 'user' | 'assistant' | 'notice'; text: string }
const FULL_HEIGHT = 600 // the window with a conversation; before that it is only as tall as its content
const api = () => window.electronAPI
const errorText = (e: unknown) => e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']*': (Error: )?/, '') : String(e)

function hiddenWindowsText(count: number | null) {
  if (count === null) return 'Monaw can’t hide private windows on this system. Check the preview before sending.'
  if (!count) return 'No password or terminal windows were found. Check the preview for anything private.'
  return `${count === 1 ? '1 private window is' : `${count} private windows are`} hidden. Check the preview for anything else.`
}

export default function Companion() {
  // `open` is what the user asked for; `expanded` lasts until the closing motion has ended.
  const [open, setOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [draft, setDraft] = useState('')
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  // The last one sent, so the user can choose to share it again. Later messages never include it by themselves.
  const [sentSnapshot, setSentSnapshot] = useState<{ snapshot: Snapshot; area: Area | null } | null>(null)
  const [area, setArea] = useState<Area | null>(null)
  const [sharp, setSharp] = useState(false)
  // What is really sent, made from the snapshot, the area and the sharpness. Null while it is prepared.
  const [picture, setPicture] = useState<Picture | null>(null)
  const [allowTools, setAllowTools] = useState(false)
  const [destination, setDestination] = useState<ScreenDestination | null>(null)
  const [destinationError, setDestinationError] = useState('')
  const [displays, setDisplays] = useState<Array<{ id: string; label: string }>>([])
  const [displayId, setDisplayId] = useState('')
  const [capturing, setCapturing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [lines, setLines] = useState<Line[]>([])
  const [conversationId, setConversationId] = useState<string | null>(null)
  const [needsAttention, setNeedsAttention] = useState(false)
  const cancelStream = useRef<(() => void) | null>(null)
  const currentRun = useRef('')
  const press = useRef<{ x: number; y: number; dragged: boolean } | null>(null)
  const sending = useRef(false)
  // Counts how often the screen was forgotten, so a message still on its way cannot bring its picture back.
  const forgotten = useRef(0)
  const wanted = useRef(false)
  const motion = useRef<Animation | null>(null)
  const windowHeight = useRef(300)
  const root = useRef<HTMLElement>(null)
  const panel = useRef<HTMLElement>(null)
  const mascot = useRef<HTMLButtonElement>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const reviewDialog = useRef<HTMLDialogElement>(null)
  useEffect(() => subscribeThemeSync({}), [])
  useEffect(() => {
    document.body.classList.add('companion-body')
    const unsubscribe = api()?.onCompanionHidden?.(forgetScreen)
    return () => { document.body.classList.remove('companion-body'); cancelStream.current?.(); unsubscribe?.() }
  }, [])
  const sharing = displays.length > 0 || snapshot !== null
  const chatting = lines.length > 0
  const fitWindow = useCallback(() => {
    if (!wanted.current || !panel.current || !root.current) return
    const { offsetTop, offsetHeight } = panel.current
    // Layout sizes, because they ignore the motion: the panel, the mascot below it and the margin above.
    const needed = chatting ? FULL_HEIGHT : offsetHeight + (root.current.offsetHeight - offsetTop - offsetHeight) + 8
    const height = Math.min(FULL_HEIGHT, Math.max(200, Math.ceil(needed)))
    if (!offsetHeight || height === windowHeight.current) return
    windowHeight.current = height
    void api()?.expandCompanion?.(true, height).catch(() => {})
  }, [chatting])
  useLayoutEffect(() => {
    if (!expanded || !panel.current || !mascot.current) return
    motion.current = moveGenie(panel.current, mascot.current, wanted.current, null)
    void settleMotion()
  }, [expanded])
  const wasChatting = useRef(false)
  useLayoutEffect(() => {
    if (!expanded || !panel.current) return
    const before = panel.current.offsetHeight
    fitWindow()
    // The first message makes room for the conversation; the panel grows into it instead of jumping.
    if (chatting && !wasChatting.current && !motion.current && motionAllowed(panel.current)) {
      panel.current.animate([{ maxHeight: `${before}px` }, { maxHeight: `${FULL_HEIGHT}px` }], { duration: 260, easing: 'ease-out' })
    }
    wasChatting.current = chatting
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(fitWindow)
    observer.observe(panel.current)
    return () => observer.disconnect()
  }, [expanded, chatting, fitWindow])
  useEffect(() => {
    if (!sharing) return
    // The model may have been changed in the main window meanwhile.
    const refresh = () => { void loadDestination() }
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [sharing])
  useEffect(() => {
    setPicture(null)
    if (!snapshot) return
    let current = true
    renderPicture(snapshot.dataUrl, area, sharp)
      .then(made => { if (current) setPicture(made) })
      .catch(e => { if (current) { setSnapshot(null); setError(errorText(e)) } })
    return () => { current = false }
  }, [snapshot, area, sharp])
  useEffect(() => { transcript.current?.scrollTo?.(0, transcript.current.scrollHeight) }, [lines, status])

  // Each picture starts with the usual size and no tools; neither choice carries over.
  function showSnapshot(next: Snapshot | null, nextArea: Area | null = null) {
    setSnapshot(next); setArea(nextArea); setSharp(false); setAllowTools(false)
  }
  function forgetScreen() { forgotten.current++; showSnapshot(null); setSentSnapshot(null); setDisplays([]) }
  async function loadDestination() {
    try { setDestination(await fetchScreenDestination()); setDestinationError('') }
    catch (e) { setDestination(null); setDestinationError(errorText(e)) }
  }
  /** Waits for the motion and clears it, unless it ended closed: then the panel stays unseen until it is removed. */
  async function settleMotion() {
    const running = motion.current
    if (!running) return
    await genieFinished(running)
    if (motion.current !== running || !wanted.current) return
    running.cancel()
    motion.current = null
  }
  async function toggle(next: boolean) {
    wanted.current = next
    setOpen(next)
    try {
      if (!next) {
        if (panel.current && mascot.current) motion.current = moveGenie(panel.current, mascot.current, false, motion.current)
        await settleMotion()
        if (wanted.current) return // opened again meanwhile
        await api()?.expandCompanion?.(false)
        if (wanted.current) return
        motion.current = null
        setExpanded(false)
        forgetScreen()
        return
      }
      if (expanded && motion.current && panel.current && mascot.current) {
        moveGenie(panel.current, mascot.current, true, motion.current)
        void settleMotion()
      }
      if (chatting) windowHeight.current = FULL_HEIGHT
      await api()?.expandCompanion?.(true, windowHeight.current)
      // The panel is measured when it appears, so its window must have its new size by then.
      if (window.innerWidth < 200) await new Promise(resolve => { window.addEventListener('resize', resolve, { once: true }); setTimeout(resolve, 200) })
      if (!wanted.current) return
      setExpanded(true)
      setTimeout(() => input.current?.focus(), 0)
    } catch (e) {
      motion.current?.cancel()
      motion.current = null
      wanted.current = expanded
      setOpen(expanded)
      setError(errorText(e))
    }
  }
  // Press and move to drag the mascot; a press that stays put is a click.
  function movePress(event: PointerEvent<HTMLButtonElement>) {
    const from = press.current
    if (!from || !(event.buttons & 1)) return
    if (!from.dragged && Math.hypot(event.screenX - from.x, event.screenY - from.y) < 5) return
    from.dragged = true
    void api()?.moveCompanion?.('move').catch(() => {})
  }
  function endPress() { void api()?.moveCompanion?.('end').catch(() => {}) }
  async function chooseScreen() {
    setError(''); setDestination(null)
    try {
      const available = await api()?.companionDisplays?.()
      if (!available?.length) throw new Error('Screen capture is available in the Monaw desktop app.')
      setDisplays(available)
      setDisplayId(available.some(d => d.id === displayId) ? displayId : available[0].id)
    } catch (e) { setError(errorText(e)) }
  }
  async function capture() {
    if (capturing || busy) return
    setCapturing(true); setError('')
    try {
      const captured = await api()?.captureCompanionScreen?.(displayId)
      if (!captured) throw new Error('Screen capture unavailable.')
      showSnapshot(captured); setDisplays([])
      if (!draft.trim()) setDraft('Help me understand what’s on this screen.')
    } catch (e) { setError(errorText(e)) }
    finally { setCapturing(false) }
  }
  function appendAnswer(delta: string) {
    setLines(current => {
      const last = current[current.length - 1]
      return last?.role === 'assistant'
        ? [...current.slice(0, -1), { ...last, text: last.text + delta }]
        : [...current, { role: 'assistant', text: delta }]
    })
  }
  async function send() {
    if (sending.current || !canSend) return
    sending.current = true; setBusy(true); setError(''); setNeedsAttention(false)
    setStatus('Connecting…')
    const message = draft.trim()
    const shared = snapshot && picture ? { snapshot, area, picture } : null
    const createdNow = conversationId === null
    const screenAtSend = forgotten.current
    const attachments: UploadedAttachment[] = []
    let id = conversationId
    // Nothing was sent: keep the question and the picture, and leave no copy of either behind.
    const giveBack = async (reason: string) => {
      setError(reason); setStatus('Not sent · try again')
      currentRun.current = ''; sending.current = false; setBusy(false)
      if (shared) void loadDestination()
      if (createdNow && id) { setConversationId(null); await deleteConversation(id).catch(() => {}) }
      else await Promise.all(attachments.map(item => discardUpload(item.id).catch(() => {})))
    }
    try {
      id ??= (await createConversation('Companion · ' + message.slice(0, 50))).id
      setConversationId(id)
      if (shared && destination) {
        // Upload only after Send, through the same authenticated attachment API as chat.
        // Decode locally: fetching data: URLs is intentionally blocked by the desktop CSP.
        const binary = atob(shared.picture.dataUrl.split(',', 2)[1])
        const bytes = Uint8Array.from(binary, character => character.charCodeAt(0))
        attachments.push(await uploadAttachment(new File([bytes], 'screen-snapshot.png', { type: 'image/png' }), id,
          { kind: 'screen_snapshot', shared_with: destination.key, allow_tools: allowTools && destination.tools }))
      }
      const runId = newRunId()
      currentRun.current = runId
      let accepted = false
      const accept = () => {
        if (accepted) return
        accepted = true
        setDraft(''); showSnapshot(null)
        if (shared && forgotten.current === screenAtSend) setSentSnapshot({ snapshot: shared.snapshot, area: shared.area })
        setLines(current => [...current, { role: 'user', text: message + (shared ? ' · Snapshot shared' : '') }])
      }
      const attention = (message: string) => { setNeedsAttention(true); setStatus(message) }
      cancelStream.current = startChatStream({ message, conversationId: id, attachments, runId }, {
        onTurnStarted: accept,
        onToken: delta => { accept(); appendAnswer(delta) },
        onToolStart: ({ tool }) => setStatus(`Working · ${tool}`),
        onToolEnd: () => setStatus('Thinking…'),
        onDone: data => {
          accept()
          if (data.conversation_id) setConversationId(data.conversation_id)
          if (data.summary) setLines(current => current[current.length - 1]?.role === 'assistant'
            ? [...current.slice(0, -1), { role: 'assistant', text: data.summary! }]
            : [...current, { role: 'assistant', text: data.summary! }])
          // The saved reply already explains the problem, so do not say it twice.
          setError(current => current && data.summary?.includes(current) ? '' : current)
          setBusy(false); sending.current = false; currentRun.current = ''
          setStatus(data.status === 'paused' ? 'Paused · continue in Monaw' : data.status === 'error' ? 'Needs attention in Monaw' : '')
          if (data.status === 'paused' || data.status === 'error') setNeedsAttention(true)
        },
        onError: reason => {
          setError(reason); setStatus('Connection interrupted · check Monaw or stop')
          if (accepted) setNeedsAttention(true)
          // Losing the stream does not prove that the task stopped. Reconcile before allowing a new send.
          void fetchChatRuns().then(runs => {
            if (currentRun.current !== runId) return
            if (runs.some(run => run.run_id === runId)) { accept(); setNeedsAttention(true) }
            else if (!accepted) void giveBack(reason)
            else { currentRun.current = ''; sending.current = false; setBusy(false) }
          }).catch(() => {})
        },
        onApprovalRequired: () => attention('Approval needed · open Monaw'),
        onAccessGrantRequired: () => attention('Access needed · open Monaw'),
        onUserInputRequired: () => attention('Your input is needed · open Monaw'),
        onThinking: () => setStatus('Thinking…'),
        onProgress: (content, notice) => {
          accept()
          // Each reply states its own limit, as in the main window.
          if (notice) setLines(current => current.slice(current.map(line => line.role).lastIndexOf('user') + 1).some(line => line.text === content)
            ? current : [...current, { role: 'notice', text: content }])
          else setStatus('Working…')
        },
      })
      setStatus('Thinking…')
    } catch (e) { await giveBack(errorText(e)) }
  }
  async function stop() {
    if (!currentRun.current) return
    try {
      const stopped = await stopChatRun(currentRun.current)
      if (!stopped) throw new Error('Stop was not confirmed. Open Monaw to check the task.')
      cancelStream.current?.(); currentRun.current = ''; sending.current = false
      setBusy(false); setStatus('Stopped · history is in Monaw'); setNeedsAttention(true)
    } catch (e) { setError(errorText(e)) }
  }
  function openMain() { void api()?.openMainFromCompanion?.(conversationId ?? '').catch(e => setError(errorText(e))) }
  const destinationNote = destinationError || destination?.problem
    ? <div className="companion-destination companion-destination--problem" role="alert">
      <p>{destinationError || destination?.problem}</p>
      <div><button type="button" className="companion-text-btn" onClick={() => void loadDestination()}>Check again</button>
        <button type="button" className="companion-text-btn" onClick={openMain}>Open Monaw</button></div>
    </div>
    : <p className="companion-destination" role="status">{destination ? <>Goes to <strong>{destinationLabel(destination)}</strong></> : 'Checking your model…'}</p>
  const ready = Boolean(destination && !destination.problem)
  const canSend = Boolean(draft.trim()) && !busy && !capturing && (!snapshot || (ready && Boolean(picture)))
  function newChat() {
    setConversationId(null); setLines([]); forgetScreen(); setDraft(''); setError(''); setNeedsAttention(false); setStatus('')
  }
  return <main ref={root} className={`companion ${expanded ? 'companion--expanded' : ''}`}>
    {expanded && <section ref={panel} className={`companion-panel ${chatting ? 'companion-panel--chat' : ''} ${open ? '' : 'companion-panel--closing'}`} aria-label="Monaw companion chat">
      <header className="companion-header">
        <div><strong>Monaw</strong><span role="status">{status}</span></div>
        {chatting && <button type="button" className="companion-icon-btn" disabled={busy || capturing} onClick={newChat} aria-label="New companion chat" title="New chat"><Icon name="add" size={16} /></button>}
        <button type="button" className="companion-icon-btn" aria-label="Open full Monaw" title="Open full Monaw" onClick={openMain}><Icon name="external" size={16} /></button>
        <button type="button" className="companion-icon-btn" aria-label="Collapse companion" title="Collapse" onClick={() => void toggle(false)}><Icon name="minus" size={16} /></button>
      </header>
      <div ref={transcript} className={`companion-transcript ${sharing ? 'companion-transcript--sharing' : ''}`} role="log" aria-label="Conversation">
        {lines.map((line, i) => <div key={i} className={`companion-line companion-line--${line.role}`}>{line.text}</div>)}
      </div>
      {needsAttention && <button type="button" className="companion-attention" onClick={openMain}>Continue this task in Monaw <Icon name="external" size={14} /></button>}
      {error && <p className="companion-error" role="alert">{error}</p>}
      {sharing && <div className="companion-share">
      {displays.length > 0 && <div className="companion-screen-picker">
        <label>Screen to share<select aria-label="Screen to share" value={displayId} onChange={e => setDisplayId(e.target.value)}>{displays.map(d => <option key={d.id} value={d.id}>{d.label}</option>)}</select></label>
        {destinationNote}
        <p>Takes one picture for you to review. Monaw hides the password managers and terminals it recognizes, and never records in the background.</p>
        <div><button type="button" className="companion-text-btn" onClick={() => void capture()} disabled={capturing || busy || !ready}>{capturing ? 'Capturing…' : 'Take snapshot'}</button><button type="button" className="companion-text-btn" onClick={() => setDisplays([])} disabled={capturing}>Cancel</button></div>
      </div>}
      {snapshot && <figure className="companion-snapshot"><button type="button" className="companion-snapshot-preview" aria-label="Review snapshot at full size" onClick={() => reviewDialog.current?.showModal()}><img src={picture?.dataUrl ?? snapshot.dataUrl} alt="Screen snapshot to review before sending" /></button><figcaption>{ready && destinationNote}<p>Not sent yet. {hiddenWindowsText(snapshot.hiddenWindows)}</p></figcaption>
        <div className="companion-picture"><p>{picture ? `${area ? 'Part of the screen' : 'Whole screen'}, sent at ${picture.width} × ${picture.height}.${picture.readable ? '' : ' Small text may be unreadable: choose an area, or make it sharper.'}` : 'Preparing the picture…'}</p>
          <div><button type="button" className="companion-text-btn" disabled={busy} onClick={() => reviewDialog.current?.showModal()}>Choose an area</button>
            <label><input type="checkbox" className="check-box" checked={sharp} disabled={busy} onChange={e => setSharp(e.target.checked)} />Sharper · may use more tokens</label></div></div>
        {!ready && destinationNote}
        {ready && <label className="companion-allow"><input type="checkbox" className="check-box" checked={allowTools && destination!.tools} disabled={busy || !destination!.tools} onChange={e => setAllowTools(e.target.checked)} />
          <span>Let Monaw use tools for this request<small>{!destination!.tools ? 'This model can only chat.' : allowTools ? 'Your approval settings still apply.' : 'Off: Monaw only looks at the snapshot and answers.'}</small></span></label>}
        <button type="button" className="companion-icon-btn" aria-label="Remove screen snapshot" disabled={busy} onClick={() => showSnapshot(null)}><Icon name="close" size={14} /></button></figure>}
      </div>}
      {snapshot && <SnapshotReview dialog={reviewDialog} source={snapshot.dataUrl} picture={picture} area={area} onArea={setArea} />}
      {sentSnapshot && !sharing && !busy && <div className="companion-again"><button type="button" className="companion-text-btn" onClick={() => { setDestination(null); showSnapshot(sentSnapshot.snapshot, sentSnapshot.area) }}>Share the last snapshot again</button></div>}
      <form className="companion-composer" onSubmit={e => { e.preventDefault(); void send() }}>
        <textarea ref={input} aria-label="Message Monaw" placeholder="What can I help with?" value={draft} disabled={busy || capturing} rows={2}
          onChange={e => setDraft(e.target.value)} onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() }
          }} />
        <div className="companion-composer-actions">
          <button type="button" className="companion-icon-btn" aria-label="Help with this screen" title="Help with this screen" onClick={() => void chooseScreen()} disabled={busy || capturing}><Icon name="desktop" size={16} /></button>
          {busy ? <button type="button" className="companion-send" aria-label="Stop task" onClick={() => void stop()}><Icon name="stop" size={14} /></button>
            : <button type="submit" className="companion-send" aria-label="Send message" disabled={!canSend}><Icon name="arrow-up" size={16} /></button>}
        </div>
      </form>
    </section>}
    <div className="companion-dock">
      <button ref={mascot} type="button" className="companion-mascot" aria-label={open ? 'Collapse Monaw companion' : 'Talk to Monaw'} title="Drag to move"
        onPointerDown={e => {
          if (e.button !== 0) return
          press.current = { x: e.screenX, y: e.screenY, dragged: false }
          e.currentTarget.setPointerCapture?.(e.pointerId)
          void api()?.moveCompanion?.('start').catch(() => {})
        }}
        onPointerMove={movePress} onPointerUp={endPress} onPointerCancel={() => { press.current = null; endPress() }}
        onClick={() => { const dragged = press.current?.dragged; press.current = null; if (!dragged) void toggle(!wanted.current) }}>
        <picture><source media="(prefers-reduced-motion: reduce)" srcSet={still} /><img src={busy ? thinking : idle} alt="" draggable={false} /></picture>
        <span className={`companion-dot ${busy ? 'companion-dot--busy' : ''}`} />
      </button>
      <button type="button" className="companion-hide" aria-label="Close companion and return to Monaw" title="Close and return to Monaw" onClick={() => { forgetScreen(); void api()?.closeCompanion?.().catch(e => setError(errorText(e))) }}><Icon name="close" size={16} /></button>
    </div>
  </main>
}
