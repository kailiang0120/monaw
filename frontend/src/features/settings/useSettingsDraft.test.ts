import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AgentSettings } from '../../lib/api/types'
import { FALLBACK_MODEL_OPTIONS, normalizeDraft } from './settingsConfig'
import { FOOTER_COPY } from './settingsCopy'
import { useSettingsDraft } from './useSettingsDraft'

const mocks = vi.hoisted(() => ({ updateSettings: vi.fn() }))

vi.mock('../../lib/api/settings', () => ({ updateSettings: mocks.updateSettings }))

type Server = AgentSettings['mcp']['servers'][number]

function buildSettings(overrides: Partial<AgentSettings> = {}): AgentSettings {
  return normalizeDraft({
    llm: { provider: 'openai', model_name: '', reasoning_effort: 'medium' },
    permissions: { mode: 'default', confirmations: {}, allow_delete: false },
    mcp: { enabled: true, servers: [] },
    browser: { screenshots_dir: '', allowed_domains: [] },
    tools: { skills: {} },
    identity: { agent_name: 'Monaw' },
    api_keys: { has_openai_key: false, has_google_key: false, has_tavily_key: false, has_keenable_key: false, has_telegram_bot_token: false },
    telegram_allowed_user_ids: '',
    telegram_allowed_chat_ids: '',
    settings_version: 'v1',
    available_skills: [],
    ...overrides,
  } as unknown as AgentSettings)
}

function server(overrides: Partial<Server> = {}): Server {
  return { server_id: 'srv-1', name: 'notes', transport: 'stdio', env: {}, headers: {}, ...overrides } as Server
}

function loaded(settings = buildSettings()) {
  const hook = renderHook(() => useSettingsDraft())
  act(() => hook.result.current.load(settings))
  return hook
}

describe('useSettingsDraft', () => {
  it('reconciles installed skills without losing other unsaved edits or secrets', () => {
    const { result } = loaded()
    act(() => {
      result.current.updateDraft((current) => ({ ...current, identity: { ...current.identity, agent_name: 'Edited name' } }))
      result.current.setSecret('openai', 'unsaved-key')
    })
    act(() => result.current.reconcileInstalledSkills(buildSettings({
      tools: { skills: { imported: true } }, settings_version: 'v2',
    }), ['imported']))
    expect(result.current.draft?.identity.agent_name).toBe('Edited name')
    expect(result.current.secrets.openai).toBe('unsaved-key')
    expect(result.current.draft?.tools.skills.imported).toBe(true)
    expect(result.current.draft?.settings_version).toBe('v2')
    expect(result.current.isDirty).toBe(true)
  })

  it('does not mark an immediate skill installation as an unsaved settings edit', () => {
    const { result } = loaded()
    act(() => result.current.reconcileInstalledSkills(buildSettings({ tools: { skills: { imported: true } } }), ['imported']))
    expect(result.current.isDirty).toBe(false)
  })

  beforeEach(() => {
    mocks.updateSettings.mockReset()
  })

  afterEach(() => {
    cleanup()
    delete window.electronAPI
  })

  it('is dirty only while the draft differs from the saved copy', () => {
    const { result } = loaded()
    expect(result.current.isDirty).toBe(false)

    act(() => result.current.updateDraft((current) => ({ ...current, memory: { ...current.memory, enabled: false } })))
    expect(result.current.isDirty).toBe(true)

    act(() => result.current.updateDraft((current) => ({ ...current, memory: { ...current.memory, enabled: true } })))
    expect(result.current.isDirty).toBe(false)
  })

  it('ignores surrounding whitespace in the Telegram allowlists', () => {
    const { result } = loaded(buildSettings({ telegram_allowed_user_ids: '123' }))

    act(() => result.current.updateDraft((current) => ({ ...current, telegram_allowed_user_ids: ' 123 ' })))
    expect(result.current.isDirty).toBe(false)

    act(() => result.current.updateDraft((current) => ({ ...current, telegram_allowed_user_ids: '123, 456' })))
    expect(result.current.isDirty).toBe(true)
  })

  it('defaults old settings to concise and only sends execution detail as presentation metadata', async () => {
    const { result } = loaded(buildSettings({ execution_detail: 'simple' }))
    expect(result.current.draft?.execution_detail).toBe('simple')
    mocks.updateSettings.mockResolvedValue(buildSettings({ execution_detail: 'developer', settings_version: 'v2' }))

    act(() => result.current.updateDraft((current) => ({ ...current, execution_detail: 'developer' })))
    expect(result.current.isDirty).toBe(true)

    let outcome = ''
    await act(async () => { outcome = await result.current.save(FALLBACK_MODEL_OPTIONS) })

    expect(outcome).toBe('saved')
    expect(mocks.updateSettings.mock.calls[0][0]).toMatchObject({ execution_detail: 'developer' })
    expect(result.current.draft?.execution_detail).toBe('developer')
    expect(result.current.isDirty).toBe(false)
  })

  it('keeps a failed mode change unsaved so the main execution view can stay on its last saved mode', async () => {
    const savedSettings = buildSettings({ execution_detail: 'simple' })
    const { result } = loaded(savedSettings)
    mocks.updateSettings.mockRejectedValue(new Error('Settings service unavailable.'))

    act(() => result.current.updateDraft((current) => ({ ...current, execution_detail: 'detailed' })))
    let outcome = ''
    await act(async () => { outcome = await result.current.save(FALLBACK_MODEL_OPTIONS) })

    expect(outcome).toBe('failed')
    expect(result.current.draft?.execution_detail).toBe('detailed')
    expect(result.current.isDirty).toBe(true)
    expect(savedSettings.execution_detail).toBe('simple')
    expect(mocks.updateSettings.mock.calls[0][0]).toMatchObject({ execution_detail: 'detailed' })
  })

  it('treats an edited connection key as unsaved and sends only edited keys outside Electron', async () => {
    const { result } = loaded()
    mocks.updateSettings.mockResolvedValue(buildSettings({ settings_version: 'v2' }))

    act(() => result.current.setSecret('tavily', 'tvly-new'))
    expect(result.current.isDirty).toBe(true)

    let outcome = ''
    await act(async () => { outcome = await result.current.save(FALLBACK_MODEL_OPTIONS) })

    expect(outcome).toBe('saved')
    const payload = mocks.updateSettings.mock.calls[0][0]
    expect(payload).toMatchObject({ expected_settings_version: 'v1', tavily_api_key: 'tvly-new' })
    expect(payload).not.toHaveProperty('openai_api_key')
    expect(result.current.isDirty).toBe(false)
  })

  it('saves and clears a key through the settings API outside Electron', async () => {
    const [secret, field] = ['keenable', 'keenable_api_key'] as const
    const { result } = loaded()
    mocks.updateSettings.mockResolvedValue(buildSettings({ settings_version: 'v2' }))
    act(() => result.current.setSecret(secret, 'kn-fixture'))
    await act(async () => { expect(await result.current.save(FALLBACK_MODEL_OPTIONS)).toBe('saved') })
    expect(mocks.updateSettings.mock.calls[0][0]).toHaveProperty(field, 'kn-fixture')
    expect(result.current.secrets[secret]).toBe('')
    act(() => result.current.clearSecret(secret))
    await act(async () => { expect(await result.current.save(FALLBACK_MODEL_OPTIONS)).toBe('saved') })
    expect(mocks.updateSettings.mock.calls[1][0]).toHaveProperty(field, '')
  })

  describe('local service keys', () => {
    const service = (id: string) => ({ id, name: id, base_url: 'http://127.0.0.1:1/v1', models: [], options: {} })
    const withServices = (version: string, ...ids: string[]) => {
      const base = buildSettings({ settings_version: version })
      return { ...base, llm: { ...base.llm, local_services: ids.map(service) } }
    }

    it('sends each key for its own service and none for a service that was removed', async () => {
      const { result } = loaded(withServices('v1', 'a1', 'b2'))
      act(() => {
        result.current.setSecret('local:a1', 'first')
        result.current.clearSecret('local:b2')
        result.current.setSecret('local:gone', 'typed before removal')
      })
      mocks.updateSettings.mockResolvedValue(withServices('v2', 'a1', 'b2'))
      await act(async () => { expect(await result.current.save(FALLBACK_MODEL_OPTIONS)).toBe('saved') })
      expect(mocks.updateSettings.mock.calls[0][0].local_api_keys).toEqual({ a1: 'first', b2: '' })
      expect(result.current.secrets['local:a1']).toBeUndefined()
      act(() => result.current.setSecret('local:gone', 'x'))
      expect(result.current.isDirty).toBe(false)
    })

    it('stores keys in the vault and deletes the key of a removed service', async () => {
      const setCredential = vi.fn().mockResolvedValue(undefined)
      const deleteCredential = vi.fn().mockResolvedValue(undefined)
      const status = { openai: false, google: false, tavily: false, keenable: false, telegramBot: false }
      window.electronAPI = {
        setCredential, deleteCredential,
        applyStoredCredentials: vi.fn().mockResolvedValue({ ...status, localServices: ['a1', 'old'] }),
      } as unknown as NonNullable<typeof window.electronAPI>
      const { result } = loaded(withServices('v1', 'a1', 'old'))
      act(() => {
        result.current.setSecret('local:a1', 'first')
        result.current.updateDraft((current) => ({
          ...current, llm: { ...current.llm, local_services: [service('a1')] },
        }))
      })
      expect(result.current.savedLocalServices.map((item) => item.id)).toEqual(['a1', 'old'])
      mocks.updateSettings.mockResolvedValue(withServices('v2', 'a1'))
      await act(async () => { expect(await result.current.save(FALLBACK_MODEL_OPTIONS)).toBe('saved') })
      expect(mocks.updateSettings.mock.calls[0][0]).not.toHaveProperty('local_api_keys')
      expect(setCredential.mock.calls).toEqual([['local:a1', 'first']])
      expect(deleteCredential.mock.calls).toEqual([['local:old']])
      expect(result.current.draft?.api_keys.local_services).toEqual(['a1'])
      expect(result.current.isDirty).toBe(false)
    })
  })

  it('preserves a key edited before background credential hydration finishes', async () => {
    const setCredential = vi.fn().mockResolvedValue(undefined)
    const status = { openai: true, google: false, tavily: false, keenable: false, localServices: [], telegramBot: false }
    window.electronAPI = {
      setCredential, deleteCredential: vi.fn(),
      applyStoredCredentials: vi.fn().mockResolvedValue(status),
    } as unknown as NonNullable<typeof window.electronAPI>
    const { result } = loaded()
    mocks.updateSettings.mockResolvedValue(buildSettings({ settings_version: 'v2' }))
    act(() => result.current.setSecret('openai', 'sk-edited-fixture'))
    act(() => result.current.applyStoredCredentialStatus(status))
    expect(result.current.isDirty).toBe(true)
    expect(result.current.secrets.openai).toBe('sk-edited-fixture')
    await act(async () => { expect(await result.current.save(FALLBACK_MODEL_OPTIONS)).toBe('saved') })
    expect(setCredential).toHaveBeenCalledWith('openai', 'sk-edited-fixture')
    expect(result.current.isDirty).toBe(false)
  })

  it('keeps the draft and reports a failed save', async () => {
    const { result } = loaded()
    mocks.updateSettings.mockRejectedValue(new Error('Settings changed elsewhere.'))
    act(() => result.current.updateDraft((current) => ({ ...current, telegram_allowed_chat_ids: '-100' })))

    let outcome = ''
    await act(async () => { outcome = await result.current.save(FALLBACK_MODEL_OPTIONS) })

    expect(outcome).toBe('failed')
    expect(result.current.saveError).toBe(`${FOOTER_COPY.saveFailed} Settings changed elsewhere.`)
    expect(result.current.draft?.telegram_allowed_chat_ids).toBe('-100')
    expect(result.current.isDirty).toBe(true)
    expect(result.current.saving).toBe(false)
  })

  it('adopts saved settings even when storing Electron keys fails afterwards', async () => {
    const setCredential = vi.fn().mockRejectedValue(new Error('Vault locked.'))
    window.electronAPI = {
      setCredential,
      deleteCredential: vi.fn(),
      applyStoredCredentials: vi.fn(),
    } as unknown as NonNullable<typeof window.electronAPI>
    const { result } = loaded()
    mocks.updateSettings.mockResolvedValue(buildSettings({ settings_version: 'v2', telegram_allowed_chat_ids: '-100' }))
    act(() => {
      result.current.updateDraft((current) => ({ ...current, telegram_allowed_chat_ids: '-100' }))
      result.current.setSecret('openai', 'sk-new')
    })

    let outcome = ''
    await act(async () => { outcome = await result.current.save(FALLBACK_MODEL_OPTIONS) })

    expect(outcome).toBe('keys_failed')
    expect(mocks.updateSettings.mock.calls[0][0]).not.toHaveProperty('openai_api_key')
    expect(setCredential).toHaveBeenCalledWith('openai', 'sk-new')
    expect(result.current.saveError).toBe(`${FOOTER_COPY.keysFailed} Vault locked.`)
    expect(result.current.draft?.settings_version).toBe('v2')
    expect(result.current.isDirty).toBe(true)

    // The retry carries the new version, so it is not rejected as stale.
    setCredential.mockResolvedValue({})
    vi.mocked(window.electronAPI!.applyStoredCredentials).mockResolvedValue({
      openai: true, google: false, tavily: false, keenable: false, localServices: [], telegramBot: false,
    })
    mocks.updateSettings.mockResolvedValue(buildSettings({ settings_version: 'v3', telegram_allowed_chat_ids: '-100' }))
    await act(async () => { outcome = await result.current.save(FALLBACK_MODEL_OPTIONS) })

    expect(outcome).toBe('saved')
    expect(mocks.updateSettings.mock.calls[1][0]).toMatchObject({ expected_settings_version: 'v2' })
    expect(result.current.draft?.api_keys.has_openai_key).toBe(true)
    expect(result.current.isDirty).toBe(false)
  })

  it('reconciles an immediate MCP credential change without discarding other edits', () => {
    const { result } = loaded(buildSettings({ mcp: { enabled: true, servers: [server({ env: { TOKEN: 'plain', MODE: 'fast' } })] } }))
    act(() => result.current.updateDraft((current) => ({ ...current, memory: { ...current.memory, enabled: false } })))

    const fresh = buildSettings({
      settings_version: 'v2',
      mcp: {
        enabled: true,
        servers: [server({ env: { MODE: 'fast' }, credential_refs: { env: { TOKEN: 'ref-1' }, headers: {} } } as Partial<Server>)],
      },
    })
    act(() => result.current.reconcileMcpCredentials(fresh))

    const draftServer = result.current.draft!.mcp.servers[0]
    expect(draftServer.env).toEqual({ MODE: 'fast' })
    expect(draftServer.credential_refs).toEqual({ env: { TOKEN: 'ref-1' }, headers: {} })
    expect(result.current.draft?.settings_version).toBe('v2')
    expect(result.current.draft?.memory.enabled).toBe(false)

    act(() => result.current.updateDraft((current) => ({ ...current, memory: { ...current.memory, enabled: true } })))
    expect(result.current.isDirty).toBe(false)
  })

  it('resets plaintext secrets after saving and does not delete saved keys when backspacing an edit', async () => {
    const deleteCredential = vi.fn().mockResolvedValue(undefined)
    const setCredential = vi.fn().mockResolvedValue(undefined)
    window.electronAPI = {
      setCredential,
      deleteCredential,
      applyStoredCredentials: vi.fn().mockResolvedValue({ openai: true, google: false, tavily: false, keenable: false, localServices: [], telegramBot: false }),
    } as unknown as NonNullable<typeof window.electronAPI>

    const { result } = loaded(buildSettings({ api_keys: { has_openai_key: true, has_google_key: false, has_tavily_key: false, has_keenable_key: false, local_services: [], has_telegram_bot_token: false, has_telegram_allowlist: false } }))
    mocks.updateSettings.mockResolvedValue(buildSettings({ settings_version: 'v2' }))

    act(() => result.current.setSecret('openai', 'sk-temp'))
    expect(result.current.isDirty).toBe(true)
    act(() => result.current.setSecret('openai', ''))
    expect(result.current.isDirty).toBe(false)

    act(() => result.current.setSecret('openai', 'sk-final'))
    await act(async () => { expect(await result.current.save(FALLBACK_MODEL_OPTIONS)).toBe('saved') })
    expect(setCredential).toHaveBeenCalledWith('openai', 'sk-final')
    expect(deleteCredential).not.toHaveBeenCalled()
    expect(result.current.secrets.openai).toBe('')

    act(() => result.current.clearSecret('openai'))
    expect(result.current.isDirty).toBe(true)
    expect(result.current.clearedSecrets.has('openai')).toBe(true)
    act(() => result.current.undoClearSecret('openai'))
    expect(result.current.isDirty).toBe(false)

    act(() => result.current.clearSecret('openai'))
    await act(async () => { expect(await result.current.save(FALLBACK_MODEL_OPTIONS)).toBe('saved') })
    expect(deleteCredential).toHaveBeenCalledWith('openai')
    expect(result.current.clearedSecrets.size).toBe(0)
  })
})
