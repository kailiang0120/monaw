import { useEffect, useState } from 'react'
import { connectorRequest, type ConnectorAccount, type ConnectorProvider } from '../lib/api/connectors'

export interface ConnectorCommand {
  command: string
  label: string
  description: string
  providerId: string
}

/** Refresh on each opening so disconnected or disabled services disappear. */
export function useConnectedConnectorCommands(open: boolean) {
  const [commands, setCommands] = useState<ConnectorCommand[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setCommands([])
    setLoading(true)
    setError('')
    void Promise.all([
      connectorRequest<{ providers: ConnectorProvider[] }>('/providers'),
      connectorRequest<{ accounts: ConnectorAccount[] }>('/accounts'),
    ]).then(([{ providers }, { accounts }]) => {
      if (cancelled) return
      setCommands(providers.flatMap((provider) => {
        const ready = accounts.filter((account) => account.provider_id === provider.id
          && account.enabled && account.state === 'ready' && account.enabled_capabilities.length > 0)
        if (!ready.length || provider.id === 'compact') return []
        return [{
          command: `/${provider.id}`,
          label: provider.name,
          description: ready.map((account) => account.label).join(', '),
          providerId: provider.id,
        }]
      }).sort((a, b) => a.label.localeCompare(b.label)))
    }).catch(() => {
      if (!cancelled) setError('Could not load connected apps. Try again.')
    }).finally(() => {
      if (!cancelled) setLoading(false)
    })
    return () => { cancelled = true }
  }, [open, refresh])

  return { commands, loading, error, retry: () => setRefresh((current) => current + 1) }
}
