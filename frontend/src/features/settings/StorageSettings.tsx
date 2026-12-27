import { useEffect, useRef, useState } from 'react'
import { Icon, Spinner } from '../../components/ui/Icon'
import { cleanStorage, fetchStorageUsage } from '../../lib/api/settings'
import type { StorageCategory, StorageUsage } from '../../lib/api/types'
import { formatBytes } from '../../lib/formatBytes'
import { Note, SettingsCard } from '../../components/ui/Panel'
import { MessageDialog } from '../../components/ui/MessageDialog'

// Living Ink: no decorative category rainbow. Use quiet ink/tone ramp from tokens.
const CATEGORY_OPACITY: Record<string, string> = {
  chats: 'var(--ink)',
  uploads: 'color-mix(in srgb, var(--ink) 78%, var(--ground))',
  activity: 'color-mix(in srgb, var(--ink) 64%, var(--ground))',
  logs: 'color-mix(in srgb, var(--ink) 52%, var(--ground))',
  outputs: 'var(--accent)',
  legacy_browser: 'color-mix(in srgb, var(--ink-2) 85%, var(--ground))',
  app_cache: 'color-mix(in srgb, var(--ink-2) 70%, var(--ground))',
  legacy_speech: 'color-mix(in srgb, var(--ink-2) 55%, var(--ground))',
  legacy_codex: 'color-mix(in srgb, var(--ink-2) 45%, var(--ground))',
  memory: 'var(--live)',
  account: 'color-mix(in srgb, var(--accent) 70%, var(--ground))',
  workspace: 'color-mix(in srgb, var(--accent) 50%, var(--ground))',
  other: 'var(--line-strong)',
}

function color(id: string): string {
  return CATEGORY_OPACITY[id] ?? CATEGORY_OPACITY.other
}

export function StorageSettings() {
  const [usage, setUsage] = useState<StorageUsage | null>(null)
  const [loading, setLoading] = useState(true)
  const [cleaning, setCleaning] = useState('')
  const [pendingCleanup, setPendingCleanup] = useState<StorageCategory | null>(null)
  const [notice, setNotice] = useState<{ id: string; text: string } | null>(null)
  const [error, setError] = useState('')
  const pending = useRef<AbortController | null>(null)

  const load = async () => {
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    setLoading(true)
    setError('')
    try {
      const result = await fetchStorageUsage(controller.signal)
      if (!controller.signal.aborted) setUsage(result)
    } catch (exc) {
      if (!controller.signal.aborted) setError(exc instanceof Error ? exc.message : 'Storage could not be measured.')
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    return () => pending.current?.abort()
  }, [])

  const clean = async (category: StorageCategory) => {
    setCleaning(category.id)
    setNotice(null)
    setError('')
    try {
      if (category.clean === 'app') {
        if (!window.electronAPI?.clearAppCache) throw new Error('The app cache can only be cleared from the Monaw app.')
        await window.electronAPI.clearAppCache()
        const before = category.bytes
        const next = await fetchStorageUsage()
        const after = next.categories.find((item) => item.id === category.id)?.bytes ?? 0
        setUsage(next)
        setNotice({ id: category.id, text: `Freed ${formatBytes(Math.max(0, before - after))} from ${category.label.toLowerCase()}.` })
      } else {
        const result = await cleanStorage(category.id)
        setUsage(result.usage)
        setNotice({ id: category.id, text: `Freed ${formatBytes(result.freed_bytes)} from ${category.label.toLowerCase()}.` })
      }
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : 'Cleanup failed.')
    } finally {
      setCleaning('')
    }
  }

  const categories = usage?.categories ?? []
  const shown = categories.filter((item) => item.bytes > 0 || item.clean)
  const cleanable = categories.reduce((total, item) => total + item.cleanable_bytes, 0)

  return (
    <div className="ui-stack-4">
      {pendingCleanup && (
        <MessageDialog
          title={`${pendingCleanup.clean_label}?`}
          message={pendingCleanup.warning}
          confirmLabel={pendingCleanup.clean_label}
          cancelLabel="Cancel"
          destructive
          onClose={(confirmed) => {
            const category = pendingCleanup
            setPendingCleanup(null)
            if (confirmed) void clean(category)
          }}
        />
      )}
      <SettingsCard
        title="Storage used"
        action={
          <button
            type="button"
            className="st-btn st-btn-icon"
            onClick={() => void load()}
            disabled={loading || Boolean(cleaning)}
            aria-label="Measure again"
            title="Measure again"
          >
            {loading ? <Spinner size={12} /> : <Icon name="refresh" size={14} />}
          </button>
        }
      >
        <div className="ui-stack-3 ui-p-4">
          {usage ? (
            <>
              <p className="ui-flex ui-wrap ui-baseline ui-gap-3">
                <span className="ui-text-xl ui-font-strong ui-ink ui-tabular">{formatBytes(usage.total_bytes)}</span>
                <span className="st-desc">{formatBytes(cleanable)} can be cleaned</span>
              </p>
              <div
                className="ui-flex ui-w-full ui-overflow-hidden ui-radius"
                style={{ height: 8, background: 'var(--sunken)', border: '1px solid var(--line)' }}
                role="img"
                aria-label="Storage by category"
              >
                {categories.filter((item) => item.bytes > 0).map((item) => (
                  <span
                    key={item.id}
                    title={`${item.label}: ${formatBytes(item.bytes)}`}
                    style={{ width: `${(item.bytes / Math.max(1, usage.total_bytes)) * 100}%`, background: color(item.id) }}
                  />
                ))}
              </div>
              <p className="st-desc ui-truncate" title={usage.location}>{usage.location}</p>
            </>
          ) : (
            <p className="st-desc">{loading ? 'Measuring Monaw’s folders…' : 'Storage could not be measured.'}</p>
          )}
          {error && <Note tone="danger">{error}</Note>}
        </div>
      </SettingsCard>

      {usage && (
        <SettingsCard title="What uses it">
          {shown.map((item) => (
            <div key={item.id} className="st-row">
              <div className="ui-min-w-0">
                <p className="st-label ui-flex ui-center ui-gap-2">
                  <span
                    aria-hidden="true"
                    style={{ width: 10, height: 10, borderRadius: 2, background: color(item.id), flexShrink: 0 }}
                  />
                  {item.label}
                  <span className="st-desc ui-font-regular ui-tabular">{formatBytes(item.bytes)}</span>
                </p>
                <p className="st-desc ui-mt-1">{item.description}</p>
                {notice?.id === item.id && <p role="status" className="st-desc ui-mt-1 ui-accent-text">{notice.text}</p>}
              </div>
              {item.clean && (
                <div className="st-row-control-auto">
                  <button
                    type="button"
                    className={`st-btn ${item.warning ? 'st-btn-danger' : 'st-btn-secondary'}`}
                    onClick={() => item.warning ? setPendingCleanup(item) : void clean(item)}
                    disabled={Boolean(cleaning) || loading || item.cleanable_bytes <= 0}
                  >
                    {cleaning === item.id && <Spinner size={12} />}
                    {item.clean_label}
                  </button>
                </div>
              )}
            </div>
          ))}
        </SettingsCard>
      )}
    </div>
  )
}
