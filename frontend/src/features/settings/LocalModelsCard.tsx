import { useEffect, useId, useRef, useState } from 'react'
import { Dropdown } from '../../components/Dropdown'
import { Icon, Spinner } from '../../components/ui/Icon'
import { Badge, Note, SettingsCard } from '../../components/ui/Panel'
import { discoverLocalModels, testLocalModel } from '../../lib/api/settings'
import type {
  AgentSettings, LocalModelDiscovery, LocalModelInfo, LocalModelOptions, LocalModelTest, LocalProvider, LocalService,
  LocalToolMode, ModelOptions,
} from '../../lib/api/types'
import { localProvider } from '../../lib/modelSelection'
import { SecretField } from './connectionPortals/ConnectionPortalPanel'
import {
  AUTOMATIC, DEFAULT_LOCAL_BASE_URL, LOCAL_SERVICE_TYPES, MAX_LOCAL_MODELS, MAX_LOCAL_SERVICES, TOOL_MODE_LABELS,
  isDefaultModel, modelOutlook, nameProblem, newLocalService, remoteHost, type ModelOutlook,
} from './localServices'
import { LOCAL_MODEL_COPY } from './settingsCopy'

type Llm = AgentSettings['llm']
type Change = (updater: (llm: Llm) => Llm) => void

const SERVER_NAMES: Record<string, string> = {
  ollama: 'Ollama', lmstudio: 'LM Studio', llamacpp: 'llama.cpp', compatible: 'OpenAI-compatible server',
}

export interface LocalServiceSecrets {
  value: (id: LocalProvider) => string
  saved: (serviceId: string) => boolean
  pendingClear: (id: LocalProvider) => boolean
  show: boolean
  onChange: (id: LocalProvider, value: string) => void
  onClear: (id: LocalProvider) => void
  onUndoClear: (id: LocalProvider) => void
  onToggle: () => void
}

function abilities(info: LocalModelInfo): string {
  const context = info.context_tokens ?? info.max_context_tokens
  return [
    info.tools == null ? 'Tool support not reported' : info.tools ? 'Supports tools' : 'No tool support',
    info.vision ? 'Reads images' : '',
    context ? `${context.toLocaleString()} tokens ${info.context_tokens ? 'loaded' : 'maximum'}` : '',
  ].filter(Boolean).join(' · ')
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Could not reach Monaw.'
}

/** Context sizes are chosen in steps of 1,024, so round a need up to one that is enough. */
const about = (tokens: number) => (Math.ceil(tokens / 1_024) * 1_024).toLocaleString()

/** List the user's own model servers, and edit one of them in place. */
export function LocalModelsCard({ llm, savedServices, modelOptions, secrets, onChange }: {
  llm: Llm
  /** The services as last saved: what a removed one returns to, and what the catalog describes. */
  savedServices: LocalService[]
  modelOptions: ModelOptions
  secrets: LocalServiceSecrets
  onChange: Change
}) {
  const [openId, setOpenId] = useState('')
  const undoRef = useRef<HTMLButtonElement>(null)
  const addRef = useRef<HTMLButtonElement>(null)
  const [justRemoved, setJustRemoved] = useState('')
  const services = llm.local_services
  const removed = savedServices.filter((saved) => !services.some((service) => service.id === saved.id))

  // The Remove button disappears with its editor, so move focus to what can bring the service back.
  useEffect(() => {
    if (justRemoved) (undoRef.current ?? addRef.current)?.focus()
  }, [justRemoved])

  const setServices = (update: (services: LocalService[]) => LocalService[]) =>
    onChange((current) => ({ ...current, local_services: update(current.local_services) }))
  const add = (type: (typeof LOCAL_SERVICE_TYPES)[number]) => {
    const service = newLocalService(type, [...services, ...removed])
    setServices((current) => [...current, service])
    setOpenId(service.id)
  }
  const remove = (id: string) => {
    setServices((current) => current.filter((service) => service.id !== id))
    setOpenId('')
    setJustRemoved(id)
  }
  const restore = (service: LocalService) => {
    setServices((current) => {
      const next = [...current]
      next.splice(Math.min(savedServices.indexOf(service), next.length), 0, service)
      return next
    })
    setJustRemoved('')
  }

  return (
    <SettingsCard title="Local models" description={LOCAL_MODEL_COPY.description} footnote={LOCAL_MODEL_COPY.footnote}>
      {services.map((service) => {
        const open = openId === service.id
        const host = remoteHost(service.base_url)
        const hasDefault = llm.provider === localProvider(service.id)
        const problem = nameProblem(service, services) || (service.base_url.trim() ? '' : 'Needs an address')
        return (
          <section key={service.id} className="st-row-stacked local-service" aria-label={service.name || 'Unnamed service'}>
            <div className="ui-flex ui-center ui-justify-between ui-gap-3">
              <div className="ui-min-w-0">
                <div className="ui-flex ui-wrap ui-center ui-gap-2">
                  <h5 className="st-label ui-break-words">{service.name || 'Unnamed service'}</h5>
                  {hasDefault && <Badge tone="accent">Default</Badge>}
                  {problem && !open && <Badge tone="danger">Needs attention</Badge>}
                </div>
                <p className="st-desc ui-break-words">
                  {[
                    service.models.length === 1 ? '1 model' : service.models.length ? `${service.models.length} models` : 'No models yet',
                    host ? `on ${host}` : service.base_url ? 'on this computer' : 'no address',
                  ].join(' · ')}
                </p>
              </div>
              <button
                type="button"
                className="st-btn st-btn-secondary ui-shrink-0"
                aria-expanded={open}
                aria-label={`${open ? 'Close' : 'Edit'} ${service.name || 'unnamed service'}`}
                onClick={() => setOpenId(open ? '' : service.id)}
              >
                {open ? 'Close' : 'Edit'}
              </button>
            </div>
            {open && (
              <LocalServiceEditor
                service={service}
                saved={savedServices.find((item) => item.id === service.id)}
                services={services}
                llm={llm}
                modelOptions={modelOptions}
                secrets={secrets}
                onChange={onChange}
                onRemove={() => remove(service.id)}
              />
            )}
          </section>
        )
      })}

      {removed.map((service) => (
        <section key={service.id} className="st-row-stacked local-service" aria-label={`${service.name}, removed`}>
          <div className="ui-flex ui-center ui-justify-between ui-gap-3">
            <div className="ui-min-w-0">
              <h5 className="st-label ui-break-words">{service.name}</h5>
              <p className="st-desc" role="status">
                Removed when you save, with its saved key. Scheduled tasks and Telegram chats that use its models will stop with an error.
              </p>
            </div>
            <button
              ref={service.id === justRemoved ? undoRef : undefined}
              type="button"
              className="st-btn st-btn-secondary ui-shrink-0"
              aria-label={`Undo removing ${service.name}`}
              onClick={() => restore(service)}
            >
              Undo
            </button>
          </div>
          {llm.provider === localProvider(service.id) && (
            <Note tone="warn">
              Your default model, {llm.model_name}, is in this service. Choose another default model, or chats will stop with an error.
            </Note>
          )}
        </section>
      ))}

      <div className="st-row-stacked local-service">
        <div>
          <p className="st-label" id="local-service-add">{services.length + removed.length ? 'Add another service' : 'Add your first service'}</p>
          {services.length + removed.length === 0 && (
            <p className="st-desc">Start your model server, then choose which one it is. You can change its name and address next.</p>
          )}
        </div>
        {services.length >= MAX_LOCAL_SERVICES ? (
          <p className="st-hint">You can keep up to {MAX_LOCAL_SERVICES} services. Remove one to add another.</p>
        ) : (
          <div className="ui-flex ui-wrap ui-gap-2" role="group" aria-labelledby="local-service-add">
            {LOCAL_SERVICE_TYPES.map((type, index) => (
              <button
                key={type.label}
                ref={index === 0 ? addRef : undefined}
                type="button"
                className="st-btn st-btn-secondary"
                aria-label={`Add ${type.label}`}
                onClick={() => add(type)}
              >
                <Icon name="add" size={14} />
                {type.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </SettingsCard>
  )
}

function LocalServiceEditor({ service, saved, services, llm, modelOptions, secrets, onChange, onRemove }: {
  service: LocalService
  saved?: LocalService
  services: LocalService[]
  llm: Llm
  modelOptions: ModelOptions
  secrets: LocalServiceSecrets
  onChange: Change
  onRemove: () => void
}) {
  const id = useId()
  const nameRef = useRef<HTMLInputElement>(null)
  const addressRef = useRef<HTMLInputElement>(null)
  const [discovery, setDiscovery] = useState<LocalModelDiscovery | null>(null)
  const [tests, setTests] = useState<Record<string, LocalModelTest>>({})
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [manual, setManual] = useState('')
  const [left, setLeft] = useState({ name: false, address: false })
  const pending = useRef<AbortController | null>(null)
  // Results live in this editor, so closing it or opening another service drops them.
  useEffect(() => () => pending.current?.abort(), [])
  useEffect(() => { (service.base_url ? nameRef : addressRef).current?.focus() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const provider = localProvider(service.id)
  const key = secrets.value(provider)
  const keySaved = secrets.saved(service.id)
  const keyCleared = secrets.pendingClear(provider)
  const host = remoteHost(service.base_url)
  const nameError = nameProblem(service, services)
  const addressError = left.address && !service.base_url.trim() ? 'Enter the address your server shows, such as 127.0.0.1:8080.' : ''
  const full = service.models.length >= MAX_LOCAL_MODELS
  // The catalog describes the saved service. It says nothing about an address that was just typed.
  const catalog = saved && saved.base_url === service.base_url
    ? modelOptions.providers.find((entry) => entry.id === provider) : undefined
  const needs = modelOutlook(
    AUTOMATIC, null, Object.values(tests)[0]?.capabilities ?? Object.values(catalog?.capabilities ?? {})[0],
  ).needs

  const update = (change: (service: LocalService) => LocalService) => onChange((current) => ({
    ...current, local_services: current.local_services.map((item) => item.id === service.id ? change(item) : item),
  }))
  /** Results describe one address and key, so an edit to either discards them. */
  const forgetResults = () => {
    pending.current?.abort()
    pending.current = null
    setBusy('')
    setDiscovery(null)
    setTests({})
    setError('')
  }
  const setOption = (model: string, change: Partial<LocalModelOptions>) => update((current) => ({
    ...current, options: { ...current.options, [model]: { ...AUTOMATIC, ...current.options[model], ...change } },
  }))
  const addModel = (model: string) => update((current) => (
    current.models.includes(model) ? current : { ...current, models: [...current.models, model] }
  ))
  const addManual = () => {
    const model = manual.trim()
    if (!model || full) return
    addModel(model)
    setManual('')
  }

  const run = async <T,>(label: string, request: (signal: AbortSignal) => Promise<T>, done: (result: T) => void) => {
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    setBusy(label)
    setError('')
    try {
      const result = await request(controller.signal)
      if (!controller.signal.aborted) done(result)
    } catch (failure) {
      if (!controller.signal.aborted) setError(errorText(failure))
    } finally {
      if (pending.current === controller) {
        pending.current = null
        setBusy('')
      }
    }
  }
  const cancel = () => {
    pending.current?.abort()
    pending.current = null
    setBusy('')
  }
  // An omitted key lets the backend use the saved one, which it only sends to the saved address.
  const target = () => ({
    service_id: service.id, base_url: service.base_url, ...(key || keyCleared ? { api_key: key } : {}),
  })
  const testConnection = () => {
    setDiscovery(null)
    void run('connection', (signal) => discoverLocalModels(target(), signal), setDiscovery)
  }
  const testModel = (model: string) => {
    setTests(({ [model]: _previous, ...rest }) => rest)
    void run(model, (signal) => testLocalModel({
      ...target(), model, options: { ...AUTOMATIC, ...service.options[model] },
    }, signal), (result) => setTests((current) => ({ ...current, [model]: result })))
  }

  return (
    <div className="local-service-editor">
      <div className="st-grid-2">
        <div className="ui-stack-1">
          <label className="st-label" htmlFor={`${id}-name`}>Name</label>
          <input
            ref={nameRef}
            id={`${id}-name`}
            value={service.name}
            maxLength={60}
            className="st-input"
            aria-invalid={Boolean(nameError) || undefined}
            aria-describedby={nameError ? `${id}-name-error` : undefined}
            onChange={(event) => { const name = event.target.value; update((current) => ({ ...current, name })) }}
          />
          {nameError && <p id={`${id}-name-error`} className="st-hint ui-danger-text">{nameError}</p>}
        </div>
        <div className="ui-stack-1">
          <label className="st-label" htmlFor={`${id}-address`}>Server address</label>
          <input
            ref={addressRef}
            id={`${id}-address`}
            value={service.base_url}
            maxLength={500}
            placeholder={DEFAULT_LOCAL_BASE_URL}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className="st-input"
            aria-invalid={Boolean(addressError) || undefined}
            aria-describedby={addressError ? `${id}-address-error` : undefined}
            onBlur={() => setLeft((current) => ({ ...current, address: true }))}
            onChange={(event) => {
              const base_url = event.target.value
              forgetResults()
              update((current) => ({ ...current, base_url }))
            }}
          />
          {addressError && <p id={`${id}-address-error`} className="st-hint ui-danger-text">{addressError}</p>}
        </div>
      </div>
      {host && (
        <Note tone="warn">
          {host} is not this computer. Chats that use its models, including files and screenshots, are sent there.
        </Note>
      )}
      <SecretField
        label="API key (optional)"
        statusLabel={`Key saved for ${service.name}`}
        placeholder={keySaved && !keyCleared ? 'A key is saved. Type to replace it.' : 'Only if your server asks for one'}
        value={key}
        saved={keySaved}
        pendingClear={keyCleared}
        show={secrets.show}
        onChange={(value) => { forgetResults(); secrets.onChange(provider, value) }}
        onDelete={() => { forgetResults(); secrets.onClear(provider) }}
        onUndoDelete={() => { forgetResults(); secrets.onUndoClear(provider) }}
        onToggle={secrets.onToggle}
      />
      {saved && saved.base_url !== service.base_url && keySaved && !key && !keyCleared && (
        <Note tone="warn">After you save, this service’s key is sent to the new address. Clear it if this is a different server.</Note>
      )}
      <div className="ui-flex ui-wrap ui-center ui-gap-2">
        <button type="button" className="st-btn st-btn-secondary" disabled={!!busy || !service.base_url.trim()} onClick={testConnection}>
          {busy === 'connection' && <Spinner size={12} />}
          {busy === 'connection' ? 'Connecting…' : 'Test connection'}
        </button>
        {busy === 'connection' && <button type="button" className="st-btn st-btn-ghost" onClick={cancel}>Cancel</button>}
        <span role="status" className="st-hint">
          {discovery?.ok ? `Connected to ${SERVER_NAMES[discovery.server] ?? 'the server'}`
            : !service.base_url.trim() ? 'Enter an address to test it.' : ''}
        </span>
      </div>
      {(error || (discovery && !discovery.ok)) && <Note tone="danger" role="alert">{error || discovery?.error}</Note>}

      {discovery?.ok && (
        <div className="local-service-part">
          <h6 className="st-label">Models on this server</h6>
          {discovery.models.length === 0 ? (
            <p className="st-desc">The server lists no chat models. Download or load one there, or enter its model ID below.</p>
          ) : (
            <ul className="local-model-list">
              {discovery.models.map((info) => (
                <li key={info.id}>
                  <div className="ui-min-w-0">
                    <p className="ui-break-words">{info.id}</p>
                    <p className="st-desc">
                      {info.remote_host ? `Runs in the cloud at ${info.remote_host}, so it can’t be added as a local model.` : abilities(info)}
                    </p>
                  </div>
                  {!info.remote_host && (service.models.includes(info.id) ? <Badge>Added</Badge> : (
                    <button type="button" className="st-btn st-btn-secondary" disabled={full} aria-label={`Add ${info.id}`} onClick={() => addModel(info.id)}>
                      Add
                    </button>
                  ))}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="local-service-part">
        <h6 className="st-label">Models in Monaw</h6>
        {service.models.length === 0
          ? <p className="st-desc">Test the connection to see the server’s models, or enter a model ID.</p>
          : (
            <p className="st-desc">
              Full tools lets a model use everything Monaw can do and needs about {about(needs.full)} tokens of context.
              Essential tools only finds, reads, and edits files, and needs about {about(needs.essential)}.
            </p>
          )}
        {service.models.map((model) => {
          const options = { ...AUTOMATIC, ...service.options[model] }
          const test = tests[model]
          const known = catalog?.capabilities?.[model]
          const savedOptions = { ...AUTOMATIC, ...saved?.options[model] }
          // A chat's last report, without the parts that came from the user's own choices.
          const remembered = known?.checked ? {
            tools: savedOptions.tools === 'on' ? null : known.tools,
            context_tokens: known.context_known && !savedOptions.context_tokens ? known.context_tokens : null,
          } as LocalModelInfo : null
          return (
            <LocalModelRow
              key={model}
              model={model}
              options={options}
              test={test}
              outlook={modelOutlook(
                options, test?.model ?? discovery?.models.find((info) => info.id === model) ?? remembered,
                test?.capabilities ?? known,
              )}
              isDefault={isDefaultModel(llm, service.id, model)}
              busy={busy}
              onTest={() => testModel(model)}
              onCancel={cancel}
              onOptions={(change) => setOption(model, change)}
              onDefault={() => onChange((current) => ({ ...current, provider, model_name: model }))}
              onRemove={() => update((current) => ({ ...current, models: current.models.filter((name) => name !== model) }))}
            />
          )
        })}
        <div className="ui-stack-1">
          <label className="st-label" htmlFor={`${id}-manual`}>Add a model by ID</label>
          <div className="ui-flex ui-gap-2">
            <input
              id={`${id}-manual`}
              value={manual}
              maxLength={200}
              onChange={(event) => setManual(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addManual() } }}
              placeholder="The exact ID your server uses"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              className="st-input"
            />
            <button type="button" className="st-btn st-btn-secondary" disabled={!manual.trim() || full} aria-label="Add this model ID" onClick={addManual}>
              Add
            </button>
          </div>
          {full && <p className="st-hint">You can keep up to {MAX_LOCAL_MODELS} models here. Remove one to add another.</p>}
        </div>
      </div>

      <div className="local-service-part">
        <button type="button" className="st-btn st-btn-ghost ui-danger-text local-service-remove" aria-label={`Remove service ${service.name}`} onClick={onRemove}>
          Remove service
        </button>
      </div>
    </div>
  )
}

function LocalModelRow({ model, options, test, outlook, isDefault, busy, onTest, onCancel, onOptions, onDefault, onRemove }: {
  model: string
  options: LocalModelOptions
  test?: LocalModelTest
  outlook: ModelOutlook
  isDefault: boolean
  busy: string
  onTest: () => void
  onCancel: () => void
  onOptions: (change: Partial<LocalModelOptions>) => void
  onDefault: () => void
  onRemove: () => void
}) {
  const id = useId()
  const [showOptions, setShowOptions] = useState(false)
  const failed = Boolean(options.tool_mode !== 'chat' && test?.ok && test.tool_check === 'failed')
  const status = failed ? 'Tool test failed' : outlook.mode ? `Works as ${TOOL_MODE_LABELS[outlook.mode].toLowerCase()}` : 'Not tested'
  const limited = failed || (outlook.mode === 'chat' && outlook.reason !== 'chosen')
  return (
    <section className="local-model" aria-label={model}>
      <div className="ui-flex ui-wrap ui-center ui-gap-2">
        <p className="local-model-name ui-break-words">{model}</p>
        {isDefault && <Badge tone="accent">Default model</Badge>}
        <Badge tone={limited ? 'warn' : outlook.mode && outlook.mode !== 'chat' ? 'ok' : 'neutral'}>{status}</Badge>
      </div>
      <div className="local-model-controls">
        <div className="local-model-mode">
          <Dropdown<LocalToolMode>
            ariaLabel={`Tools for ${model}`}
            value={options.tool_mode}
            options={(['full', 'essential', 'chat'] as const).map((value) => ({ value, label: TOOL_MODE_LABELS[value] }))}
            onChange={(tool_mode) => onOptions({ tool_mode })}
          />
        </div>
        <button type="button" className="st-btn st-btn-secondary" disabled={!!busy} aria-label={`${busy === model ? 'Testing' : 'Test'} ${model}`} onClick={onTest}>
          {busy === model && <Spinner size={12} />}
          {busy === model ? 'Testing…' : 'Test'}
        </button>
        {busy === model && <button type="button" className="st-btn st-btn-ghost" onClick={onCancel}>Cancel test</button>}
        <button
          type="button"
          className="st-btn st-btn-ghost"
          aria-expanded={showOptions}
          aria-label={`${showOptions ? 'Hide options' : 'Options'} for ${model}`}
          onClick={() => setShowOptions((open) => !open)}
        >
          {showOptions ? 'Hide options' : 'Options'}
        </button>
        {!isDefault && (
          <>
            <button type="button" className="st-btn st-btn-ghost" aria-label={`Make default: ${model}`} onClick={onDefault}>
              Make default
            </button>
            <button type="button" className="st-btn st-btn-ghost ui-danger-text" aria-label={`Remove ${model}`} onClick={onRemove}>
              Remove
            </button>
          </>
        )}
      </div>
      {showOptions && (
        <div className="local-model-options">
          <div className="ui-stack-1">
            <span className="st-hint">Tool calls</span>
            <Dropdown<LocalModelOptions['tools']>
              ariaLabel={`Tool calls for ${model}`}
              value={options.tools}
              options={[{ value: 'auto', label: 'As the server reports' }, { value: 'on', label: 'Supported' }]}
              onChange={(tools) => onOptions({ tools })}
            />
          </div>
          <div className="ui-stack-1">
            <span className="st-hint">Images</span>
            <Dropdown<LocalModelOptions['vision']>
              ariaLabel={`Images for ${model}`}
              value={options.vision}
              options={[
                { value: 'auto', label: 'As the server reports' }, { value: 'on', label: 'Supported' }, { value: 'off', label: 'Do not send' },
              ]}
              onChange={(vision) => onOptions({ vision })}
            />
          </div>
          <div className="ui-stack-1">
            <label className="st-hint" htmlFor={`${id}-context`}>Context size (tokens)</label>
            <input
              id={`${id}-context`}
              type="number"
              min={0}
              max={4_000_000}
              step={1024}
              aria-label={`Context size for ${model}`}
              value={options.context_tokens || ''}
              placeholder="As the server reports"
              onChange={(event) => onOptions({
                context_tokens: Math.min(4_000_000, Math.max(0, Math.trunc(Number(event.target.value)) || 0)),
              })}
              className="st-input"
            />
          </div>
          {isDefault && <p className="st-hint">To remove this model, choose another default model first.</p>}
        </div>
      )}
      {test && <TestResult test={test} options={options} onOptions={onOptions} />}
      {!failed && <OutlookNote outlook={outlook} chosen={options.tool_mode} onOptions={onOptions} />}
    </section>
  )
}

/** Say why the chosen tools will not be used, and what would change that. */
function OutlookNote({ outlook, chosen, onOptions }: {
  outlook: ModelOutlook
  chosen: LocalToolMode
  onOptions: (change: Partial<LocalModelOptions>) => void
}) {
  if (chosen === 'chat') return null
  if (outlook.reason === 'no_tools') {
    return (
      <Note tone="warn">
        The server does not report tool support for this model, so chats have no tools. If it does support them, set Tool calls to Supported in its options.
      </Note>
    )
  }
  if (outlook.reason !== 'too_small') return null
  const size = outlook.context.toLocaleString()
  return (
    <Note tone="warn">
      {outlook.contextAssumed
        ? `The server does not report this model’s context size, so Monaw assumes ${size} tokens. Enter the real size in its options.`
        : `${size} tokens of context is too small for ${TOOL_MODE_LABELS[chosen]}, which needs about ${about(outlook.needs[chosen])}. Chats will have no tools.`}
      {chosen === 'full' && !outlook.contextAssumed && outlook.context >= outlook.needs.essential && (
        <>
          {' '}
          <button type="button" className="model-picker-retry" onClick={() => onOptions({ tool_mode: 'essential' })}>Use Essential tools</button>
        </>
      )}
    </Note>
  )
}

function TestResult({ test, options, onOptions }: {
  test: LocalModelTest
  options: LocalModelOptions
  onOptions: (change: Partial<LocalModelOptions>) => void
}) {
  if (!test.ok) return <Note tone="danger" role="alert">{test.error || 'The model did not answer.'}</Note>
  const seconds = `${(test.duration_ms / 1000).toFixed(1)} s`
  if (test.tool_check === 'skipped') {
    return <Note role="status">{`The model answered in ${seconds}. Its tool calls were not tested.`}</Note>
  }
  if (test.tool_check === 'failed') {
    return (
      <Note tone="warn" role="status">
        {`The model answers, but its tool call did not work. ${test.tool_detail} `}
        {options.tool_mode !== 'chat' && (
          <button type="button" className="model-picker-retry" onClick={() => onOptions({ tool_mode: 'chat' })}>Use for chat only</button>
        )}
      </Note>
    )
  }
  return (
    <Note role="status">
      {`Tool call passed in ${seconds}. ${test.tool_detail}`}
      {options.tools === 'auto' && test.model?.tools == null && (
        <>
          {' The server does not report tool support, so confirm it here. '}
          <button type="button" className="model-picker-retry" onClick={() => onOptions({ tools: 'on' })}>Use its tool calls</button>
        </>
      )}
    </Note>
  )
}
