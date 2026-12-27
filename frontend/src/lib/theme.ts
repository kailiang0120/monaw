export type ThemePreference = 'light' | 'dark' | 'system'
export type ResolvedTheme = 'light' | 'dark'

export interface InkPaletteOption {
  id: InkId
  label: string
  note: string
}

export const INK_PALETTES = [
  { id: 'monaw', label: 'Monaw', note: 'Warm paper, botanical green ink, moss mark' },
  { id: 'graphite', label: 'Graphite', note: 'Crisp paper, near-black ink, yellow mark' },
  { id: 'copying-pencil', label: 'Copying pencil', note: 'Violet ink and mark' },
  { id: 'verdigris', label: 'Verdigris', note: 'Deep teal ink, patina mark' },
  { id: 'black', label: 'Black and white', note: 'No colour except status' },
  { id: 'water-lily', label: 'Water lily', note: 'Cream paper, midnight teal ink, rose mark' },
  { id: 'harbour', label: 'Harbour', note: 'Bone paper, navy ink, camel mark' },
  { id: 'poolside', label: 'Poolside', note: 'Petal paper, deep teal ink, blush mark' },
  { id: 'parasol', label: 'Parasol', note: 'Alabaster paper, midnight blue ink, maroon mark' },
  { id: 'terrace', label: 'Terrace', note: 'Linen paper, coffee ink, cerulean live, clay mark' },
  { id: 'bouquet', label: 'Bouquet', note: 'Antique white paper, olive ink, chestnut mark' },
  { id: 'meadow', label: 'Meadow', note: 'Champagne paper, Brunswick green ink, moss mark' },
] as const

export type InkId = (typeof INK_PALETTES)[number]['id']

export const DEFAULT_INK: InkId = 'monaw'
export const LEGACY_THEME_KEY = 'agent_theme'
export const THEME_KEY = 'theme'
export const INK_KEY = 'ink'
export const COLOR_SCHEME_STORAGE_KEY = 'color-scheme'

const VALID_INKS = new Set<string>(INK_PALETTES.map((p) => p.id))

function safeGet(key: string): string | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage?.getItem(key) ?? null : null
  } catch {
    return null
  }
}

function safeSet(key: string, value: string): void {
  try {
    window.localStorage?.setItem(key, value)
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

function safeRemove(key: string): void {
  try {
    window.localStorage?.removeItem(key)
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

export function systemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

export function readThemePreference(): ThemePreference {
  const stored = safeGet(THEME_KEY) ?? safeGet(COLOR_SCHEME_STORAGE_KEY)
  if (stored === 'light' || stored === 'dark') return stored
  if (stored === 'system') return 'system'
  const legacy = safeGet(LEGACY_THEME_KEY)
  if (legacy === 'light' || legacy === 'dark') return legacy
  return 'dark'
}

export function resolveTheme(preference: ThemePreference): ResolvedTheme {
  if (preference === 'light' || preference === 'dark') return preference
  return systemPrefersDark() ? 'dark' : 'light'
}

export function readInk(): InkId {
  const stored = safeGet(INK_KEY)
  return stored && VALID_INKS.has(stored) ? (stored as InkId) : DEFAULT_INK
}

function updateMetaColorScheme(preference: ThemePreference): void {
  if (typeof document === 'undefined') return
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')
  if (!meta) return
  meta.content = preference === 'system' ? 'light dark' : preference
}

export function measureMarkPolarity(): void {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return
  const page = document.documentElement
  const probe = document.createElement('i')
  probe.style.position = 'fixed'
  probe.style.visibility = 'hidden'
  page.append(probe)
  try {
    const brightness = ['--mark', '--ink'].map((token) => {
      probe.style.color = `var(${token})`
      const parts = getComputedStyle(probe).color.match(/[\d.]+/g)
      if (!parts || parts.length < 3) return null
      const [r, g, b] = parts.map(Number)
      return (r * 0.299 + g * 0.587 + b * 0.114) / 255 > 0.5
    })
    if (brightness[0] !== null && brightness[1] !== null) {
      page.toggleAttribute('data-mark-dark', !brightness[0])
      page.toggleAttribute('data-flip', brightness[0] === brightness[1])
    }
  } finally {
    probe.remove()
  }
}

export function applyTheme(preference: ThemePreference, options: { persist?: boolean } = {}): ResolvedTheme {
  const { persist = true } = options
  const resolved = resolveTheme(preference)
  if (typeof document !== 'undefined') {
    const page = document.documentElement
    if (preference === 'system') {
      delete page.dataset.theme
      page.style.colorScheme = ''
    } else {
      page.dataset.theme = preference
      page.style.colorScheme = preference
    }
    updateMetaColorScheme(preference)
    measureMarkPolarity()
    document.dispatchEvent(new Event('themechange'))
  }
  if (persist) {
    if (preference === 'system') {
      safeSet(THEME_KEY, 'system')
      safeRemove(COLOR_SCHEME_STORAGE_KEY)
      safeSet(LEGACY_THEME_KEY, resolved)
    } else {
      safeSet(THEME_KEY, preference)
      safeSet(COLOR_SCHEME_STORAGE_KEY, preference)
      safeSet(LEGACY_THEME_KEY, preference)
    }
  }
  if (typeof window !== 'undefined') {
    void window.electronAPI?.setTheme?.(resolved)
  }
  return resolved
}

export function applyInk(
  ink: InkId,
  options: { originEl?: Element | null; persist?: boolean; animate?: boolean } = {},
): void {
  const { originEl = null, persist = true, animate = false } = options
  const next: InkId = VALID_INKS.has(ink) ? ink : DEFAULT_INK
  const commit = () => {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.ink = next
      measureMarkPolarity()
      document.dispatchEvent(new Event('themechange'))
    }
    if (persist) safeSet(INK_KEY, next)
  }

  const reduced = typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches

  if (
    !animate
    || reduced
    || typeof document === 'undefined'
    || typeof (document as Document & { startViewTransition?: (cb: () => void) => { ready: Promise<void>; finished: Promise<void> } }).startViewTransition !== 'function'
  ) {
    commit()
    return
  }

  const doc = document as Document & {
    startViewTransition: (cb: () => void) => { ready: Promise<void>; finished: Promise<void> }
  }
  const page = document.documentElement
  const box = originEl?.getBoundingClientRect()
  const x = box ? box.left + box.width / 2 : window.innerWidth / 2
  const y = box ? box.top + box.height / 2 : 0
  const far = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y))
  page.toggleAttribute('data-inking', true)
  const transition = doc.startViewTransition(commit)
  transition.ready
    .then(() => {
      page.animate(
        { clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${far}px at ${x}px ${y}px)`] },
        { duration: 620, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', pseudoElement: '::view-transition-new(root)' },
      )
    })
    .catch(() => {})
  transition.finished.finally(() => {
    page.removeAttribute('data-inking')
  })
}

export function subscribeThemeSync(handlers: {
  onTheme?: (preference: ThemePreference, resolved: ResolvedTheme) => void
  onInk?: (ink: InkId) => void
}): () => void {
  if (typeof window === 'undefined') return () => {}
  const media = typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null
  const onMediaChange = () => {
    if (readThemePreference() === 'system') {
      const resolved = applyTheme('system', { persist: false })
      handlers.onTheme?.('system', resolved)
    }
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === THEME_KEY || event.key === COLOR_SCHEME_STORAGE_KEY || event.key === LEGACY_THEME_KEY) {
      const pref = readThemePreference()
      const resolved = applyTheme(pref, { persist: false })
      handlers.onTheme?.(pref, resolved)
    }
    if (event.key === INK_KEY) {
      const nextInk = readInk()
      applyInk(nextInk, { persist: false, animate: false })
      handlers.onInk?.(nextInk)
    }
  }
  // Storage events reach other windows only. This one covers Settings and the sidebar switch in the same window.
  const onThemeChange = () => {
    const stored = document.documentElement.dataset.theme
    const pref: ThemePreference = stored === 'light' || stored === 'dark' ? stored : 'system'
    handlers.onTheme?.(pref, resolveTheme(pref))
  }
  media?.addEventListener?.('change', onMediaChange)
  window.addEventListener('storage', onStorage)
  document.addEventListener('themechange', onThemeChange)
  return () => {
    media?.removeEventListener?.('change', onMediaChange)
    window.removeEventListener('storage', onStorage)
    document.removeEventListener('themechange', onThemeChange)
  }
}

export function initializeThemeAndInk(): { theme: ThemePreference; resolved: ResolvedTheme; ink: InkId } {
  const theme = readThemePreference()
  const ink = readInk()
  if (!safeGet(INK_KEY)) safeSet(INK_KEY, ink)
  const resolved = applyTheme(theme, { persist: false })
  applyInk(ink, { persist: false, animate: false })
  return { theme, resolved, ink }
}
