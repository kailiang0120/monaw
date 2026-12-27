import type { MutableRefObject } from 'react'
import type { ConnectorAccount, ConnectorProvider } from '../../lib/api/connectors'
import { ComposioSetup } from '../ComposioSetup'
import { ConnectorIcon as ProviderIcon } from '../ConnectorIcon'
import { Dropdown } from '../Dropdown'
import { Icon } from '../ui/Icon'
import { Badge, SearchInput } from '../ui/Panel'
import { CONNECTOR_CATEGORIES, providerCategory, providerStatus, providerSummary } from './connectorUtils'

export function ConnectorCatalogGrid({
  providers,
  accounts,
  hasComposioProviders,
  composioConfigured,
  search,
  category,
  cardRefs,
  onSearchChange,
  onCategoryChange,
  onComposioChanged,
  onOpenProvider,
}: {
  providers: ConnectorProvider[]
  accounts: ConnectorAccount[]
  hasComposioProviders: boolean
  composioConfigured: boolean
  search: string
  category: string
  cardRefs: MutableRefObject<Record<string, HTMLButtonElement | null>>
  onSearchChange: (value: string) => void
  onCategoryChange: (value: string) => void
  onComposioChanged: (configured: boolean) => void
  onOpenProvider: (providerId: string) => void
}) {
  const normalizedSearch = search.trim().toLowerCase()
  const anyMatches = providers.some(
    (provider) =>
      (category === 'all' || providerCategory(provider) === category) &&
      `${provider.name} ${providerSummary(provider)} ${CONNECTOR_CATEGORIES.find(([id]) => id === providerCategory(provider))?.[1]}`
        .toLowerCase()
        .includes(normalizedSearch),
  )

  return (
    <div className="ui-stack-3">
      {hasComposioProviders && (
        <ComposioSetup
          initialConfigured={composioConfigured}
          onChanged={onComposioChanged}
        />
      )}
      <div className="st-connector-filters">
        <div className="ui-min-w-0" style={{ flex: '1 1 12rem' }}>
          <SearchInput
            ariaLabel="Search connectors"
            placeholder="Search connectors"
            value={search}
            onChange={onSearchChange}
          />
        </div>
        <Dropdown
          className="st-connector-category-filter"
          ariaLabel="Connector category"
          value={category}
          onChange={onCategoryChange}
          options={[
            { value: 'all', label: 'All categories' },
            ...CONNECTOR_CATEGORIES.filter(([id]) =>
              providers.some((provider) => providerCategory(provider) === id),
            ).map(([value, label]) => ({ value, label })),
          ]}
        />
      </div>
      {CONNECTOR_CATEGORIES.map(([id, label]) => {
        const matchingProviders = providers
          .filter(
            (provider) =>
              providerCategory(provider) === id &&
              (category === 'all' || category === id) &&
              `${provider.name} ${providerSummary(provider)} ${label}`
                .toLowerCase()
                .includes(normalizedSearch),
          )
          .sort((a, b) => a.name.localeCompare(b.name))
        if (matchingProviders.length === 0) return null
        return (
          <section key={id} aria-label={label} className="ui-stack-2">
            <h4 className="st-connector-category">
              {label} <span>{matchingProviders.length}</span>
            </h4>
            <div className="st-grid-2">
              {matchingProviders.map((provider) => {
                const matching = accounts.filter(
                  (account) => account.provider_id === provider.id,
                )
                const status =
                  provider.setup_notice &&
                  !matching.some((account) => account.state === 'ready')
                    ? {
                        label: 'Unavailable',
                        tone: 'neutral' as const,
                        dotClass: 'st-dot',
                      }
                    : providerStatus(matching)
                const connectedLabels = matching
                  .filter((account) => account.state === 'ready')
                  .map((account) => account.label)

                const summary = providerSummary(provider)

                return (
                  <button
                    key={provider.id}
                    ref={(node) => {
                      cardRefs.current[provider.id] = node
                    }}
                    type="button"
                    onClick={() => onOpenProvider(provider.id)}
                    className={`st-connector-card${provider.setup_notice ? ' st-connector-card-unavailable' : ''}`}
                  >
                    <div className="ui-flex ui-w-full ui-shrink-0 ui-center ui-justify-between ui-gap-3">
                      <span className="st-connector-icon">
                        <ProviderIcon providerId={provider.id} />
                      </span>
                      <Badge tone={status.tone}>
                        <span className={status.dotClass} aria-hidden="true" />
                        {status.label}
                      </Badge>
                    </div>

                    <div className="ui-col ui-min-h-0 ui-min-w-0 ui-flex-1 ui-gap-1">
                      <div className="ui-flex ui-center ui-justify-between ui-gap-2">
                        <span className="st-label ui-truncate">{provider.name}</span>
                        <Icon
                          name="chevron-right"
                          size={14}
                          className="st-connector-chevron ui-shrink-0"
                        />
                      </div>
                      <p className="st-desc st-connector-desc" title={summary}>
                        {summary}
                      </p>
                      {connectedLabels.length > 0 && (
                        <p className="st-hint ui-truncate">{connectedLabels.join(', ')}</p>
                      )}
                    </div>
                  </button>
                )
              })}
            </div>
          </section>
        )
      })}
      {!anyMatches && (
        <p role="status" className="st-desc ui-py-4">
          No connectors match your search.
        </p>
      )}
    </div>
  )
}
