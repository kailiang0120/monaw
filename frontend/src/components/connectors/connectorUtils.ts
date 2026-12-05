import { ApiError } from '../../lib/api/client'
import type { ConnectorAccount, ConnectorProvider } from '../../lib/api/connectors'

const PROVIDER_SUMMARY: Record<string, string> = {
  github: 'Repositories, issues, pull requests, and workflows.',
  gmail: 'Find and read Gmail messages.',
  outlook: 'Read Outlook mail and browse folders.',
}

export const CONNECTOR_CATEGORIES = [
  ['email', 'Email'],
  ['calendar', 'Calendars'],
  ['files', 'Files & documents'],
  ['knowledge', 'Notes & knowledge'],
  ['messaging', 'Messaging'],
  ['tasks', 'Tasks & projects'],
  ['development', 'Development'],
  ['other', 'Other'],
] as const

/** Translate provider failures into useful recovery instructions. */
export function connectorFailureMessage(error: unknown): string {
  const messages: Record<string, string> = {
    authorization_expired: 'The sign-in code expired. Start sign-in again.',
    authorization_invalid: 'Sign-in was cancelled or could not be verified. Try again.',
    account_exists: 'This GitHub account is already connected.',
    account_changed: 'This connection changed. Refresh and try again.',
    rate_limited: 'GitHub is receiving too many requests. Wait a moment and try again.',
    credentials_unavailable: 'Secure credential storage is unavailable on this device.',
    provider_unavailable: 'GitHub sign-in is not configured for this build.',
  }
  return error instanceof ApiError
    ? messages[error.code] || 'Could not update the connection. Try again.'
    : 'Could not reach Monaw. Check that the app is running, then retry.'
}

/** Keep older provider responses usable while new metadata supplies the category. */
export function providerCategory(provider: ConnectorProvider): string {
  const category =
    provider.category ??
    (provider.id === 'github'
      ? 'development'
      : ['gmail', 'outlook'].includes(provider.id)
        ? 'email'
        : 'other')
  return CONNECTOR_CATEGORIES.some(([id]) => id === category) ? category : 'other'
}

/** Detect managed providers without treating every future native adapter as Composio. */
export function usesComposio(provider: ConnectorProvider): boolean {
  return provider.connection_method === 'composio' || ['gmail', 'outlook'].includes(provider.id)
}

/** Prefer the adapter's description over client-side legacy copy. */
export function providerSummary(provider: ConnectorProvider): string {
  return (
    provider.description ||
    PROVIDER_SUMMARY[provider.id] ||
    `${provider.capabilities.length} available action${provider.capabilities.length === 1 ? '' : 's'}.`
  )
}

export function providerStatus(providerAccounts: ConnectorAccount[]): {
  label: string
  tone: 'neutral' | 'ok' | 'warn'
  dotClass: string
} {
  if (providerAccounts.length === 0) {
    return { label: 'Not connected', tone: 'neutral', dotClass: 'st-dot' }
  }
  const readyCount = providerAccounts.filter((account) => account.state === 'ready').length
  if (readyCount > 0) {
    return {
      label: readyCount === 1 ? 'Connected' : `${readyCount} connected`,
      tone: 'ok',
      dotClass: 'st-dot st-dot-ok',
    }
  }
  if (providerAccounts.some((account) => account.state === 'needs_reauth')) {
    return { label: 'Sign in again', tone: 'warn', dotClass: 'st-dot st-dot-warn' }
  }
  return { label: 'Disconnected', tone: 'neutral', dotClass: 'st-dot' }
}

export function accountStateLabel(state: string): { label: string; tone: 'ok' | 'warn' | 'neutral' } {
  if (state === 'ready') return { label: 'Connected', tone: 'ok' }
  if (state === 'needs_reauth') return { label: 'Sign in again', tone: 'warn' }
  return { label: state.replace(/_/g, ' '), tone: 'neutral' }
}
