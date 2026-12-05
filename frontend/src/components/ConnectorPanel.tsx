import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Loader2, X } from 'lucide-react'
import { usePollingLoop } from '../hooks/usePollingLoop'
import {
  connectorRequest,
  type ConnectorAccount,
  type ConnectorLogin,
  type ConnectorProvider,
} from '../lib/api/connectors'
import { writeClipboardText } from '../lib/clipboard'
import { DialogShell } from './ui/DialogShell'
import { Note } from './ui/Panel'
import { ComposioAccountPanel } from './ComposioAccountPanel'
import { ComposioSetup } from './ComposioSetup'
import { ConnectorIcon as ProviderIcon } from './ConnectorIcon'
import { ConnectorCatalogGrid } from './connectors/ConnectorCatalogGrid'
import { ConnectorGithubPanel } from './connectors/ConnectorGithubPanel'
import { connectorFailureMessage, providerSummary, usesComposio } from './connectors/connectorUtils'

/** Manage any registered connector; provider-specific sign-in remains isolated here. */
export function ConnectorPanel() {
  const [composioConfigured, setComposioConfigured] = useState(false)
  const [providers, setProviders] = useState<ConnectorProvider[]>([])
  const [accounts, setAccounts] = useState<ConnectorAccount[]>([])
  const [config, setConfig] = useState({ device_login_available: false, installation_url: '' })
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('all')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [login, setLogin] = useState<ConnectorLogin | null>(null)
  const [copiedCode, setCopiedCode] = useState(false)
  const [copyCodeError, setCopyCodeError] = useState('')

  const mounted = useRef(false)
  const generation = useRef(0)
  const pending = useRef<string | null>(null)
  const continueLink = useRef<HTMLAnchorElement>(null)
  const backButton = useRef<HTMLButtonElement>(null)
  const cardRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const lastOpenedProvider = useRef<string | null>(null)
  const wasInSetup = useRef(false)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const { start: startPolling, stop: stopPolling } = usePollingLoop()

  function clearCopyState() {
    if (copyTimer.current) {
      clearTimeout(copyTimer.current)
      copyTimer.current = null
    }
    setCopiedCode(false)
    setCopyCodeError('')
  }

  /** Reload metadata only; tokens never reach this component. */
  async function refresh(silent = false) {
    if (!silent) setLoading(true)
    setError('')
    try {
      const [catalog, saved, github, composio] = await Promise.all([
        connectorRequest<{ providers: ConnectorProvider[] }>('/providers'),
        connectorRequest<{ accounts: ConnectorAccount[] }>('/accounts'),
        connectorRequest<typeof config>('/github/configuration'),
        connectorRequest<{ configured?: boolean }>('/composio/configuration').catch(() => ({
          configured: false,
        })),
      ])
      if (!mounted.current) return
      setProviders(catalog.providers)
      setAccounts(saved.accounts)
      setConfig(github)
      setComposioConfigured(Boolean(composio?.configured))
    } catch (reason) {
      if (mounted.current) setError(connectorFailureMessage(reason))
    } finally {
      if (mounted.current) setLoading(false)
    }
  }

  /** Cancel the server attempt as well as the visible polling state. */
  function cancel() {
    generation.current += 1
    stopPolling()
    const id = pending.current
    pending.current = null
    setLogin(null)
    setBusy(false)
    clearCopyState()
    if (id) void connectorRequest(`/github/login/${id}`, 'DELETE').catch(() => undefined)
  }

  useEffect(() => {
    mounted.current = true
    void refresh()
    return () => {
      mounted.current = false
      generation.current += 1
      stopPolling()
      if (copyTimer.current) clearTimeout(copyTimer.current)
      if (pending.current)
        void connectorRequest(`/github/login/${pending.current}`, 'DELETE').catch(() => undefined)
      pending.current = null
    }
  }, [stopPolling])

  useEffect(() => {
    if (selectedProviderId) {
      wasInSetup.current = true
      if (!login) backButton.current?.focus()
    } else if (wasInSetup.current) {
      wasInSetup.current = false
      const target = lastOpenedProvider.current
      if (target) cardRefs.current[target]?.focus()
    }
  }, [selectedProviderId, login])

  useEffect(() => {
    clearCopyState()
    if (!login) {
      stopPolling()
      return
    }
    continueLink.current?.focus()
    const current = generation.current
    const deadline = Date.now() + login.expires_in * 1000
    const loginId = login.login_id
    const defaultInterval = login.interval
    /** Poll only at GitHub's requested interval, with no overlapping exchanges. */
    startPolling(async () => {
      if (generation.current !== current) return { done: true }
      try {
        if (Date.now() >= deadline) {
          cancel()
          setError('The sign-in code expired. Start sign-in again.')
          return { done: true }
        }
        const result = await connectorRequest<{ status: string; interval?: number }>(
          `/github/login/${loginId}/poll`,
          'POST',
        )
        if (generation.current !== current) return { done: true }
        if (result.status === 'connected') {
          pending.current = null
          setLogin(null)
          clearCopyState()
          setNotice('GitHub connected.')
          void refresh()
          return { done: true }
        }
        return {
          done: false,
          nextDelayMs: Math.max(1, result.interval || defaultInterval) * 1000,
        }
      } catch (reason) {
        if (generation.current === current) {
          cancel()
          setError(connectorFailureMessage(reason))
        }
        return { done: true }
      }
    }, login.interval * 1000)
    return stopPolling
  }, [login, startPolling, stopPolling])

  /** Begin browser sign-in, preserving explicit write choices on reconnect. */
  async function connect(account?: ConnectorAccount) {
    const current = ++generation.current
    setBusy(true)
    setError('')
    setNotice('')
    clearCopyState()
    try {
      const provider = providers.find((item) => item.id === 'github')
      const result = await connectorRequest<ConnectorLogin>('/github/login', 'POST', {
        ...(account ? { account_id: account.id, revision: account.revision } : {}),
        allow_writes:
          !!account &&
          !!provider?.capabilities.some(
            (cap) => cap.action !== 'read' && account.enabled_capabilities.includes(cap.id),
          ),
      })
      if (!mounted.current || generation.current !== current) {
        void connectorRequest(`/github/login/${result.login_id}`, 'DELETE').catch(() => undefined)
        return
      }
      pending.current = result.login_id
      setLogin(result)
    } catch (reason) {
      if (mounted.current && generation.current === current) setError(connectorFailureMessage(reason))
    } finally {
      if (mounted.current && generation.current === current) setBusy(false)
    }
  }

  /** Save account permissions or disconnect using the displayed revision. */
  async function change(
    account: ConnectorAccount,
    action: 'writes' | 'disconnect',
    allowWrites = false,
  ) {
    setBusy(true)
    setError('')
    try {
      const provider = providers.find((item) => item.id === account.provider_id)!
      await connectorRequest(
        `/accounts/${account.id}${action === 'disconnect' ? '/disconnect' : ''}`,
        action === 'disconnect' ? 'POST' : 'PATCH',
        {
          expected_revision: account.revision,
          ...(action === 'writes'
            ? {
                label: account.label,
                enabled: account.enabled,
                enabled_capabilities: provider.capabilities
                  .filter((cap) => allowWrites || cap.action === 'read')
                  .map((cap) => cap.id),
              }
            : {}),
        },
      )
      if (mounted.current) await refresh()
    } catch (reason) {
      if (mounted.current) setError(connectorFailureMessage(reason))
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  async function copyCode() {
    if (!login) return
    clearCopyState()
    try {
      await writeClipboardText(login.user_code)
      if (!mounted.current) return
      setCopiedCode(true)
      copyTimer.current = setTimeout(() => {
        if (mounted.current) setCopiedCode(false)
      }, 2500)
    } catch {
      if (!mounted.current) return
      setCopiedCode(false)
      setCopyCodeError(
        'Could not copy automatically. Select the code and press Ctrl+C (⌘C on Mac).',
      )
    }
  }

  function openProvider(providerId: string) {
    lastOpenedProvider.current = providerId
    setError('')
    setNotice('')
    setSelectedProviderId(providerId)
  }

  function closeProvider() {
    if (login || pending.current) cancel()
    setError('')
    setNotice('')
    setSelectedProviderId(null)
  }

  const selectedProvider = selectedProviderId
    ? (providers.find((provider) => provider.id === selectedProviderId) ?? null)
    : null
  const providerAccounts = selectedProvider
    ? accounts.filter((account) => account.provider_id === selectedProvider.id)
    : []

  const hasComposioProviders = providers.some(usesComposio)

  return (
    <div className="space-y-3 text-[var(--st-text)]">
      {error && (
        <div role="alert">
          <Note tone="danger">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{error}</span>
              <button
                type="button"
                className="st-btn st-btn-ghost st-btn-sm"
                onClick={() => void refresh()}
                disabled={busy}
              >
                Refresh
              </button>
            </div>
          </Note>
        </div>
      )}

      {notice && (
        <div role="status">
          <Note tone="info">{notice}</Note>
        </div>
      )}

      {loading ? (
        <div className="st-card px-4 py-8 text-center">
          <p role="status" className="st-desc mx-auto inline-flex items-center gap-2">
            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            Loading connections…
          </p>
        </div>
      ) : providers.length === 0 && !error ? (
        <div className="st-card px-4 py-8 text-center">
          <p className="st-desc mx-auto">No connectors are available in this build.</p>
        </div>
      ) : selectedProvider ? (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <button
              ref={backButton}
              type="button"
              onClick={closeProvider}
              className="st-btn st-btn-ghost st-btn-sm"
            >
              <ArrowLeft size={13} aria-hidden="true" />
              All connectors
            </button>
          </div>

          {selectedProvider.id === 'github' && (
            <ConnectorGithubPanel
              provider={selectedProvider}
              accounts={providerAccounts}
              config={config}
              login={login}
              busy={busy}
              copiedCode={copiedCode}
              copyCodeError={copyCodeError}
              continueLinkRef={continueLink}
              onConnect={(account) => void connect(account)}
              onCancel={cancel}
              onCopyCode={() => void copyCode()}
              onChangeAccount={(account, action, allowWrites) => void change(account, action, allowWrites)}
            />
          )}

          {usesComposio(selectedProvider) && (
            <>
              <ComposioAccountPanel
                key={selectedProvider.id}
                providerId={selectedProvider.id}
                providerName={selectedProvider.name}
                setupNotice={selectedProvider.setup_notice}
                icon={<ProviderIcon providerId={selectedProvider.id} />}
                description={providerSummary(selectedProvider)}
                configured={composioConfigured}
                accounts={providerAccounts}
                onChanged={() => void refresh(true)}
              />
              {!composioConfigured && (
                <ComposioSetup
                  initialConfigured={composioConfigured}
                  onChanged={(configured) => {
                    setComposioConfigured(configured)
                    void refresh(true)
                  }}
                />
              )}
            </>
          )}
        </div>
      ) : (
        <ConnectorCatalogGrid
          providers={providers}
          accounts={accounts}
          hasComposioProviders={hasComposioProviders}
          composioConfigured={composioConfigured}
          search={search}
          category={category}
          cardRefs={cardRefs}
          onSearchChange={setSearch}
          onCategoryChange={setCategory}
          onComposioChanged={(configured) => {
            setComposioConfigured(configured)
            void refresh(true)
          }}
          onOpenProvider={openProvider}
        />
      )}
    </div>
  )
}

/** Present connector management directly from the chat command. */
export function ConnectorDialog({ onClose }: { onClose: () => void }) {
  return (
    <DialogShell
      ariaLabel="Connectors"
      onClose={onClose}
      className="flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden"
    >
      <header className="st-divider-b flex items-center justify-between gap-3 px-5 py-3.5">
        <h2 className="st-page-title">Connectors</h2>
        <button
          type="button"
          className="st-btn st-btn-ghost st-btn-icon"
          aria-label="Close connectors"
          onClick={onClose}
        >
          <X size={15} />
        </button>
      </header>
      <div className="st-scroll st-page-container min-h-0 flex-1 overflow-y-auto p-5">
        <ConnectorPanel />
      </div>
    </DialogShell>
  )
}
