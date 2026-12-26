import { useEffect, useRef, useState } from 'react'
import idle from '../../assets/mascots/idle.webp'
import thinking from '../../assets/mascots/thinking.webp'
import still from '../../assets/mascots/mascot.png'
import { Icon } from '../../components/ui/Icon'
import { startChatStream } from '../../lib/api/chatStream'
import { createConversation, deleteConversation } from '../../lib/api/conversations'
import { destinationLabel, fetchScreenDestination, type ScreenDestination } from '../../lib/api/screen'
import { discardUpload, uploadAttachment } from '../../lib/api/uploads'
import type { UploadedAttachment } from '../../lib/api/types'
import { SnapshotReview } from './SnapshotReview'
import { renderPicture, type Area, type Picture } from './snapshotPicture'
import { fetchChatRuns, newRunId, stopChatRun } from '../../lib/api/steering'
import { subscribeThemeSync } from '../../lib/theme'
import './companion.css'

type Snapshot = { dataUrl: string; displayId: string; capturedAt: string; hiddenWindows: number | null }
type Line = { role: 'user' | 'assistant' | 'notice'; text: string }
const api = () => window.electronAPI
const errorText = (e: unknown) => e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']*': (Error: )?/, '') : String(e)

function hiddenWindowsText(count: number | null) {
  if (count === null) return 'Monaw can’t hide private windows on this system. Check the preview before sending.'
  if (!count) return 'No password or terminal windows were found. Check the preview for anything private.'
  return `${count === 1 ? '1 private window is' : `${count} private windows are`} hidden. Check the preview for anything else.`
}

export default function Companion() {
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
  const [status, setStatus] = useState('Here when you need me')
  const [lines, setLines] = useState<Line[]>([])
  const [conversationId, setConversationId] = useState<string | null>(null)
  const [needsAttention, setNeedsAttention] = useState(false)
  const cancelStream = useRef<(() => void) | null>(null)
  const currentRun = useRef('')
  const sending = useRef(false)
  // Counts how often the screen was forgotten, so a message still on its way cannot bring its picture back.
  const forgotten = useRef(0)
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
  async function toggle(open: boolean) {
    try {
      await api()?.expandCompanion?.(open)
      setExpanded(open)
      if (!open) forgetScreen()
      else setTimeout(() => input.current?.focus(), 0)
    } catch (e) { setError(errorText(e)) }
  }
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
          setStatus(data.status === 'paused' ? 'Paused · continue in Monaw' : data.status === 'error' ? 'Needs attention in Monaw' : 'Here when you need me')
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
  return <main className={`companion ${expanded ? 'companion--expanded' : ''}`}>
    {expanded && <section className="companion-panel" aria-label="Monaw companion chat">
      <header className="companion-header">
        <div><strong>Monaw</strong><span>Right here, with you.</span></div>
        <button type="button" className="companion-icon-btn" aria-label="Open full Monaw" title="Open full Monaw" onClick={openMain}><Icon name="external" size={16} /></button>
        <button type="button" className="companion-icon-btn" aria-label="Collapse companion" onClick={() => void toggle(false)}><Icon name="minus" size={16} /></button>
      </header>
      <div className="companion-privacy"><span />No background screen recording</div>
      <div ref={transcript} className={`companion-transcript ${sharing ? 'companion-transcript--sharing' : ''}`} role="log" aria-label="Conversation">
        {!lines.length && <div className="companion-welcome"><p>A little help,<br />right when you need it.</p><span>Ask a question, or share a snapshot of what you’re working on.</span></div>}
        {lines.map((line, i) => <div key={i} className={`companion-line companion-line--${line.role}`}>{line.text}</div>)}
      </div>
      {needsAttention && <button type="button" className="companion-attention" onClick={openMain}>Continue this task in Monaw <Icon name="external" size={14} /></button>}
      {error && <p className="companion-error" role="alert">{error}</p>}
      {sharing && <div className="companion-share">
      {displays.length > 0 && <div className="companion-screen-picker">
        <label>Screen to share<select aria-label="Screen to share" value={displayId} onChange={e => setDisplayId(e.target.value)}>{displays.map(d => <option key={d.id} value={d.id}>{d.label}</option>)}</select></label>
        {destinationNote}
        <p>Takes one picture for you to review. Monaw hides the password managers and terminals it recognizes.</p>
        <div><button type="button" className="companion-text-btn" onClick={() => void capture()} disabled={capturing || busy || !ready}>{capturing ? 'Capturing…' : 'Take snapshot'}</button><button type="button" className="companion-text-btn" onClick={() => setDisplays([])} disabled={capturing}>Cancel</button></div>
      </div>}
      {snapshot && <figure className="companion-snapshot"><button type="button" className="companion-snapshot-preview" aria-label="Review snapshot at full size" onClick={() => reviewDialog.current?.showModal()}><img src={picture?.dataUrl ?? snapshot.dataUrl} alt="Screen snapshot to review before sending" /></button><figcaption>{ready && destinationNote}<p>Not sent yet. {hiddenWindowsText(snapshot.hiddenWindows)}</p></figcaption>
        <div className="companion-picture"><p>{picture ? `${area ? 'Part of the screen' : 'Whole screen'}, sent at ${picture.width} × ${picture.height}.${picture.readable ? '' : ' Small text may be unreadable: choose an area, or make it sharper.'}` : 'Preparing the picture…'}</p>
          <div><button type="button" className="companion-text-btn" disabled={busy} onClick={() => reviewDialog.current?.showModal()}>Choose an area</button>
            <label><input type="checkbox" checked={sharp} disabled={busy} onChange={e => setSharp(e.target.checked)} />Sharper · may use more tokens</label></div></div>
        {!ready && destinationNote}
        {ready && <label className="companion-allow"><input type="checkbox" checked={allowTools && destination!.tools} disabled={busy || !destination!.tools} onChange={e => setAllowTools(e.target.checked)} />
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
          <button type="button" className="companion-text-btn" onClick={() => void chooseScreen()} disabled={busy || capturing}><Icon name="desktop" size={14} />Help with this screen</button>
          {busy ? <button type="button" className="companion-send" aria-label="Stop task" onClick={() => void stop()}><Icon name="stop" size={14} /></button>
            : <button type="submit" className="companion-send" aria-label="Send message" disabled={!canSend}><Icon name="arrow-up" size={16} /></button>}
        </div>
      </form>
      <footer className="companion-panel-footer"><span role="status">{status}</span><button type="button" className="companion-icon-btn" disabled={busy || capturing} onClick={() => { setConversationId(null); setLines([]); forgetScreen(); setDraft(''); setError(''); setNeedsAttention(false); setStatus('Here when you need me') }} aria-label="New companion chat"><Icon name="add" size={14} /></button></footer>
    </section>}
    <div className="companion-dock">
      <div className="companion-drag" title="Drag to move" aria-hidden="true"><Icon name="drag" size={16} /></div>
      <button type="button" className="companion-mascot" aria-label={expanded ? 'Collapse Monaw companion' : 'Talk to Monaw'} onClick={() => void toggle(!expanded)}>
        <picture><source media="(prefers-reduced-motion: reduce)" srcSet={still} /><img src={busy ? thinking : idle} alt="" draggable={false} /></picture>
        <span className={`companion-dot ${busy ? 'companion-dot--busy' : ''}`} />
      </button>
      <button type="button" className="companion-hide companion-icon-btn" aria-label="Close companion and return to Monaw" title="Close and return to Monaw" onClick={() => { forgetScreen(); void api()?.closeCompanion?.().catch(e => setError(errorText(e))) }}><Icon name="close" size={12} /></button>
    </div>
  </main>
}
