import { expect, it } from 'vitest'
import { removeSlash, slashAt } from './slashCommand'

it('finds a command being typed anywhere, and leaves paths, addresses and words alone', () => {
  expect(slashAt('/', 1)).toEqual({ start: 0, query: '' })
  expect(slashAt('restyle this /Liv page', 17)).toEqual({ start: 13, query: 'liv' })
  expect(slashAt('帮我用/liv', 7)).toEqual({ start: 3, query: 'liv' })
  expect(slashAt('restyle this /liv page', 22)).toBeNull()
  for (const text of ['src/app', 'and/or', '1/2', 'https:/', 'https://', 'C:/Users', '~/notes', '/usr/bin', '</div', '@docs/api', '@/']) {
    expect(slashAt(text, text.length), text).toBeNull()
  }
})

it('takes out only the typed command', () => {
  expect(removeSlash('restyle /liv this page', { start: 8, query: 'liv' })).toEqual({ text: 'restyle this page', caret: 8 })
  expect(removeSlash('帮我用/liv改一下', { start: 3, query: 'liv' })).toEqual({ text: '帮我用改一下', caret: 3 })
  expect(removeSlash('/fix the page', { start: 0, query: '' }).text).toBe('fix the page')
})
