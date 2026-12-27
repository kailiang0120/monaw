import { describe, expect, it } from 'vitest'
import { isBrowserTool, toolDisplayName, toolPhrase } from './toolNames'

describe('toolDisplayName', () => {
  it('names browser tools by what they do', () => {
    expect(toolDisplayName('mcp__chrome-devtools__navigate_page')).toBe('browser · open page')
    expect(toolDisplayName('mcp__Chrome-dev-tools__take_snapshot')).toBe('browser · read page')
    expect(toolDisplayName('mcp__chrome-devtools__some_new_tool')).toBe('browser · some new tool')
  })

  it('reads as words for MCP servers, apps and unknown tools', () => {
    expect(toolDisplayName('mcp__notes__find_note')).toBe('notes · find note')
    expect(toolDisplayName('connector__github__list_pull_requests')).toBe('GitHub · list pull requests')
    expect(toolDisplayName('some_new_tool')).toBe('some new tool')
  })
})

describe('toolPhrase', () => {
  it('says what a built-in tool does, is doing or did', () => {
    expect(toolPhrase('exec', 'doing')).toBe('Running a command')
    expect(toolPhrase('task_plan', 'done')).toBe('Updated the plan')
    expect(toolPhrase('fs_write', 'action')).toBe('write file')
  })

  it('covers older file tool names and falls back to a readable name', () => {
    expect(toolPhrase('read_file', 'done')).toBe('Read file')
    expect(toolPhrase('mcp__notes__find_note', 'done')).toBe('Used notes · find note')
    expect(toolPhrase('some_new_tool', 'doing')).toBe('Using some new tool')
  })
})

describe('isBrowserTool', () => {
  it('covers Chrome DevTools and browser_ tools only', () => {
    expect(isBrowserTool('mcp__chrome-devtools__click')).toBe(true)
    expect(isBrowserTool('browser_fetch')).toBe(true)
    expect(isBrowserTool('mcp__notes__find_note')).toBe(false)
  })
})
