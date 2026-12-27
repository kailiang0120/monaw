import type { ToolCall } from '../hooks/useChat'
import type { BrowserPreview } from './api/chatStream'
import { browserActionOutcome, type BrowserActionOutcome } from './browserAction'
import { isBrowserTool } from './toolNames'

const CHROME = 'mcp__chrome-devtools__'
const ACTIONS: Record<string, string> = {
  new_page: 'Opening a tab', navigate_page: 'Opening the page', select_page: 'Switching tabs',
  close_page: 'Closing a tab', list_pages: 'Checking tabs', take_snapshot: 'Reading the page',
  inspect_element: 'Inspecting the page', click: 'Clicking', fill: 'Entering text',
  fill_form: 'Filling a form', take_screenshot: 'Capturing the page', wait_for: 'Waiting for the page',
  upload_file: 'Uploading a file', press_key: 'Pressing a key', scroll: 'Scrolling',
}

export function isBrowserAction(tool: string) {
  return tool !== 'browser_fetch' && isBrowserTool(tool)
}

function validPreview(page?: BrowserPreview) {
  if (!page || typeof page.page_id !== 'string' || !/^\d+$/.test(page.page_id) || typeof page.origin !== 'string') return
  try {
    const url = new URL(page.origin)
    if (['http:', 'https:'].includes(url.protocol) && url.origin === page.origin) return page
  } catch { /* Ignore malformed targets. */ }
}

// Stop showing a previous tab as soon as a different target is requested.
// Only a successful, server-bound new_page can enable a preview again.
function stillOnPage(page: BrowserPreview, input: string) {
  try {
    const args = JSON.parse(input)
    return (args.pageId == null || String(args.pageId) === page.page_id)
      && (!args.pageOrigin || args.pageOrigin === page.origin)
      && (!args.url || new URL(args.url, page.origin).origin === page.origin)
  } catch { return false }
}

export function browserActivity(tools: ToolCall[]) {
  const calls: ToolCall[] = []
  const sites = new Set<string>()
  let page: BrowserPreview | undefined
  let warning: BrowserActionOutcome | undefined
  let verified = 0
  let failed = 0
  let action = ''
  for (const call of tools) {
    if (call.tool === 'computer_functions_get_window_state' || call.tool === 'computer_functions_act') page = undefined
    if (!isBrowserAction(call.tool)) continue
    calls.push(call)
    const name = call.tool.startsWith(CHROME) ? call.tool.slice(CHROME.length) : ''
    if (name === 'new_page') {
      page = !call.pending && call.status === 'ok' ? validPreview(call.browserPreview) : undefined
      if (page) sites.add(new URL(page.origin).hostname)
    } else if (page && (!name || name === 'close_page' || name === 'select_page' || !stillOnPage(page, call.input))) {
      page = undefined
    }
    action = call.pending ? ACTIONS[name] ?? 'Using the browser' : ''
    const outcome = call.browserOutcome ?? browserActionOutcome(call.tool, call.output)
    if (!outcome && ['error', 'failed', 'rejected', 'blocked', 'denied'].includes(call.status ?? '')) failed++
    if (outcome?.status === 'verified') verified++
    else if (outcome && (!warning || warning.status === 'executed')) warning = outcome
  }
  return { calls, page, sites: [...sites], action, verified, failed, warning }
}
