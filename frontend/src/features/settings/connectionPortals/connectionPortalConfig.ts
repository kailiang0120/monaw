import type { LocalProvider } from '../../../lib/api/types'

export type ConnectionPortalId = 'modelProviders' | 'webSearch' | 'telegram'

/** Keys with a field in a portal. */
type PortalSecretId =
  | 'openai'
  | 'google'
  | 'tavily'
  | 'keenable'
  | 'telegramBot'

/** Each local service also has its own key, edited beside its address. */
export type ConnectionSecretId = PortalSecretId | LocalProvider
export type ConnectionSecretValues = Record<PortalSecretId, string> & { [service: LocalProvider]: string | undefined }
export type ConnectionSecretStatuses = Record<PortalSecretId, boolean>

export const CONNECTION_SECRET_FIELDS: Record<
  PortalSecretId,
  {
    label: string
    statusLabel: string
    placeholder: string
  }
> = {
  openai: {
    label: 'OpenAI API Key',
    statusLabel: 'OpenAI key saved',
    placeholder: 'OpenAI API Key',
  },
  google: {
    label: 'Google API Key',
    statusLabel: 'Google key saved',
    placeholder: 'Google API Key',
  },
  tavily: {
    label: 'Tavily API Key',
    statusLabel: 'Tavily key saved',
    placeholder: 'Tavily API Key',
  },
  keenable: {
    label: 'Keenable API Key',
    statusLabel: 'Keenable key saved',
    placeholder: 'Keenable API Key',
  },
  telegramBot: {
    label: 'Telegram Bot Token',
    statusLabel: 'Telegram token saved',
    placeholder: 'Telegram Bot Token',
  },
}

export const CONNECTION_PORTALS: Array<{
  id: ConnectionPortalId
  label: string
  description: string
  secretIds: PortalSecretId[]
}> = [
  {
    id: 'modelProviders',
    label: 'Model providers',
    description: 'OpenAI and Google credentials for chat and image-reading model calls.',
    secretIds: ['openai', 'google'],
  },
  {
    id: 'webSearch',
    label: 'Web search',
    description: 'Tavily takes priority when both keys are saved. Keenable is used when no Tavily key is configured.',
    secretIds: ['tavily', 'keenable'],
  },
  {
    id: 'telegram',
    label: 'Telegram',
    description: 'Telegram bot credential and allowlist for the laptop connection bridge.',
    secretIds: ['telegramBot'],
  },
]

export const DEFAULT_CONNECTION_PORTAL: ConnectionPortalId = 'modelProviders'

export const CONNECTION_PORTAL_OPTIONS = CONNECTION_PORTALS.map((portal) => ({
  value: portal.id,
  label: portal.label,
}))
