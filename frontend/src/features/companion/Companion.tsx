import { useEffect, useRef, useState } from 'react'
import idle from '../../assets/mascots/idle.webp'
import thinking from '../../assets/mascots/thinking.webp'
import still from '../../assets/mascots/mascot.png'
import { Icon } from '../../components/ui/Icon'
import { startChatStream } from '../../lib/api/chatStream'
import { createConversation } from '../../lib/api/conversations'
import { uploadAttachment } from '../../lib/api/uploads'
import { fetchChatRuns, newRunId, stopChatRun } from '../../lib/api/steering'
import { subscribeThemeSync } from '../../lib/theme'
import './companion.css'

type Snapshot = { dataUrl: string; displayId: string; capturedAt: string }
type Line = { role: 'user' | 'assistant' | 'notice'; text: string }
const api = () => window.electronAPI

export default function Companion() {
  const [expanded, setExpanded] = useState(false)
  const [draft, setDraft] = useState('')
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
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
  const transcript = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const reviewDialog = useRef<HTMLDialogElement>(null)
  useEffect(() => subscribeThemeSync({}), [])
  useEffect(() => {
    document.body.classList.add('companion-body')
    const unsubscribe = api()?.onCompanionHidden?.(() => { setSnapshot(null); setDisplays([]) })
    return () => { document.body.classList.remove('companion-body'); cancelStream.current?.(); unsubscribe?.() }
  }, [])
  useEffect(() => { transcript.current?.scrollTo?.(0, transcript.current.scrollHeight) }, [lines, status])

  async function toggle(open: boolean) {
    try {
      await api()?.expandCompanion?.(open)
      setExpanded(open)
      if (!open) { setSnapshot(null); setDisplays([]) }
      else setTimeout(() => input.current?.focus(), 0)
    } catch (e) { setError(String(e)) }
  }
  async function chooseScreen() {
    setError('')
    try {
      const available = await api()?.companionDisplays?.()
      if (!available?.length) throw new Error('Screen capture is available in the Monaw desktop app.')
      setDisplays(available)
      setDisplayId(available.some(d => d.id === displayId) ? displayId : available[0].id)
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }
  async function capture() {
    if (capturing || busy) return
    setCapturing(true); setError('')
    try {
      const captured = await api()?.captureCompanionScreen?.(displayId)
      if (!captured) throw new Error('Screen capture unavailable.')
      setSnapshot(captured); setDisplays([])
      if (!draft.trim()) setDraft('Help me understand what’s on this screen.')
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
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
    if (sending.current || busy || capturing || !draft.trim()) return
    sending.current = true; setBusy(true); setError(''); setNeedsAttention(false)
    setStatus('Connecting…')
    const message = draft.trim()
    const selectedSnapshot = snapshot
    try {
      const id = conversationId ?? (await createConversation('Companion · ' + message.slice(0, 50))).id
      setConversationId(id)
      const attachments = []
      if (selectedSnapshot) {
        // Upload only after Send, through the same authenticated attachment API as chat.
        // Decode locally: fetching data: URLs is intentionally blocked by the desktop CSP.
        const binary = atob(selectedSnapshot.dataUrl.split(',', 2)[1])
        const bytes = Uint8Array.from(binary, character => character.charCodeAt(0))
        attachments.push(await uploadAttachment(new File([bytes], 'screen-snapshot.png', { type: 'image/png' }), id))
      }
      setDraft(''); setSnapshot(null)
      setLines(current => [...current, { role: 'user', text: message + (selectedSnapshot ? ' · Screen attached' : '') }])
      const runId = newRunId()
      currentRun.current = runId
      const attention = (message: string) => { setNeedsAttention(true); setStatus(message) }
      cancelStream.current = startChatStream({ message, conversationId: id, attachments, runId }, {
        onToken: appendAnswer,
        onToolStart: ({ tool }) => setStatus(`Working · ${tool}`),
        onToolEnd: () => setStatus('Thinking…'),
        onDone: data => {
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
        onError: message => {
          setError(message); setNeedsAttention(true); setStatus('Connection interrupted · check Monaw or stop')
          // Losing the stream does not prove that the task stopped. Reconcile before allowing a new send.
          void fetchChatRuns().then(runs => {
            if (currentRun.current !== runId) return
            if (!runs.some(run => run.run_id === runId)) {
              currentRun.current = ''; sending.current = false; setBusy(false)
            }
          }).catch(() => {})
        },
        onApprovalRequired: () => attention('Approval needed · open Monaw'),
        onAccessGrantRequired: () => attention('Access needed · open Monaw'),
        onUserInputRequired: () => attention('Your input is needed · open Monaw'),
        onThinking: () => setStatus('Thinking…'),
        onProgress: (content, notice) => {
          // Each reply states its own limit, as in the main window.
          if (notice) setLines(current => current.slice(current.map(line => line.role).lastIndexOf('user') + 1).some(line => line.text === content)
            ? current : [...current, { role: 'notice', text: content }])
          else setStatus('Working…')
        },
      })
      setStatus('Thinking…')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e)); setBusy(false); sending.current = false
      setStatus('Couldn’t send · try again')
    }
  }
  async function stop() {
    if (!currentRun.current) return
    try {
      const stopped = await stopChatRun(currentRun.current)
      if (!stopped) throw new Error('Stop was not confirmed. Open Monaw to check the task.')
      cancelStream.current?.(); currentRun.current = ''; sending.current = false
      setBusy(false); setStatus('Stopped · history is in Monaw'); setNeedsAttention(true)
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }
  function openMain() { void api()?.openMainFromCompanion?.(conversationId ?? '').catch(e => setError(String(e))) }
  return <main className={`companion ${expanded ? 'companion--expanded' : ''}`}>
    {expanded && <section className="companion-panel" aria-label="Monaw companion chat">
      <header className="companion-header">
        <div><strong>Monaw</strong><span>Right here, with you.</span></div>
        <button type="button" className="companion-icon-btn" aria-label="Open full Monaw" title="Open full Monaw" onClick={openMain}><Icon name="external" size={16} /></button>
        <button type="button" className="companion-icon-btn" aria-label="Collapse companion" onClick={() => void toggle(false)}><Icon name="minus" size={16} /></button>
      </header>
      <div className="companion-privacy"><span />No background screen recording</div>
      <div ref={transcript} className="companion-transcript" role="log" aria-label="Conversation">
        {!lines.length && <div className="companion-welcome"><p>A little help,<br />right when you need it.</p><span>Ask a question, or share a snapshot of what you’re working on.</span></div>}
        {lines.map((line, i) => <div key={i} className={`companion-line companion-line--${line.role}`}>{line.text}</div>)}
      </div>
      {needsAttention && <button type="button" className="companion-attention" onClick={openMain}>Continue this task in Monaw <Icon name="external" size={14} /></button>}
      {error && <p className="companion-error" role="alert">{error}</p>}
      {displays.length > 0 && <div className="companion-screen-picker">
        <label>Screen to share<select aria-label="Screen to share" value={displayId} onChange={e => setDisplayId(e.target.value)}>{displays.map(d => <option key={d.id} value={d.id}>{d.label}</option>)}</select></label>
        <p>Take one snapshot. Review it before sending to your selected model.</p>
        <div><button type="button" className="companion-text-btn" onClick={() => void capture()} disabled={capturing || busy}>{capturing ? 'Capturing…' : 'Take snapshot'}</button><button type="button" className="companion-text-btn" onClick={() => setDisplays([])} disabled={capturing}>Cancel</button></div>
      </div>}
      {snapshot && <figure className="companion-snapshot"><button type="button" className="companion-snapshot-preview" aria-label="Review snapshot at full size" onClick={() => reviewDialog.current?.showModal()}><img src={snapshot.dataUrl} alt="Screen snapshot to review before sending" /></button><figcaption>Snapshot · {new Date(snapshot.capturedAt).toLocaleTimeString()} · not sent</figcaption><button type="button" className="companion-icon-btn" aria-label="Remove screen snapshot" onClick={() => setSnapshot(null)}><Icon name="close" size={14} /></button></figure>}
      {snapshot && <dialog ref={reviewDialog} className="companion-review" aria-label="Review screen snapshot">
        <header><strong>Review snapshot</strong><button type="button" className="companion-icon-btn" aria-label="Close snapshot review" onClick={() => reviewDialog.current?.close()}><Icon name="close" size={16} /></button></header>
        <p>Scroll to inspect at full size. This snapshot has not been sent.</p>
        <div><img src={snapshot.dataUrl} alt="Full-size screen snapshot" /></div>
        <button type="button" className="companion-text-btn" onClick={() => reviewDialog.current?.close()}>Back to message</button>
      </dialog>}
      <form className="companion-composer" onSubmit={e => { e.preventDefault(); void send() }}>
        <textarea ref={input} aria-label="Message Monaw" placeholder="What can I help with?" value={draft} disabled={busy || capturing} rows={2}
          onChange={e => setDraft(e.target.value)} onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() }
          }} />
        <div className="companion-composer-actions">
          <button type="button" className="companion-text-btn" onClick={() => void chooseScreen()} disabled={busy || capturing}><Icon name="desktop" size={14} />Help with this screen</button>
          {busy ? <button type="button" className="companion-send" aria-label="Stop task" onClick={() => void stop()}><Icon name="stop" size={14} /></button>
            : <button type="submit" className="companion-send" aria-label="Send message" disabled={!draft.trim() || capturing}><Icon name="arrow-up" size={16} /></button>}
        </div>
      </form>
      <footer className="companion-panel-footer"><span role="status">{status}</span><button type="button" className="companion-icon-btn" disabled={busy || capturing} onClick={() => { setConversationId(null); setLines([]); setSnapshot(null); setDraft(''); setError(''); setNeedsAttention(false); setStatus('Here when you need me') }} aria-label="New companion chat"><Icon name="add" size={14} /></button></footer>
    </section>}
    <div className="companion-dock">
      <div className="companion-drag" title="Drag to move" aria-hidden="true"><Icon name="drag" size={16} /></div>
      <button type="button" className="companion-mascot" aria-label={expanded ? 'Collapse Monaw companion' : 'Talk to Monaw'} onClick={() => void toggle(!expanded)}>
        <picture><source media="(prefers-reduced-motion: reduce)" srcSet={still} /><img src={busy ? thinking : idle} alt="" draggable={false} /></picture>
        <span className={`companion-dot ${busy ? 'companion-dot--busy' : ''}`} />
      </button>
      <button type="button" className="companion-hide companion-icon-btn" aria-label="Close companion and return to Monaw" title="Close and return to Monaw" onClick={() => { setSnapshot(null); setDisplays([]); void api()?.closeCompanion?.().catch(e => setError(String(e))) }}><Icon name="close" size={12} /></button>
    </div>
  </main>
}
