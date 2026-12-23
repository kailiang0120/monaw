import { useEffect, useRef, useState, type ReactNode } from 'react'
import { usePollingLoop } from '../hooks/usePollingLoop'
import { connectorRequest, type ConnectorAccount } from '../lib/api/connectors'
import { Icon, Spinner } from './ui/Icon'
import { MessageDialog } from './ui/MessageDialog'
import { Badge, InfoTip, Note, SettingsCard } from './ui/Panel'

interface Login {
  login_id: string
  authorization_url: string
  interval: number
  expires_in: number
}

/** Accept only the selected provider's exact HTTPS origin before opening the browser. */
function trustedAuthorization(value: string): boolean {
  try {
    const url = new URL(value)
    const trusted = 'https://connect.composio.dev'
    if (url.username || url.password || url.protocol !== 'https:') return false
    const OriginAPI = (
      globalThis as typeof globalThis & {
        Origin?: { from: (value: string) => { isSameOrigin: (other: unknown) => boolean } }
      }
    ).Origin
    return OriginAPI
      ? OriginAPI.from(url.href).isSameOrigin(OriginAPI.from(trusted))
      : url.origin === trusted
  } catch {
    return false
  }
}

/** Open managed sign-in while Monaw retains local account permissions. */
export function ComposioAccountPanel({
  providerId,
  providerName,
  setupNotice,
  icon,
  description,
  configured,
  accounts,
  onChanged,
}: {
  providerId: string
  providerName?: string
  setupNotice?: string
  icon?: ReactNode
  description?: string
  configured: boolean
  accounts: ConnectorAccount[]
  onChanged: () => void
}) {
  const [login, setLogin] = useState<Login | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [pendingRemoveAccount, setPendingRemoveAccount] = useState<ConnectorAccount | null>(null)
  const current = useRef(0)
  const pending = useRef<string | null>(null)
  const continueLink = useRef<HTMLAnchorElement>(null)
  const { start: startPolling, stop: stopPolling } = usePollingLoop()
  const name =
    providerName ??
    (providerId === 'gmail' ? 'Gmail' : providerId === 'outlook' ? 'Outlook' : providerId)

  /** Invalidate pending callbacks before removing the server-owned linking attempt. */
  function cancel() {
    current.current += 1
    stopPolling()
    const id = pending.current
    pending.current = null
    setLogin(null)
    setBusy(false)
    if (id) void connectorRequest(`/composio/login/${id}`, 'DELETE').catch(() => undefined)
  }

  useEffect(
    () => () => {
      current.current += 1
      stopPolling()
      if (pending.current)
        void connectorRequest(`/composio/login/${pending.current}`, 'DELETE').catch(() => undefined)
      pending.current = null
    },
    [stopPolling],
  )

  useEffect(() => {
    if (!login) {
      stopPolling()
      return
    }
    continueLink.current?.focus()
    const generation = current.current
    const deadline = Date.now() + login.expires_in * 1000
    const loginId = login.login_id
    /** Honor server pacing and discard responses after cancellation or panel dismissal. */
    startPolling(async () => {
      if (current.current !== generation) return { done: true }
      if (Date.now() >= deadline) {
        cancel()
        setError('Sign-in expired. Please try again.')
        return { done: true }
      }
      try {
        const result = await connectorRequest<{ status: string; interval?: number }>(
          `/composio/login/${loginId}/poll`,
          'POST',
        )
        if (current.current !== generation) return { done: true }
        if (result.status === 'connected') {
          pending.current = null
          setLogin(null)
          setNotice(`${name} connected.`)
          onChanged()
          return { done: true }
        }
        return { done: false, nextDelayMs: Math.max(2, result.interval || 2) * 1000 }
      } catch {
        if (current.current === generation) {
          cancel()
          setError('Sign-in could not be completed. Please try again.')
        }
        return { done: true }
      }
    }, Math.max(2, login.interval) * 1000)
    return stopPolling
  }, [login, startPolling, stopPolling])

  /** Start sign-in in the system browser; retain a normal link if popups are blocked. */
  async function connect(account?: ConnectorAccount) {
    const generation = ++current.current
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await connectorRequest<Login>('/composio/login', 'POST', {
        provider_id: providerId,
        ...(account ? { account_id: account.id, expected_revision: account.revision } : {}),
      })
      if (generation !== current.current) {
        void connectorRequest(`/composio/login/${result.login_id}`, 'DELETE').catch(() => undefined)
        return
      }
      pending.current = result.login_id
      if (!trustedAuthorization(result.authorization_url)) {
        cancel()
        setError('The sign-in address was invalid. Please try again.')
        return
      }
      setLogin(result)
      window.open(result.authorization_url, '_blank', 'noopener,noreferrer')
    } catch {
      if (generation === current.current)
        setError('Could not start sign-in. Restart Monaw and try again.')
    } finally {
      if (generation === current.current) setBusy(false)
    }
  }

  /** Disconnect locally without revoking unrelated permissions at the provider. */
  async function disconnect(account: ConnectorAccount, remove = false) {
    const generation = current.current
    setBusy(true)
    setError('')
    try {
      await connectorRequest(
        `/accounts/${account.id}${remove ? '' : '/disconnect'}`,
        remove ? 'DELETE' : 'POST',
        {
          expected_revision: account.revision,
        },
      )
      if (generation === current.current) {
        setNotice(remove ? 'Account removed.' : 'Account disconnected.')
        onChanged()
      }
    } catch {
      if (generation === current.current)
        setError('Could not disconnect this account. Refresh and try again.')
    } finally {
      if (generation === current.current) setBusy(false)
    }
  }

  return (
    <SettingsCard>
      <div className="st-card-head ui-wrap">
        <div className="ui-flex ui-min-w-0 ui-center ui-gap-3">
          {icon && <span className="st-connector-icon">{icon}</span>}
          <div className="ui-min-w-0">
            <div className="ui-flex ui-wrap ui-center ui-gap-2">
              <h4 className="st-label ui-truncate">{name}</h4>
              <Badge>Read-only tools</Badge>
            </div>
            {description && <p className="st-desc ui-mt-1">{description}</p>}
          </div>
        </div>
        {!login && (
          <button
            type="button"
            disabled={busy || !configured || !!setupNotice}
            onClick={() => void connect()}
            className="st-btn st-btn-primary ui-shrink-0"
          >
            {busy ? 'Connecting…' : `Connect ${name}`}
          </button>
        )}
      </div>

      {(!configured || setupNotice || login || notice || error) && (
        <div className="ui-stack-3 ui-p-4">
          {setupNotice && (
            <p className="st-desc ui-flex ui-center ui-gap-2">
              Sign-in unavailable
              <InfoTip label="About Sign-in unavailable" description={setupNotice} inline />
            </p>
          )}
          {!configured && !setupNotice && (
            <Note tone="warn">Add your Composio API key below to connect.</Note>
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
          {login && (
            <div className="st-connector-code-box ui-stack-3">
              <p className="st-desc">
                Finish signing in in your browser. This window will update automatically.
              </p>
              <div className="ui-flex ui-wrap ui-center ui-gap-2">
                <a
                  ref={continueLink}
                  href={login.authorization_url}
                  target="_blank"
                  rel="noreferrer"
                  className="st-btn st-btn-primary"
                >
                  <Icon name="external" size={13} />
                  Continue to {name}
                </a>
                <button type="button" onClick={cancel} className="st-btn st-btn-ghost">
                  Cancel
                </button>
              </div>
              <p role="status" className="st-desc ui-flex ui-center ui-gap-1">
                <Spinner size={12} />
                Waiting for {name} authorization…
              </p>
            </div>
          )}
        </div>
      )}

      {accounts.length > 0 && (
        <ul className="st-divider-t" role="list" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {accounts.map((account) => {
            const badgeTone =
              account.state === 'ready'
                ? 'ok'
                : account.state === 'needs_reauth'
                  ? 'warn'
                  : 'neutral'
            const stateText =
              account.state === 'ready'
                ? 'Connected'
                : account.state === 'needs_reauth'
                  ? 'Sign in again'
                  : 'Disconnected'
            return (
              <li key={account.id} className="st-row ui-wrap ui-gap-3">
                <div className="ui-min-w-0 ui-flex-1">
                  <div className="ui-flex ui-wrap ui-center ui-gap-2">
                    <p className="st-label ui-break-words">{account.label}</p>
                    <Badge tone={badgeTone}>{stateText}</Badge>
                  </div>
                </div>
                <div className="st-row-control-auto ui-flex ui-center ui-gap-1">
                  {account.state !== 'ready' && (
                    <button
                      type="button"
                      className="st-btn st-btn-danger"
                      disabled={busy || !!login}
                      aria-label={`Remove ${account.label}`}
                      onClick={() => setPendingRemoveAccount(account)}
                    >
                      Remove
                    </button>
                  )}
                  <button
                    type="button"
                    className={`st-btn ${account.state === 'ready' ? 'st-btn-secondary' : 'st-btn-primary'}`}
                    disabled={
                      busy ||
                      !!login ||
                      (account.state !== 'ready' && (!configured || !!setupNotice))
                    }
                    aria-label={`${account.state === 'ready' ? 'Disconnect' : 'Reconnect'} ${account.label}`}
                    onClick={() =>
                      account.state === 'ready' ? void disconnect(account) : void connect(account)
                    }
                  >
                    {account.state === 'ready' ? 'Disconnect' : 'Reconnect'}
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {pendingRemoveAccount && (
        <MessageDialog
          title={`Remove ${pendingRemoveAccount.label}?`}
          message="This removes the disconnected account from Monaw. You can sign in again later."
          cancelLabel="Cancel"
          confirmLabel="Remove"
          destructive
          onClose={(confirmed) => {
            const target = pendingRemoveAccount
            setPendingRemoveAccount(null)
            if (confirmed) void disconnect(target, true)
          }}
        />
      )}
    </SettingsCard>
  )
}
