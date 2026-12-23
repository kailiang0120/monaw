import { useEffect, useId, useRef, useState } from 'react'
import { connectorRequest } from '../lib/api/connectors'
import { Icon } from './ui/Icon'
import { MessageDialog } from './ui/MessageDialog'
import { Badge, Disclosure, Note, SettingsCard } from './ui/Panel'

const DASHBOARD = 'https://dashboard.composio.dev/'

/** Configure a user-owned Platform key once, then let Monaw provision connector sign-in. */
export function ComposioSetup({
  onChanged,
  initialConfigured,
}: {
  onChanged: (configured: boolean) => void
  initialConfigured?: boolean
}) {
  const keyInputId = useId()
  const [loaded, setLoaded] = useState(initialConfigured !== undefined)
  const [configured, setConfigured] = useState(Boolean(initialConfigured))
  const [editing, setEditing] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(initialConfigured === undefined)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const mounted = useRef(false)
  const notify = useRef(onChanged)
  notify.current = onChanged

  useEffect(() => {
    mounted.current = true
    if (initialConfigured !== undefined) {
      setConfigured(initialConfigured)
      setLoaded(true)
      setBusy(false)
      return () => {
        mounted.current = false
      }
    }
    void connectorRequest<{ configured: boolean }>('/composio/configuration')
      .then((result) => {
        if (!mounted.current) return
        setConfigured(result.configured)
        setLoaded(true)
        notify.current(result.configured)
      })
      .catch(() => {
        if (mounted.current) {
          setLoaded(true)
          setError('Could not load Composio settings. Reopen this panel to retry.')
        }
      })
      .finally(() => {
        if (mounted.current) setBusy(false)
      })
    return () => {
      mounted.current = false
    }
  }, [initialConfigured])

  /** Hand off a transient input through Electron; never read saved credentials into the renderer. */
  async function update(action: 'save' | 'remove') {
    const value = key.trim()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (!window.electronAPI?.changeComposioKey)
        throw new Error('Open Monaw desktop to manage your API key.')
      await window.electronAPI.changeComposioKey({
        action,
        ...(action === 'save' ? { value } : {}),
      })
      if (!mounted.current) return
      setKey('')
      const enabled = action === 'save'
      setConfigured(enabled)
      setEditing(false)
      setNotice(
        enabled
          ? 'Key saved. Choose an app below to connect.'
          : 'Key removed. Connected apps are disabled in Monaw.',
      )
      notify.current(enabled)
    } catch (cause) {
      if (mounted.current) {
        const message = cause instanceof Error ? cause.message : ''
        setError(
          message.includes('Open Monaw desktop')
            ? message
            : 'Could not update Composio. Use a Platform project API key and check its permissions. Key changes require Monaw desktop.',
        )
      }
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  const showKeyForm = (loaded && !configured) || editing

  return (
    <SettingsCard>
      <div className="st-card-head ui-wrap">
        <div className="ui-min-w-0">
          <div className="ui-flex ui-wrap ui-center ui-gap-2">
            <h4 className="st-label">Composio</h4>
            <Badge tone={configured ? 'ok' : 'neutral'}>
              <span className={configured ? 'st-dot st-dot-ok' : 'st-dot'} aria-hidden="true" />
              {!loaded && busy ? 'Checking…' : configured ? 'Configured' : 'Set up once'}
            </Badge>
          </div>
          <p className="st-desc ui-mt-1">Connect your everyday apps.</p>
        </div>

        <div className="ui-flex ui-wrap ui-center ui-gap-1">
          <a
            href={DASHBOARD}
            target="_blank"
            rel="noopener noreferrer"
            className="st-btn st-btn-ghost st-btn-sm"
          >
            <Icon name="external" size={13} />
            Open Composio
          </a>
          {configured && !editing && (
            <>
              <button
                type="button"
                className="st-btn st-btn-secondary st-btn-sm"
                disabled={busy}
                onClick={() => { setEditing(true); setError('') }}
              >
                Change key
              </button>
              <button
                type="button"
                className="st-btn st-btn-danger st-btn-sm"
                disabled={busy}
                onClick={() => setConfirmRemove(true)}
              >
                Remove key
              </button>
            </>
          )}
        </div>
      </div>

      {(showKeyForm || notice || error) && (
        <div className="ui-stack-3 ui-p-4">
          {showKeyForm && (
            <form
              className="ui-stack-2"
              onSubmit={(event) => {
                event.preventDefault()
                void update('save')
              }}
            >
              <label className="st-label ui-block" htmlFor={keyInputId}>
                Platform API key
              </label>
              <div className="ui-flex ui-wrap ui-gap-2">
                <input
                  id={keyInputId}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  className="st-input ui-min-w-0 ui-flex-1"
                  value={key}
                  maxLength={4096}
                  disabled={busy}
                  onChange={(event) => setKey(event.target.value)}
                  placeholder="Paste your project API key"
                />
                {editing && (
                  <button
                    type="button"
                    className="st-btn st-btn-ghost"
                    disabled={busy}
                    onClick={() => { setEditing(false); setKey(''); setError('') }}
                  >
                    Cancel
                  </button>
                )}
                <button
                  type="submit"
                  className="st-btn st-btn-primary"
                  disabled={busy || !key.trim()}
                >
                  {busy ? 'Checking…' : 'Save key'}
                </button>
              </div>
            </form>
          )}

          {notice && (
            <p role="status" className="st-desc">
              {notice}
            </p>
          )}

          {error && (
            <div role="alert">
              <Note tone="danger">{error}</Note>
            </div>
          )}
        </div>
      )}

      <Disclosure
        className="st-divider-t"
        summary={<span className="ui-ink-2">Setup guide</span>}
        summaryClassName="st-disclosure-summary"
        contentClassName="st-divider-t ui-stack-2 ui-px-4 ui-py-3 ui-text-s ui-ink-2"
      >
        <ol className="ui-stack-1" style={{ listStyle: 'decimal', paddingLeft: '1.25rem', margin: 0, lineHeight: 'var(--leading)' }}>
          <li>Open Composio, sign up, and select Platform.</li>
          <li>Create a project. Open its Settings → API Keys and create a project key.</li>
          <li>
            Save it here, then choose a connector. Monaw prepares sign-in automatically.
          </li>
        </ol>
        <p className="st-hint">
          Your Composio plan covers your usage. The key is encrypted on this device; provider
          credentials and connector requests are handled by Composio. Review the browser consent
          screen before approving access.
        </p>
      </Disclosure>

      {confirmRemove && (
        <MessageDialog
          title="Remove Composio key?"
          message="Removing your Platform API key disconnects all Composio apps in Monaw until you add a key again."
          cancelLabel="Cancel"
          confirmLabel="Remove key"
          destructive
          onClose={(confirmed) => {
            setConfirmRemove(false)
            if (confirmed) void update('remove')
          }}
        />
      )}
    </SettingsCard>
  )
}
