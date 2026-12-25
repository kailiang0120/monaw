import { apiFetch, BASE, throwApiError } from './client'

/** Where a screen snapshot goes with the model selected now. Nothing is sent to find out. */
export interface ScreenDestination {
  /** Sent back with the snapshot, so it can never go anywhere else. */
  key: string
  connection: string
  model_label: string
  local: boolean
  /** The other computer that runs a local model, or "" for this one and for cloud models. */
  host: string
  tools: boolean
  /** Why a snapshot can't be sent now, or "". */
  problem: string
}

export async function fetchScreenDestination(): Promise<ScreenDestination> {
  const res = await apiFetch(`${BASE}/api/screen/destination`)
  if (!res.ok) return throwApiError(res, 'Couldn’t check your model')
  return res.json()
}

export function destinationLabel({ connection, model_label, local, host }: ScreenDestination): string {
  const place = !local ? 'in the cloud' : host ? `on another computer, ${host}` : 'on this computer'
  return `${model_label} ${place} (${connection})`
}
