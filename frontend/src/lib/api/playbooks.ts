import { apiFetch, BASE, JSON_HEADERS, throwApiError } from './client'

export interface PlaybookSummary {
  id: string
  name: string
  trigger_intent: string
  trigger_examples: string[]
  version: number
  success_count: number
  last_healed_at: string | null
}

export interface Playbook extends PlaybookSummary {
  parameters_schema: Record<string, unknown>
  steps: Array<Record<string, unknown>>
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(`${BASE}${path}`, init)
  if (!response.ok) await throwApiError(response)
  return response.json() as Promise<T>
}

export function fetchPlaybooks(): Promise<PlaybookSummary[]> {
  return requestJson('/api/playbooks')
}

export function fetchPlaybook(id: string): Promise<Playbook> {
  return requestJson(`/api/playbooks/${encodeURIComponent(id)}`)
}

export async function deletePlaybook(id: string): Promise<void> {
  const response = await apiFetch(`${BASE}/api/playbooks/${encodeURIComponent(id)}`, { method: 'DELETE' })
  if (!response.ok) await throwApiError(response)
}

export function importPlaybook(document: unknown): Promise<Playbook> {
  return requestJson('/api/playbooks/import', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(document) })
}

export function updatePlaybookTriggers(id: string, expectedVersion: number, triggerExamples: string[]): Promise<Playbook> {
  return requestJson(`/api/playbooks/${encodeURIComponent(id)}/trigger-examples`, {
    method: 'PATCH', headers: JSON_HEADERS,
    body: JSON.stringify({ expected_version: expectedVersion, trigger_examples: triggerExamples }),
  })
}

export function updatePlaybookDateDefaults(id: string, expectedVersion: number, sources: Record<string, string | null>): Promise<Playbook> {
  return requestJson(`/api/playbooks/${encodeURIComponent(id)}/parameter-sources`, {
    method: 'PATCH', headers: JSON_HEADERS,
    body: JSON.stringify({ expected_version: expectedVersion, sources }),
  })
}

export function updatePlaybookSemanticRouting(id: string, expectedVersion: number, enabled: boolean): Promise<Playbook> {
  return requestJson(`/api/playbooks/${encodeURIComponent(id)}/semantic-routing`, {
    method: 'PATCH', headers: JSON_HEADERS,
    body: JSON.stringify({ expected_version: expectedVersion, enabled }),
  })
}

export function fetchPlaybookCompileEligibility(runId: string, signal?: AbortSignal): Promise<{ eligible: boolean; reason: string; steps?: string[] }> {
  return requestJson(`/api/playbooks/compile-eligibility/${encodeURIComponent(runId)}`, { signal })
}

export function compilePlaybookFromRun(runId: string, name: string, triggerIntent: string): Promise<Playbook> {
  return requestJson('/api/playbooks/compile', {
    method: 'POST', headers: JSON_HEADERS,
    body: JSON.stringify({ run_id: runId, name, trigger_intent: triggerIntent }),
  })
}

export async function exportPlaybook(id: string): Promise<unknown> {
  return requestJson(`/api/playbooks/${encodeURIComponent(id)}/export`)
}
