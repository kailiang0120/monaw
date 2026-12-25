import { apiFetch, BASE, JSON_HEADERS, throwApiError } from './client'
import type {
  AgentSettings,
  AppEntry,
  ControllerPolicy,
  LocalModelDiscovery,
  LocalModelOptions,
  LocalModelTarget,
  LocalModelTest,
  ModelOptions,
  SandboxStatus,
  SettingsUpdatePayload,
  SpeechToTextStatus,
  StorageCleanResult,
  StorageUsage,
  WorkspaceInstructions,
} from './types'

export async function updateSettings(settings: SettingsUpdatePayload): Promise<AgentSettings> {
  const res = await apiFetch(`${BASE}/api/settings`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(settings),
  })
  if (!res.ok) await throwApiError(res, 'Failed to update settings')
  window.dispatchEvent(new Event('monaw:model-catalog-changed'))
  return res.json()
}

export async function fetchSettings(signal?: AbortSignal): Promise<AgentSettings> {
  const res = await apiFetch(`${BASE}/api/settings`, { signal })
  if (!res.ok) await throwApiError(res, 'Failed to fetch settings')
  return res.json()
}

export async function fetchModelOptions(signal?: AbortSignal): Promise<ModelOptions> {
  const res = await apiFetch(`${BASE}/api/settings/model-options`, { signal })
  if (!res.ok) await throwApiError(res, 'Failed to fetch model options')
  return res.json()
}

async function checkLocalServer<T>(path: string, body: LocalModelTarget, signal?: AbortSignal): Promise<T> {
  const res = await apiFetch(`${BASE}/api/settings/local-models/${path}`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
    signal,
  })
  if (!res.ok) await throwApiError(res, 'Failed to check the local model server')
  // The check may have learned what saved models can do.
  window.dispatchEvent(new Event('monaw:model-catalog-changed'))
  return res.json()
}

export function discoverLocalModels(target: LocalModelTarget, signal?: AbortSignal): Promise<LocalModelDiscovery> {
  return checkLocalServer('discover', target, signal)
}

export function testLocalModel(
  body: LocalModelTarget & { model: string; options: LocalModelOptions },
  signal?: AbortSignal,
): Promise<LocalModelTest> {
  return checkLocalServer('test', body, signal)
}

export interface OpenAIAccountStatus {
  connected: boolean
  // Sign in with ChatGPT: the account, whether it allowed plan use, and how
  // the last sign-in attempt ended.
  email?: string
  plan_usage?: boolean
  usage_url?: string
  login_pending?: boolean
  login_error?: string
  plan: string
  limits: Array<{
    limit_id: string
    limit_name: string
    window: 'primary' | 'secondary'
    used_percent: number | null
    window_duration_mins: number | null
    resets_at: number | null
  }>
  usage_error: string
}

export async function fetchOpenAIAccountStatus(signal?: AbortSignal): Promise<OpenAIAccountStatus> {
  const res = await apiFetch(`${BASE}/api/openai-account/status`, { signal })
  if (!res.ok) await throwApiError(res, 'Failed to fetch OpenAI account status')
  return res.json()
}

export async function startOpenAIAccountLogin(): Promise<{ auth_url: string; login_id: string }> {
  const res = await apiFetch(`${BASE}/api/openai-account/login`, { method: 'POST' })
  if (!res.ok) await throwApiError(res, 'Failed to start OpenAI account sign-in')
  return res.json()
}

export async function logoutOpenAIAccount(): Promise<OpenAIAccountStatus> {
  const res = await apiFetch(`${BASE}/api/openai-account/logout`, { method: 'POST' })
  if (!res.ok) await throwApiError(res, 'Failed to sign out of OpenAI account')
  window.dispatchEvent(new Event('monaw:model-catalog-changed'))
  return res.json()
}

export async function fetchWorkspaceInstructions(signal?: AbortSignal): Promise<WorkspaceInstructions> {
  const res = await apiFetch(`${BASE}/api/settings/workspace-instructions`, { signal })
  if (!res.ok) await throwApiError(res, 'Failed to fetch custom instructions')
  return res.json()
}

export async function updateWorkspaceInstructions(content: string): Promise<WorkspaceInstructions> {
  const res = await apiFetch(`${BASE}/api/settings/workspace-instructions`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ content }),
  })
  if (!res.ok) await throwApiError(res, 'Failed to save custom instructions')
  return res.json()
}

export async function resetWorkspaceInstructions(): Promise<WorkspaceInstructions> {
  const res = await apiFetch(`${BASE}/api/settings/workspace-instructions`, { method: 'DELETE' })
  if (!res.ok) await throwApiError(res, 'Failed to reset custom instructions')
  return res.json()
}

export async function fetchStorageUsage(signal?: AbortSignal): Promise<StorageUsage> {
  const res = await apiFetch(`${BASE}/api/settings/storage`, { signal })
  if (!res.ok) await throwApiError(res, 'Failed to measure storage')
  return res.json()
}

export async function cleanStorage(category: string): Promise<StorageCleanResult> {
  const res = await apiFetch(`${BASE}/api/settings/storage/${encodeURIComponent(category)}/clean`, { method: 'POST' })
  if (!res.ok) await throwApiError(res, 'Cleanup failed')
  return res.json()
}

export async function fetchSpeechToTextStatus(signal?: AbortSignal): Promise<SpeechToTextStatus> {
  const res = await apiFetch(`${BASE}/api/settings/speech-to-text`, { signal })
  if (!res.ok) await throwApiError(res, 'Failed to fetch speech-to-text status')
  return res.json()
}


export async function fetchSandboxStatus(signal?: AbortSignal): Promise<SandboxStatus> {
  const res = await apiFetch(`${BASE}/api/sandbox/status`, { signal })
  if (!res.ok) await throwApiError(res, 'Failed to fetch sandbox status')
  return res.json()
}

export async function resolveSandboxDockerImage(image: string): Promise<{
  image: string
  detail: string
  sandbox: SandboxStatus
}> {
  const res = await apiFetch(`${BASE}/api/sandbox/docker/resolve-image`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ image }),
  })
  if (!res.ok) await throwApiError(res, 'Failed to resolve Docker image')
  return res.json()
}

export async function fetchControllerPolicy(): Promise<ControllerPolicy> {
  const res = await apiFetch(`${BASE}/api/settings/controller-policy`)
  if (!res.ok) await throwApiError(res, 'Failed to fetch controller policy')
  return res.json()
}

export async function updateControllerPolicy(body: Partial<ControllerPolicy>): Promise<void> {
  const res = await apiFetch(`${BASE}/api/settings/controller-policy`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  })
  if (!res.ok) await throwApiError(res, 'Failed to update controller policy')
}

export async function fetchAllowlistedApps(): Promise<AppEntry[]> {
  const res = await apiFetch(`${BASE}/api/settings/allowlisted-apps`)
  if (!res.ok) await throwApiError(res, 'Failed to fetch allowlisted apps')
  return res.json()
}

export async function addAllowlistedApp(entry: {
  alias: string
  display_name: string
  exe_paths: string[]
}): Promise<AppEntry> {
  const res = await apiFetch(`${BASE}/api/settings/allowlisted-apps`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(entry),
  })
  if (!res.ok) await throwApiError(res, 'Failed to add app')
  return res.json()
}

export async function removeAllowlistedApp(alias: string): Promise<void> {
  const res = await apiFetch(`${BASE}/api/settings/allowlisted-apps/${alias}`, { method: 'DELETE' })
  if (!res.ok) await throwApiError(res, 'Failed to remove app')
}
