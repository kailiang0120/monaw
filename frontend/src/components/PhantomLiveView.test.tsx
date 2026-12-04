import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { RunSnapshot } from '../lib/api/runs'
import { apiFetch } from '../lib/api/client'
import { PhantomLiveView } from './PhantomLiveView'

vi.mock('../lib/api/client', () => ({ BASE: 'http://local', apiFetch: vi.fn() }))

const run = { run_id: 'run-live', status: 'running' } as RunSnapshot

describe('PhantomLiveView', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks() })

  it('renders a real latest capture and its timestamp', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify({
      available: true, image_base64: 'cG5n', mime_type: 'image/png',
      captured_at: '2026-11-12T12:00:00Z', activity: 'Captured desktop window', freshness: 'live',
    }), { status: 200 }))
    render(<PhantomLiveView run={run} />)
    const image = await screen.findByRole('img', { name: 'Latest captured frame from the active run' })
    expect(image).toHaveAttribute('src', 'data:image/png;base64,cG5n')
    expect(screen.getByText('Captured desktop window')).toBeInTheDocument()
    expect(screen.getByText('Live window refresh')).toBeInTheDocument()
    expect(apiFetch).toHaveBeenCalledWith('http://local/api/runs/run-live/live-view')
  })

  it('shows unavailable trace and API errors without inventing a frame', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify({ available: false }), { status: 200 }))
    const { rerender } = render(<PhantomLiveView run={run} />)
    expect(await screen.findByText('Waiting for the run to capture a frame…')).toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    vi.mocked(apiFetch).mockResolvedValueOnce(new Response('{}', { status: 503 }))
    rerender(<PhantomLiveView run={{ ...run, run_id: 'run-error' }} />)
    expect(await screen.findByText('Preview unavailable (503)')).toBeInTheDocument()
  })

  it('can collapse and stops rendering when the run is no longer active', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify({ available: false }), { status: 200 }))
    const { rerender } = render(<PhantomLiveView run={run} />)
    await waitFor(() => expect(apiFetch).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Phantom Live View' }))
    expect(screen.getByRole('button', { name: 'Expand Phantom Live View' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Waiting for the run to capture a frame…')).not.toBeInTheDocument()
    rerender(<PhantomLiveView run={{ ...run, status: 'completed' }} />)
    expect(screen.queryByLabelText('Phantom live view')).not.toBeInTheDocument()
  })

  it('can be dismissed for the current run and reappears for a new run', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify({ available: false }), { status: 200 }))
    const { rerender } = render(<PhantomLiveView run={run} />)
    await waitFor(() => expect(apiFetch).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: 'Hide Phantom Live View' }))
    expect(screen.queryByLabelText('Phantom live view')).not.toBeInTheDocument()
    rerender(<PhantomLiveView run={{ ...run, run_id: 'run-next' }} />)
    expect(screen.getByLabelText('Phantom live view')).toBeInTheDocument()
  })
})
