import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react'
import { getThemePortalContainer } from '../../lib/portal'

const DAYS_ABBR = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']
const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

interface DateSel {
  y: number
  mo: number
  d: number
}

function parse(v: string): (DateSel & { h: number; mi: number }) | null {
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/)
  if (!m) return null
  return { y: +m[1], mo: +m[2], d: +m[3], h: +m[4], mi: +m[5] }
}

function fmt(y: number, mo: number, d: number, h: number, mi: number): string {
  return (
    `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` +
    `T${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`
  )
}

function daysInMonth(y: number, mo: number) {
  return new Date(y, mo, 0).getDate()
}
function firstWeekDay(y: number, mo: number) {
  return new Date(y, mo - 1, 1).getDay()
}

interface Props {
  value: string // "YYYY-MM-DDTHH:mm" or ""
  onChange: (v: string) => void
}

export function DateTimePicker({ value, onChange }: Props) {
  const popupId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [dropPos, setDropPos] = useState<{ top: number; left: number } | null>(null)

  const today = new Date()
  const initial = parse(value)

  const [vy, setVy] = useState(initial?.y ?? today.getFullYear())
  const [vm, setVm] = useState(initial?.mo ?? today.getMonth() + 1)
  const [sel, setSel] = useState<DateSel | null>(
    initial ? { y: initial.y, mo: initial.mo, d: initial.d } : null,
  )
  const [h, setH] = useState(initial?.h ?? 9)
  const [mi, setMi] = useState(initial?.mi ?? 0)
  const [hourText, setHourText] = useState(() => String(initial?.h ?? 9).padStart(2, '0'))
  const [minuteText, setMinuteText] = useState(() => String(initial?.mi ?? 0).padStart(2, '0'))

  useEffect(() => {
    const p = parse(value)
    if (p) {
      setVy(p.y)
      setVm(p.mo)
      setSel({ y: p.y, mo: p.mo, d: p.d })
      setH(p.h)
      setMi(p.mi)
      setHourText(String(p.h).padStart(2, '0'))
      setMinuteText(String(p.mi).padStart(2, '0'))
    } else {
      setSel(null)
    }
  }, [value])

  useLayoutEffect(() => {
    if (!open) {
      setDropPos(null)
      return
    }
    const place = () => {
      const rect = triggerRef.current?.getBoundingClientRect()
      if (!rect) return
      const width = 272
      const height = popupRef.current?.offsetHeight ?? 320
      const margin = 8
      const spaceBelow = window.innerHeight - rect.bottom - margin
      const spaceAbove = rect.top - margin
      const dropUp = height > spaceBelow && spaceAbove > spaceBelow
      const top = dropUp
        ? Math.max(margin, rect.top - height - 4)
        : Math.min(rect.bottom + 4, Math.max(margin, window.innerHeight - height - margin))
      const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin))
      setDropPos({ top, left })
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open, vy, vm])

  useEffect(() => {
    if (!open) return
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (!triggerRef.current?.contains(target) && !popupRef.current?.contains(target)) {
        setOpen(false)
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) {
        e.stopPropagation()
        e.preventDefault()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    window.addEventListener('pointerdown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown, true)
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [open])

  const prevMonth = () =>
    vm === 1 ? (setVm(12), setVy((y) => y - 1)) : setVm((m) => m - 1)
  const nextMonth = () =>
    vm === 12 ? (setVm(1), setVy((y) => y + 1)) : setVm((m) => m + 1)

  const pickDay = (d: number) => {
    const next: DateSel = { y: vy, mo: vm, d }
    setSel(next)
    onChange(fmt(next.y, next.mo, next.d, h, mi))
  }

  const updateTime = (newH: number, newMi: number) => {
    if (!Number.isFinite(newH) || !Number.isFinite(newMi)) return
    const ch = Math.min(23, Math.max(0, Math.trunc(newH)))
    const cm = Math.min(59, Math.max(0, Math.trunc(newMi)))
    setH(ch)
    setMi(cm)
    if (sel) onChange(fmt(sel.y, sel.mo, sel.d, ch, cm))
  }

  const handleHourChange = (raw: string) => {
    setHourText(raw)
    if (raw.trim() === '') return
    const parsed = Number(raw)
    if (Number.isFinite(parsed)) updateTime(parsed, mi)
  }

  const handleMinuteChange = (raw: string) => {
    setMinuteText(raw)
    if (raw.trim() === '') return
    const parsed = Number(raw)
    if (Number.isFinite(parsed)) updateTime(h, parsed)
  }

  const display = value
    ? (() => {
        try {
          return new Date(`${value}:00`).toLocaleString([], {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
          })
        } catch {
          return value
        }
      })()
    : null

  const dim = daysInMonth(vy, vm)
  const firstDay = firstWeekDay(vy, vm)
  const portalContainer = getThemePortalContainer(triggerRef.current)

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-label="Date and time"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popupId : undefined}
        onClick={() => setOpen((current) => !current)}
        className="st-select"
      >
        <span className="flex min-w-0 items-center gap-2">
          <Calendar size={13} className="shrink-0" style={{ color: 'var(--st-text-faint)' }} aria-hidden="true" />
          <span
            className="truncate text-left tabular-nums"
            style={{ color: display ? 'var(--st-text)' : 'var(--st-text-faint)' }}
          >
            {display ?? 'Pick date and time…'}
          </span>
        </span>
      </button>

      {open && createPortal(
        <div
          ref={popupRef}
          id={popupId}
          role="dialog"
          aria-label="Choose date and time"
          style={{
            position: 'fixed',
            top: dropPos?.top ?? -9999,
            left: dropPos?.left ?? -9999,
            width: 272,
            visibility: dropPos ? 'visible' : 'hidden',
          }}
          className="st-menu z-[200] p-3"
        >
          <div className="mb-3 flex items-center justify-between">
            <button
              type="button"
              onClick={prevMonth}
              className="st-btn st-btn-ghost st-btn-icon st-btn-sm"
              aria-label="Previous month"
            >
              <ChevronLeft size={14} aria-hidden="true" />
            </button>
            <span className="st-label tabular-nums">
              {MONTH_NAMES[vm - 1]} {vy}
            </span>
            <button
              type="button"
              onClick={nextMonth}
              className="st-btn st-btn-ghost st-btn-icon st-btn-sm"
              aria-label="Next month"
            >
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          </div>

          <div className="mb-1 grid grid-cols-7">
            {DAYS_ABBR.map((d) => (
              <div
                key={d}
                className="flex h-6 items-center justify-center text-[10px] font-medium"
                style={{ color: 'var(--st-text-faint)' }}
              >
                {d}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-y-0.5">
            {Array.from({ length: firstDay }).map((_, i) => (
              <div key={`e${i}`} />
            ))}

            {Array.from({ length: dim }).map((_, i) => {
              const d = i + 1
              const isSel = sel?.d === d && sel.mo === vm && sel.y === vy
              const isToday =
                d === today.getDate() &&
                vm === today.getMonth() + 1 &&
                vy === today.getFullYear()
              return (
                <button
                  key={d}
                  type="button"
                  aria-pressed={isSel}
                  onClick={() => pickDay(d)}
                  className="flex h-7 w-full items-center justify-center rounded-md text-xs font-medium tabular-nums transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--st-focus)]"
                  style={
                    isSel
                      ? { background: 'var(--st-accent)', color: 'var(--st-on-accent)' }
                      : isToday
                        ? { color: 'var(--st-accent-text)', boxShadow: 'inset 0 0 0 1px var(--st-accent-border)' }
                        : { color: 'var(--st-text-muted)' }
                  }
                >
                  {d}
                </button>
              )
            })}
          </div>

          <div className="st-divider-t mt-3 flex items-center gap-2 pt-3">
            <span className="st-hint shrink-0">Time</span>
            <div className="flex items-center gap-1">
              <input
                type="number"
                min={0}
                max={23}
                value={hourText}
                onChange={(e) => handleHourChange(e.target.value)}
                onBlur={() => setHourText(String(h).padStart(2, '0'))}
                className="st-input st-input-number st-time-input tabular-nums"
                aria-label="Hour"
              />
              <span className="st-hint font-semibold">:</span>
              <input
                type="number"
                min={0}
                max={59}
                value={minuteText}
                onChange={(e) => handleMinuteChange(e.target.value)}
                onBlur={() => setMinuteText(String(mi).padStart(2, '0'))}
                className="st-input st-input-number st-time-input tabular-nums"
                aria-label="Minute"
              />
            </div>
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                triggerRef.current?.focus()
              }}
              className="st-btn st-btn-secondary ml-auto"
            >
              Done
            </button>
          </div>
        </div>,
        portalContainer,
      )}
    </div>
  )
}
