/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Geist Sans', 'Inter', 'system-ui', 'sans-serif'],
        mono: ['Geist Mono', 'JetBrains Mono', 'monospace'],
      },
      colors: {
        accent: {
          DEFAULT: 'var(--st-accent)',
          hover: 'var(--st-accent-hover)',
          light: 'var(--st-accent-text)',
          soft: 'var(--st-accent-soft)',
          border: 'var(--st-accent-border)',
          on: 'var(--st-on-accent)',
        },
        st: {
          bg: 'var(--st-bg)',
          nav: 'var(--st-bg-nav)',
          appbar: 'var(--st-appbar)',
          surface: 'var(--st-surface)',
          hover: 'var(--st-surface-hover)',
          muted: 'var(--st-surface-muted)',
          sunken: 'var(--st-surface-sunken)',
          border: 'var(--st-border)',
          'border-strong': 'var(--st-border-strong)',
          text: 'var(--st-text)',
          'text-muted': 'var(--st-text-muted)',
          'text-faint': 'var(--st-text-faint)',
          ok: 'var(--st-ok)',
          'ok-soft': 'var(--st-ok-soft)',
          'ok-border': 'var(--st-ok-border)',
          warn: 'var(--st-warn)',
          'warn-soft': 'var(--st-warn-soft)',
          'warn-border': 'var(--st-warn-border)',
          danger: 'var(--st-danger)',
          'danger-soft': 'var(--st-danger-soft)',
          'danger-border': 'var(--st-danger-border)',
          focus: 'var(--st-focus)',
        },
      },
      animation: {
        'fade-in': 'fadeIn 0.2s ease-out',
        'slide-up': 'slideUp 0.2s ease-out',
        'slide-in-panel': 'slideInPanel 0.18s ease-out',
      },
      keyframes: {
        fadeIn: {
          from: { opacity: '0' },
          to: { opacity: '1' },
        },
        slideUp: {
          from: { transform: 'translateY(8px)', opacity: '0' },
          to: { transform: 'translateY(0)', opacity: '1' },
        },
        slideInPanel: {
          from: { transform: 'translateX(-6px)', opacity: '0' },
          to: { transform: 'translateX(0)', opacity: '1' },
        },
      },
    },
  },
  plugins: [],
}
