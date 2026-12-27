import { useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'
import { Icon } from '../../components/ui/Icon'
import type { Area, Picture } from './snapshotPicture'

const MIN_SIDE = 0.05
const STEP = 0.02
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

/** The exact picture that would be sent, and a way to send only part of the screen. */
export function SnapshotReview({ dialog, source, picture, area, onArea }: {
  dialog: RefObject<HTMLDialogElement>
  source: string
  picture: Picture | null
  area: Area | null
  onArea: (area: Area | null) => void
}) {
  const [choosing, setChoosing] = useState<Area | null>(null)
  const start = useRef<{ x: number; y: number } | null>(null)

  const point = (event: PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    return { x: clamp((event.clientX - box.left) / box.width, 0, 1), y: clamp((event.clientY - box.top) / box.height, 0, 1) }
  }
  const drag = (event: PointerEvent<HTMLElement>) => {
    if (!start.current) return
    const from = start.current
    const to = point(event)
    const width = Math.max(MIN_SIDE, Math.abs(to.x - from.x))
    const height = Math.max(MIN_SIDE, Math.abs(to.y - from.y))
    setChoosing({ width, height, x: clamp(Math.min(from.x, to.x), 0, 1 - width), y: clamp(Math.min(from.y, to.y), 0, 1 - height) })
  }
  const onKeyDown = (event: KeyboardEvent) => {
    const across = event.key === 'ArrowRight' ? STEP : event.key === 'ArrowLeft' ? -STEP : 0
    const down = event.key === 'ArrowDown' ? STEP : event.key === 'ArrowUp' ? -STEP : 0
    if (!choosing || (!across && !down)) return
    event.preventDefault()
    setChoosing(event.shiftKey
      ? { ...choosing, width: clamp(choosing.width + across, MIN_SIDE, 1 - choosing.x), height: clamp(choosing.height + down, MIN_SIDE, 1 - choosing.y) }
      : { ...choosing, x: clamp(choosing.x + across, 0, 1 - choosing.width), y: clamp(choosing.y + down, 0, 1 - choosing.height) })
  }
  const percent = (value: number) => `${value * 100}%`

  return <dialog ref={dialog} className="companion-review" aria-label="Review screen snapshot" onClose={() => setChoosing(null)}>
    <header><strong>{choosing ? 'Choose an area' : 'Review snapshot'}</strong><button type="button" className="companion-icon-btn" aria-label="Close snapshot review" onClick={() => dialog.current?.close()}><Icon name="close" size={16} /></button></header>
    <p>{choosing ? 'Drag over the part to share. Or use the arrow keys to move it, and Shift with the arrow keys to resize it.'
      : 'This is the exact picture Monaw would send. It has not been sent.'}</p>
    <div>
      {choosing
        ? <div className="companion-area" role="group" aria-label="Area to share" tabIndex={0} onKeyDown={onKeyDown}
          onPointerDown={event => { event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture?.(event.pointerId); start.current = point(event) }}
          onPointerMove={drag} onPointerUp={() => { start.current = null }} onPointerCancel={() => { start.current = null }}>
          <img src={source} alt="Whole screen" draggable={false} />
          <span style={{ left: percent(choosing.x), top: percent(choosing.y), width: percent(choosing.width), height: percent(choosing.height) }} />
        </div>
        : picture && <img src={picture.dataUrl} alt="Full-size screen snapshot" />}
    </div>
    <footer>
      {choosing ? <>
        <button type="button" className="companion-text-btn" onClick={() => { onArea(choosing); setChoosing(null) }}>Use this area</button>
        <button type="button" className="companion-text-btn" onClick={() => setChoosing(null)}>Cancel</button>
      </> : <>
        <button type="button" className="companion-text-btn" onClick={() => dialog.current?.close()}>Back to message</button>
        <button type="button" className="companion-text-btn" onClick={() => setChoosing(area ?? { x: 0.25, y: 0.25, width: 0.5, height: 0.5 })}>Choose an area</button>
        {area && <button type="button" className="companion-text-btn" onClick={() => onArea(null)}>Whole screen</button>}
      </>}
    </footer>
  </dialog>
}
