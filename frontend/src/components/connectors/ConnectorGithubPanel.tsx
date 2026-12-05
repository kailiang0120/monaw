import type { RefObject } from 'react'
import { Check, Copy, ExternalLink, Loader2 } from 'lucide-react'
import type { ConnectorAccount, ConnectorLogin, ConnectorProvider } from '../../lib/api/connectors'
import { ConnectorIcon as ProviderIcon } from '../ConnectorIcon'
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
        <div className="st-card-head flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="st-connector-icon">
              <ProviderIcon providerId={provider.id} />
            </span>
            <div className="min-w-0">
              <h4 className="st-label truncate">{provider.name}</h4>
              <p className="st-desc mt-0.5">{providerSummary(provider)}</p>
            </div>
          </div>
          <button
            type="button"
            className="st-btn st-btn-primary shrink-0"
            disabled={busy || !!login || !config.device_login_available}
            onClick={() => onConnect()}
          >
            Connect GitHub
          </button>
        </div>

        {!config.device_login_available && !login && (
          <div className="p-4">
            <Note tone="warn">GitHub sign-in is not configured for this build.</Note>
          </div>
        )}

        {config.installation_url && (
          <div className="st-row flex-wrap">
            <div className="min-w-0">
              <p className="st-label">Repository access</p>
              <p className="st-desc mt-1">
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
                <ExternalLink size={13} aria-hidden="true" />
                Choose repositories on GitHub
              </a>
            </div>
          </div>
        )}

        {login && (
          <div className="st-divider-t p-4">
            <div className="st-connector-code-box space-y-3">
              <p className="st-label">Enter this code on GitHub:</p>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <code className="select-all font-mono text-xl font-semibold tracking-[0.18em] tabular-nums">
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
                      <Check size={13} aria-hidden="true" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy size={13} aria-hidden="true" />
                      Copy
                    </>
                  )}
                </button>
              </div>

              {copyCodeError && (
                <p role="alert" className="st-desc" style={{ color: 'var(--st-danger)' }}>
                  {copyCodeError}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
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
                  <ExternalLink size={13} aria-hidden="true" />
                  Continue on GitHub
                </a>
              </div>

              <p role="status" className="st-desc flex items-center gap-1.5">
                <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                Waiting for GitHub authorization…
              </p>
            </div>
          </div>
        )}
      </SettingsCard>

      {accounts.length > 0 && (
        <SettingsCard
          title="Connected accounts"
          action={<Badge className="tabular-nums">{accounts.length}</Badge>}
        >
          {accounts.map((account, index) => {
            const state = accountStateLabel(account.state)
            return (
              <div key={account.id} className={index > 0 ? 'st-divider-t' : undefined}>
                <div className="st-row">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="st-label break-words">{account.label}</p>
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
