// mcp__Chrome-dev-tools__ is the name older saved MCP entries used.
const CHROME_DEVTOOLS_PREFIXES = ['mcp__chrome-devtools__', 'mcp__Chrome-dev-tools__']

// Browser tool names (served by the Monaw extension), in the words a user would use.
const BROWSER_ACTIONS: Record<string, string> = {
  navigate_page: 'open page',
  new_page: 'open new tab',
  select_page: 'switch tab',
  list_pages: 'list tabs',
  close_page: 'close tab',
  take_snapshot: 'read page',
  inspect_element: 'inspect element',
  take_screenshot: 'take screenshot',
  click: 'click',
  hover: 'hover',
  drag: 'drag',
  fill: 'type',
  fill_form: 'fill form',
  press_key: 'press key',
  upload_file: 'upload file',
  handle_dialog: 'answer dialog',
  wait_for: 'wait for page',
  evaluate_script: 'run page script',
  list_console_messages: 'read console',
  get_console_message: 'read console',
}

type Phrase = [action: string, doing: string, done: string]

// Built-in tools in the words a user would use. The names on the left stay what the model,
// permissions, approvals and saved conversations use. Older file tool names are for saved conversations.
const TOOL_PHRASES: Record<string, Phrase> = {
  exec: ['run a command', 'Running a command', 'Ran a command'],
  exec_start: ['start a command', 'Starting a command', 'Started a command'],
  exec_poll: ['check a running command', 'Checking a running command', 'Checked a running command'],
  exec_write_stdin: ['send input to a command', 'Sending input to a command', 'Sent input to a command'],
  exec_stop: ['stop a command', 'Stopping a command', 'Stopped a command'],
  fs_stat: ['check file details', 'Checking file details', 'Checked file details'],
  fs_list: ['list files', 'Listing files', 'Listed files'],
  fs_tree: ['look through folders', 'Looking through folders', 'Looked through folders'],
  fs_read: ['read file', 'Reading file', 'Read file'],
  preview_file: ['look at', 'Looking at', 'Looked at'],
  fs_search: ['search in files', 'Searching in files', 'Searched in files'],
  fs_hash: ['get file checksum', 'Getting file checksum', 'Got file checksum'],
  fs_write: ['write file', 'Writing file', 'Wrote file'],
  fs_append: ['add to file', 'Adding to file', 'Added to file'],
  fs_patch: ['edit file', 'Editing file', 'Edited file'],
  fs_mkdir: ['create folder', 'Creating folder', 'Created folder'],
  fs_copy: ['copy', 'Copying', 'Copied'],
  fs_move: ['move', 'Moving', 'Moved'],
  fs_rename: ['rename', 'Renaming', 'Renamed'],
  fs_delete: ['delete', 'Deleting', 'Deleted'],
  fs_copy_many: ['copy several files', 'Copying several files', 'Copied several files'],
  fs_move_many: ['move several files', 'Moving several files', 'Moved several files'],
  fs_delete_many: ['delete several files', 'Deleting several files', 'Deleted several files'],
  explorer_open: ['open folder', 'Opening folder', 'Opened folder'],
  explorer_reveal: ['show in Explorer', 'Showing in Explorer', 'Showed in Explorer'],
  web_search: ['search the web', 'Searching the web', 'Searched the web'],
  browser_fetch: ['read web page', 'Reading web page', 'Read web page'],
  calculator: ['calculate', 'Calculating', 'Calculated'],
  datetime: ['check the date and time', 'Checking the date and time', 'Checked the date and time'],
  system_volume: ['use volume control', 'Using volume control', 'Used volume control'],
  screen_brightness: ['use brightness control', 'Using brightness control', 'Used brightness control'],
  desktop_configuration: ['open Windows Settings', 'Opening Windows Settings', 'Opened Windows Settings'],
  memory_search: ['search memory', 'Searching memory', 'Searched memory'],
  memory_remember: ['save to memory', 'Saving to memory', 'Saved to memory'],
  memory_update: ['update memory', 'Updating memory', 'Updated memory'],
  memory_forget: ['forget a memory', 'Forgetting a memory', 'Forgot a memory'],
  scheduled_task_create: ['create scheduled task', 'Creating scheduled task', 'Created scheduled task'],
  scheduled_task_list: ['list scheduled tasks', 'Listing scheduled tasks', 'Listed scheduled tasks'],
  scheduled_task_delete: ['delete scheduled task', 'Deleting scheduled task', 'Deleted scheduled task'],
  scheduled_task_run_now: ['start scheduled task', 'Starting scheduled task', 'Started scheduled task'],
  skill_search: ['look for a skill', 'Looking for a skill', 'Looked for a skill'],
  skill_create: ['create skill', 'Creating skill', 'Created skill'],
  skill_reload: ['reload skills', 'Reloading skills', 'Reloaded skills'],
  skill_list: ['list skills', 'Listing skills', 'Listed skills'],
  backend_restart: ['restart the backend', 'Restarting the backend', 'Asked to restart the backend'],
  tool_search: ['look for a tool', 'Looking for a tool', 'Looked for a tool'],
  task_plan: ['update the plan', 'Updating the plan', 'Updated the plan'],
  request_user_input: ['ask you', 'Asking you', 'Asked you'],
  mcp_status: ['check MCP servers', 'Checking MCP servers', 'Checked MCP servers'],
  mcp_list_tools: ['list MCP tools', 'Listing MCP tools', 'Listed MCP tools'],
  mcp_refresh_tools: ['refresh MCP tools', 'Refreshing MCP tools', 'Refreshed MCP tools'],
  mcp_reconnect_server: ['reconnect MCP server', 'Reconnecting MCP server', 'Reconnected MCP server'],
  computer_functions_list_apps: ['list open apps', 'Listing open apps', 'Listed open apps'],
  computer_functions_get_window: ['find a window', 'Finding a window', 'Found a window'],
  computer_functions_activate_window: ['switch to a window', 'Switching to a window', 'Switched to a window'],
  computer_functions_get_window_state: ['look at a window', 'Looking at a window', 'Looked at a window'],
  computer_functions_act: ['control an app', 'Controlling an app', 'Controlled an app'],
  computer_functions_clipboard: ['use the clipboard', 'Using the clipboard', 'Used the clipboard'],
  computer_functions_list_processes: ['list processes', 'Listing processes', 'Listed processes'],
  computer_functions_kill_process: ['end a process', 'Ending a process', 'Ended a process'],
  computer_functions_diagnose: ['check desktop control', 'Checking desktop control', 'Checked desktop control'],
}

const OLDER_NAMES: Record<string, string> = {
  file_reader: 'fs_read', file_read: 'fs_read', read_file: 'fs_read', file_stat: 'fs_stat', file_exists: 'fs_stat',
  file_tree: 'fs_tree', file_hash: 'fs_hash', file_list: 'fs_list', file_glob: 'fs_list', file_search: 'fs_search',
  file_write: 'fs_write', write_file: 'fs_write', create_file: 'fs_write', file_append: 'fs_append', append_file: 'fs_append',
  file_patch: 'fs_patch', create_folder: 'fs_mkdir', copy: 'fs_copy', move: 'fs_move', rename: 'fs_rename', delete: 'fs_delete',
  open_folder: 'explorer_open', select_in_explorer: 'explorer_reveal',
}

const APP_NAMES: Record<string, string> = { github: 'GitHub', outlook: 'Outlook' }

function humanize(name: string): string {
  return name.replace(/_+/g, ' ').trim()
}

export function chromeDevToolsAction(tool: string): string | null {
  const prefix = CHROME_DEVTOOLS_PREFIXES.find((candidate) => tool.startsWith(candidate))
  if (!prefix) return null
  const name = tool.slice(prefix.length)
  return BROWSER_ACTIONS[name] ?? humanize(name)
}

/** browser_ also covers browser_fetch and the removed browser_* tools in older saved conversations. */
export function isBrowserTool(tool: string): boolean {
  return tool.startsWith('browser_') || chromeDevToolsAction(tool) !== null
}

/** What a call does, for the chat: "Reading file", "Read file", or "read file" after "Failed:". */
export function toolPhrase(tool: string, form: 'action' | 'doing' | 'done'): string {
  const phrase = TOOL_PHRASES[OLDER_NAMES[tool] ?? tool]
  if (phrase) return phrase[form === 'action' ? 0 : form === 'doing' ? 1 : 2]
  const name = toolDisplayName(tool)
  return form === 'action' ? name : `${form === 'doing' ? 'Using' : 'Used'} ${name}`
}

/** The name of a tool that has no phrase of its own, such as one from an app or MCP server. */
export function toolDisplayName(tool: string): string {
  const browserAction = chromeDevToolsAction(tool)
  if (browserAction) return `browser · ${browserAction}`
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool)
  if (mcp) return `${mcp[1]} · ${humanize(mcp[2])}`
  const app = /^connector__(.+?)__(.+)$/.exec(tool)
  if (app) return `${APP_NAMES[app[1]] ?? app[1].charAt(0).toUpperCase() + app[1].slice(1)} · ${humanize(app[2])}`
  return humanize(tool)
}
