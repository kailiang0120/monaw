import { DEFAULT_INK, INK_KEY } from './theme'

// Seed default ink before living-ink/theme initializes so it defaults to Monaw instead of Graphite.
if (typeof window !== 'undefined') {
  try {
    if (!window.localStorage?.getItem(INK_KEY)) {
      window.localStorage?.setItem(INK_KEY, DEFAULT_INK)
    }
    if (!document.documentElement.dataset.ink) {
      document.documentElement.dataset.ink = window.localStorage?.getItem(INK_KEY) || DEFAULT_INK
    }
  } catch {
    document.documentElement.dataset.ink = DEFAULT_INK
  }
}

// Import Living Ink's interactive scripts (animated icons, tips, handwritten link lines, drop loader).
void Promise.all([
  import('living-ink/icons'),
  import('living-ink/tips'),
  import('living-ink/links'),
  import('living-ink/loaders'),
])
