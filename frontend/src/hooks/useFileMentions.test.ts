import { expect, it } from 'vitest'
import { insertMention, mentionAt } from './useFileMentions'

it('finds the file name being typed after @, and leaves addresses and packages alone', () => {
  expect(mentionAt('@', 1)).toEqual({ start: 0, query: '' })
  expect(mentionAt('compare @docs/ap with', 16)).toEqual({ start: 8, query: 'docs/ap' })
  expect(mentionAt('看看@报告', 5)).toEqual({ start: 2, query: '报告' })
  expect(mentionAt('compare @docs/ap with', 21)).toBeNull()
  expect(mentionAt('mail me@example.com', 19)).toBeNull()
  expect(mentionAt('node_modules/@types', 19)).toBeNull()
})

it('replaces only the typed name, and quotes a path with spaces', () => {
  expect(insertMention('compare @do with it', { start: 8, query: 'do' }, 'docs/api.md')).toEqual({ text: 'compare @docs/api.md with it', caret: 21 })
  expect(insertMention('@re', { start: 0, query: 're' }, 'docs/reading list.txt').text).toBe('@"docs/reading list.txt" ')
})
