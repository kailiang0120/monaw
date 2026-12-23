import { Icon, Spinner } from './ui/Icon'
import { UnifiedDiff } from './UnifiedDiff'
import { humanize } from '../lib/format'

export interface FileChangePreviewFile {
  path: string
  role?: string
  before?: Record<string, unknown>
  after?: Record<string, unknown>
}

/** A bounded, sanitized preview returned by the file mutation planner. */
export interface FileChangePreviewData {
  mutation_id?: string
  revision?: number
  operation?: string
  files: FileChangePreviewFile[]
  preview: Record<string, unknown>
  undo_capability?: string
  apply_available?: boolean
  reason_code?: string | null
  expires_in_seconds?: number
}

export interface FileChangePreviewProps {
  preview: FileChangePreviewData
  isApplying?: boolean
  applied?: boolean
  applyError?: string
  onApply?: () => void | Promise<void>
}

function fileStateText(state?: Record<string, unknown>): string {
  if (!state) return 'State unavailable'
  if (state.exists === false) return 'Does not exist'
  const kind = typeof state.kind === 'string' ? state.kind : 'file'
  const size = typeof state.size === 'number' && Number.isFinite(state.size)
    ? ` · ${state.size.toLocaleString()} bytes`
    : ''
  return `${humanize(kind)}${size}`
}

function previewReasonText(reason: string): string {
  if (reason === 'binary_or_undecodable') return 'Text diff is unavailable for this binary or encoded file.'
  if (reason === 'input_limit' || reason === 'line_limit' || reason === 'output_limit') {
    return 'The file is too large to show a text diff. File size changes are shown instead.'
  }
  return 'A text diff is unavailable. File size changes are shown instead.'
}

function byteSummary(label: string, value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined
  return `${label}: ${value.toLocaleString()} bytes`
}

export function FileChangePreview({
  preview,
  isApplying = false,
  applied = false,
  applyError,
  onApply,
}: FileChangePreviewProps) {
  const diff = preview.preview
  const kind = typeof diff.kind === 'string' ? diff.kind : 'summary'
  const diffText = typeof diff.text === 'string' ? diff.text : ''
  const reason = typeof diff.reason === 'string' ? diff.reason : ''
  const truncated = diff.truncated === true
  const canApply = Boolean(preview.mutation_id && preview.apply_available === true && onApply && !applied)

  return (
    <section aria-label="File change preview" className="tool-activity-card ui-bg-sunken">
      <header className="ui-flex ui-center ui-gap-2 ui-border-b ui-px-3 ui-py-2">
        <Icon name="file" size={14} className="ui-shrink-0 ui-accent-text" />
        <h3 className="ui-min-w-0 ui-flex-1 ui-text-s ui-font-medium ui-ink" style={{ margin: 0 }}>File change preview</h3>
        {preview.operation && <span className="ui-text-s ui-ink-2">{humanize(preview.operation)}</span>}
      </header>

      <div className="ui-stack-3 ui-p-3">
        <ul className="ui-stack-2" aria-label="Affected files" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {preview.files.map((file, index) => (
            <li key={`${file.path}-${index}`} className="ui-border ui-radius ui-bg-raised ui-px-3 ui-py-2">
              <p className="ui-break-all ui-mono ui-text-s ui-ink">{file.path}</p>
              {file.role && <p className="ui-mt-1 ui-text-s ui-ink-2">{humanize(file.role)}</p>}
              <dl
                className="ui-mt-2 ui-grid ui-gap-1 ui-text-s"
                style={{ gridTemplateColumns: 'auto minmax(0, 1fr)', columnGap: 'var(--space-2)', margin: 'var(--space-2) 0 0' }}
              >
                <dt className="ui-ink-2">Before</dt>
                <dd className="ui-ink" style={{ margin: 0 }}>{fileStateText(file.before)}</dd>
                <dt className="ui-ink-2">After</dt>
                <dd className="ui-ink" style={{ margin: 0 }}>{fileStateText(file.after)}</dd>
              </dl>
            </li>
          ))}
        </ul>

        {kind === 'unified_diff' && diffText ? (
          <div>
            <p className="ui-mb-1 ui-text-s ui-font-medium ui-ink-2">Text diff</p>
            <UnifiedDiff label="Text diff" text={diffText} style={{ maxHeight: '18rem' }} />
          </div>
        ) : (
          <div className="ui-border ui-radius ui-bg-raised ui-px-3 ui-py-2">
            <p className="ui-text-s ui-ink">{previewReasonText(reason)}</p>
            <div className="ui-mt-1 ui-flex ui-wrap ui-gap-3 ui-text-s ui-ink-2">
              {byteSummary('Before', diff.before_bytes) && <span>{byteSummary('Before', diff.before_bytes)}</span>}
              {byteSummary('After', diff.after_bytes) && <span>{byteSummary('After', diff.after_bytes)}</span>}
            </div>
          </div>
        )}

        {truncated && <p className="ui-text-s ui-warn-text" role="status">The diff was shortened to fit this preview.</p>}
        {preview.undo_capability && (
          <p className="ui-flex ui-start ui-gap-2 ui-text-s ui-ink-2">
            <Icon name="shield" size={12} className="ui-shrink-0" style={{ marginTop: '3px' }} />
            Expected Undo support: {humanize(preview.undo_capability)}. Availability is checked again after the file change.
          </p>
        )}
        {preview.reason_code && preview.apply_available === false && (
          <p className="ui-text-s ui-warn-text" role="status">Apply unavailable: {humanize(preview.reason_code)}</p>
        )}
        {preview.expires_in_seconds !== undefined && (
          <p className="ui-text-s ui-ink-2">This preview expires in {Math.max(0, Math.ceil(preview.expires_in_seconds / 60))} minutes.</p>
        )}
        {applyError && <p role="alert" className="ui-text-s ui-danger-text">{applyError}</p>}

        {canApply && (
          <div>
            <button
              type="button"
              disabled={isApplying}
              onClick={() => void onApply?.()}
              className="st-btn st-btn-primary"
            >
              {isApplying && <Spinner size={12} />}
              {isApplying ? 'Applying…' : 'Apply file change'}
            </button>
          </div>
        )}
        {applied && <p className="ui-text-s ui-ok-text" role="status">File change applied.</p>}
      </div>
    </section>
  )
}
