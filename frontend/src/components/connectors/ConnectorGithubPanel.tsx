import type { RefObject } from 'react'
import type { ConnectorAccount, ConnectorLogin, ConnectorProvider } from '../../lib/api/connectors'
import { ConnectorIcon as ProviderIcon } from '../ConnectorIcon'
import { Icon, Spinner } from '../ui/Icon'
import { Badge, Note, SettingsCard, SwitchRow } from '../ui/Panel'
import { accountStateLabel, providerSummary } from './connectorUtils'

export function ConnectorGithubPanel({
  provider,
  accounts,
  config,
  login,
  busy,
  copiedCode,
  copyCodeError,
  continueLinkRef,
  onConnect,
  onCancel,
  onCopyCode,
  onChangeAccount,
}: {
  provider: ConnectorProvider
  accounts: ConnectorAccount[]
  config: { device_login_available: boolean; installation_url: string }
  login: ConnectorLogin | null
  busy: boolean
  copiedCode: boolean
  copyCodeError: string
  continueLinkRef: RefObject<HTMLAnchorElement>
  onConnect: (account?: ConnectorAccount) => void
  onCancel: () => void
  onCopyCode: () => void
  onChangeAccount: (account: ConnectorAccount, action: 'writes' | 'disconnect', allowWrites?: boolean) => void
}) {
  return (
    <>
      <SettingsCard>
        <div className="st-card-head ui-wrap">
          <div className="ui-flex ui-min-w-0 ui-center ui-gap-3">
            <span className="st-connector-icon">
              <ProviderIcon providerId={provider.id} />
            </span>
            <div className="ui-min-w-0">
              <h4 className="st-label ui-truncate">{provider.name}</h4>
              <p className="st-desc ui-mt-1">{providerSummary(provider)}</p>
            </div>
          </div>
          <button
            type="button"
            className="st-btn st-btn-primary ui-shrink-0"
            disabled={busy || !!login || !config.device_login_available}
            onClick={() => onConnect()}
          >
            Connect GitHub
          </button>
        </div>

        {!config.device_login_available && !login && (
          <div className="ui-p-4">
            <Note tone="warn">GitHub sign-in is not configured for this build.</Note>
          </div>
        )}

        {config.installation_url && (
          <div className="st-row ui-wrap">
            <div className="ui-min-w-0">
              <p className="st-label">Repository access</p>
              <p className="st-desc ui-mt-1">
                Choose which repositories Monaw Agent can read or update.
              </p>
            </div>
            <div className="st-row-control-auto">
              <a
                className="st-btn st-btn-secondary"
                href={config.installation_url}
                target="_blank"
                rel="noreferrer"
              >
                <Icon name="external" size={13} />
                Choose repositories on GitHub
              </a>
            </div>
          </div>
        )}

        {login && (
          <div className="st-divider-t ui-p-4">
            <div className="st-connector-code-box ui-stack-3">
              <p className="st-label">Enter this code on GitHub:</p>

              <div className="ui-flex ui-wrap ui-center ui-justify-between ui-gap-3">
                <code
                  className="ui-mono ui-text-xl ui-font-strong ui-tabular"
                  style={{ userSelect: 'all', letterSpacing: '0.18em' }}
                >
                  {login.user_code}
                </code>
                <button
                  type="button"
                  onClick={onCopyCode}
                  className="st-btn st-btn-secondary"
                  title="Copy sign-in code"
                >
                  {copiedCode ? (
                    <>
                      <Icon name="check" size={13} />
                      Copied
                    </>
                  ) : (
                    <>
                      <Icon name="copy" size={13} />
                      Copy
                    </>
                  )}
                </button>
              </div>

              {copyCodeError && (
                <p role="alert" className="st-desc ui-danger-text">
                  {copyCodeError}
                </p>
              )}

              <div className="ui-flex ui-wrap ui-center ui-gap-2" style={{ paddingTop: 'var(--space-1)' }}>
                <button type="button" className="st-btn st-btn-ghost" onClick={onCancel}>
                  Cancel
                </button>
                <a
                  ref={continueLinkRef}
                  className="st-btn st-btn-primary"
                  href={login.verification_uri}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Icon name="external" size={13} />
                  Continue on GitHub
                </a>
              </div>

              <p role="status" className="st-desc ui-flex ui-center ui-gap-1">
                <Spinner size={12} />
                Waiting for GitHub authorization…
              </p>
            </div>
          </div>
        )}
      </SettingsCard>

      {accounts.length > 0 && (
        <SettingsCard
          title="Connected accounts"
          action={<Badge className="ui-tabular">{accounts.length}</Badge>}
        >
          {accounts.map((account, index) => {
            const state = accountStateLabel(account.state)
            return (
              <div key={account.id} className={index > 0 ? 'st-divider-t' : undefined}>
                <div className="st-row">
                  <div className="ui-min-w-0">
                    <div className="ui-flex ui-wrap ui-center ui-gap-2">
                      <p className="st-label ui-break-words">{account.label}</p>
                      <Badge tone={state.tone}>{state.label}</Badge>
                    </div>
                  </div>
                  <div className="st-row-control-auto">
                    <button
                      type="button"
                      className={`st-btn ${account.state === 'ready' ? 'st-btn-secondary' : 'st-btn-primary'}`}
                      disabled={busy || !!login}
                      onClick={() =>
                        account.state === 'ready'
                          ? onChangeAccount(account, 'disconnect')
                          : onConnect(account)
                      }
                    >
                      {account.state === 'ready' ? 'Disconnect' : 'Reconnect'}
                    </button>
                  </div>
                </div>
                {account.state === 'ready' && (
                  <SwitchRow
                    label={`Allow changes · ${account.label}`}
                    description="Allow issue, comment and pull request creation. Each action still requires your approval."
                    checked={provider.capabilities.some(
                      (cap) =>
                        cap.action !== 'read' && account.enabled_capabilities.includes(cap.id),
                    )}
                    disabled={busy || !!login}
                    onChange={(checked) => onChangeAccount(account, 'writes', checked)}
                  />
                )}
              </div>
            )
          })}
        </SettingsCard>
      )}
    </>
  )
}
