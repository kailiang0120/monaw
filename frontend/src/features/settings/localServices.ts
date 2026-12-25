import type { AgentSettings, LocalModelCapabilities, LocalModelInfo, LocalModelOptions, LocalService, LocalToolMode } from '../../lib/api/types'
import { localProvider } from '../../lib/modelSelection'

/** Ollama's default address (backend DEFAULT_LOCAL_BASE_URL). */
export const DEFAULT_LOCAL_BASE_URL = 'http://127.0.0.1:11434/v1'
export const AUTOMATIC: LocalModelOptions = { tool_mode: 'full', tools: 'auto', vision: 'auto', context_tokens: 0 }
export const MAX_LOCAL_SERVICES = 20
export const MAX_LOCAL_MODELS = 50
/** What the backend assumes when neither the server nor the user gives a size. */
const ASSUMED_CONTEXT = 4_096
/** Until a chat has measured what each mode's instructions and tools need. */
const DEFAULT_NEEDS = { full: 32_768, essential: 8_192 }

export const LOCAL_SERVICE_TYPES = [
  { label: 'Ollama', url: DEFAULT_LOCAL_BASE_URL },
  { label: 'LM Studio', url: 'http://127.0.0.1:1234/v1' },
  { label: 'llama.cpp', url: 'http://127.0.0.1:8080/v1' },
  { label: 'Other server', url: '' },
] as const

export const TOOL_MODE_LABELS: Record<LocalToolMode, string> = {
  full: 'Full tools', essential: 'Essential tools', chat: 'Chat only',
}

const nameKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase()

/** The host an address reaches, or '' for this computer and unfinished text. */
export function remoteHost(address: string): string {
  const text = address.trim()
  try {
    const { hostname } = new URL(/^https?:\/\//i.test(text) ? text : `http://${text}`)
    return hostname === 'localhost' || hostname === '[::1]' || hostname === '0.0.0.0' || /^127(?:\.\d+){3}$/.test(hostname)
      ? '' : hostname
  } catch {
    return ''
  }
}

/** A name no other service has, so two of the same kind can be told apart. */
export function uniqueServiceName(name: string, services: LocalService[]): string {
  const taken = new Set(services.map((service) => nameKey(service.name)))
  for (let number = 1; ; number += 1) {
    const candidate = number === 1 ? name : `${name} ${number}`
    if (!taken.has(nameKey(candidate))) return candidate
  }
}

/** The ID is random and permanent: a removed service's schedules and key never reach a new one. */
export function newLocalService(type: (typeof LOCAL_SERVICE_TYPES)[number], services: LocalService[]): LocalService {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(6)), (byte) => byte.toString(16).padStart(2, '0')).join('')
  const name = uniqueServiceName(type.url ? type.label : 'Local server', services)
  return { id, name, base_url: type.url, models: [], options: {} }
}

export function nameProblem(service: LocalService, services: LocalService[]): string {
  if (!service.name.trim()) return 'Enter a name for this service.'
  return services.some((other) => other.id !== service.id && nameKey(other.name) === nameKey(service.name))
    ? 'Another service has this name. Choose a different one.' : ''
}

/** The first thing that stops the services from being saved, or ''. */
export function localServicesProblem(services: LocalService[]): string {
  for (const service of services) {
    if (nameProblem(service, services)) return 'Give each local service its own name before saving.'
    if (!service.base_url.trim()) return `Enter the server address of ${service.name} before saving.`
  }
  return ''
}

export function isDefaultModel(llm: AgentSettings['llm'], serviceId: string, model: string): boolean {
  return llm.provider === localProvider(serviceId) && llm.model_name === model
}

export interface ModelOutlook {
  /** What chats will use; null while the model's abilities are unknown. */
  mode: LocalToolMode | null
  reason: '' | 'chosen' | 'no_tools' | 'too_small'
  context: number
  contextAssumed: boolean
  needs: { full: number; essential: number }
}

/** What chats will do with these unsaved options, by the same rules as the backend. */
export function modelOutlook(
  options: LocalModelOptions,
  report: LocalModelInfo | null | undefined,
  known: LocalModelCapabilities | null | undefined,
): ModelOutlook {
  const needs = known
    ? { full: known.full_context_tokens, essential: known.essential_context_tokens } : DEFAULT_NEEDS
  const reported = report?.context_tokens ?? 0
  const size = reported && options.context_tokens ? Math.min(reported, options.context_tokens) : reported || options.context_tokens
  const outlook = { context: size || ASSUMED_CONTEXT, contextAssumed: !size, needs }
  if (options.tool_mode === 'chat') return { ...outlook, mode: 'chat', reason: 'chosen' }
  if (!report && !(options.tools === 'on' && size)) return { ...outlook, mode: null, reason: '' }
  if (options.tools !== 'on' && report?.tools !== true) return { ...outlook, mode: 'chat', reason: 'no_tools' }
  return outlook.context < needs[options.tool_mode]
    ? { ...outlook, mode: 'chat', reason: 'too_small' }
    : { ...outlook, mode: options.tool_mode, reason: '' }
}
