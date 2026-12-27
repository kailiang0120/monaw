import { useState } from 'react'
import { Icon, Spinner } from '../../components/ui/Icon'
import { Note, SettingsCard } from '../../components/ui/Panel'
import { fetchSupportReport } from '../../lib/api/diagnostics'
import { downloadText } from '../../lib/format'
import { formatBytes } from '../../lib/formatBytes'

const FILE_NAME = 'monaw-support-report.json'

export function SupportReport() {
  const [text, setText] = useState('')
  const [logIncluded, setLogIncluded] = useState(false)
  const [truncated, setTruncated] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const [error, setError] = useState('')

  const prepare = async () => {
    setPreparing(true)
    setError('')
    try {
      const report = await fetchSupportReport()
      const log = report.backend_log as { included?: boolean } | undefined
      setLogIncluded(Boolean(log?.included))
      setTruncated(Boolean(report.truncated))
      setText(JSON.stringify(report, null, 2))
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : 'Failed to prepare the support report')
    } finally {
      setPreparing(false)
    }
  }

  const save = () => {
    downloadText(text, FILE_NAME, 'application/json')
  }

  const size = new TextEncoder().encode(text).length

  return (
    <SettingsCard
      ariaLabelledBy="support-report-title"
      header={
        <>
          <div className="ui-min-w-0 ui-flex-1">
            <h4 id="support-report-title" className="st-label ui-flex ui-center ui-gap-2">
              <Icon name="file" size={14} /> Support report
            </h4>
            <p className="st-desc ui-mt-1">
              Versions, service status, which features are configured, and recent errors. Keys, file paths and setting values are removed.
              Read it before you share it.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void prepare()}
            disabled={preparing}
            className="st-btn st-btn-secondary ui-shrink-0"
          >
            {preparing && <Spinner size={12} />}
            {text ? 'Prepare again' : 'Prepare report'}
          </button>
        </>
      }
    >
      {error && (
        <div role="alert" className="ui-p-4">
          <Note tone="danger">{error}</Note>
        </div>
      )}

      {text && (
        <div className="ui-stack-3 ui-p-4">
          <p className="st-desc ui-tabular">
            {formatBytes(size)}
            {' · '}
            {logIncluded ? 'Includes the recent backend log.' : 'The backend log is left out; turn on support mode to include it.'}
            {truncated && ' Older entries were dropped to keep it small.'}
          </p>
          <pre
            aria-label="Support report contents"
            tabIndex={0}
            className="st-code ui-pre-wrap ui-break-words"
            style={{ maxHeight: '20rem', overflow: 'auto' }}
          >
            {text}
          </pre>
          <div className="ui-flex ui-center ui-gap-2">
            <button type="button" onClick={() => setText('')} className="st-btn st-btn-ghost">
              Discard
            </button>
            <button type="button" onClick={save} className="st-btn st-btn-primary">
              <Icon name="download" size={14} /> Save report
            </button>
          </div>
        </div>
      )}
    </SettingsCard>
  )
}
