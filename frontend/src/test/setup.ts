import '@testing-library/jest-dom/vitest'

// Node 26 may expose an unconfigured global localStorage stub (undefined) in jsdom.
if (typeof window !== 'undefined') {
  const needsStorage = (() => {
    try {
      return !window.localStorage || typeof window.localStorage.getItem !== 'function'
    } catch {
      return true
    }
  })()

  if (needsStorage) {
    const store = new Map<string, string>()
    const memoryStorage: Storage = {
      get length() {
        return store.size
      },
      clear() {
        store.clear()
      },
      getItem(key: string) {
        return store.has(String(key)) ? store.get(String(key))! : null
      },
      key(index: number) {
        return Array.from(store.keys())[index] ?? null
      },
      removeItem(key: string) {
        store.delete(String(key))
      },
      setItem(key: string, value: string) {
        store.set(String(key), String(value))
      },
    }
    Object.defineProperty(window, 'localStorage', { value: memoryStorage, configurable: true })
    Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage, configurable: true })
  }

  if (typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string): MediaQueryList => ({
        matches: query.includes('dark'),
        media: query,
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent: () => false,
      }),
    })
  }

  if (typeof Element !== 'undefined' && typeof Element.prototype.getAnimations !== 'function') {
    Object.defineProperty(Element.prototype, 'getAnimations', {
      configurable: true,
      value: () => [],
    })
  }
}
