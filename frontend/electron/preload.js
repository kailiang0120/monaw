const { contextBridge, ipcRenderer } = require('electron')

const backendBaseUrlPrefix = '--monaw-backend-base-url='
const backendBaseUrlArgument = process.argv.find((value) => value.startsWith(backendBaseUrlPrefix))
const backendBaseUrlCandidate = backendBaseUrlArgument
  ? backendBaseUrlArgument.slice(backendBaseUrlPrefix.length)
  : ''
const backendBaseUrl = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(backendBaseUrlCandidate)
  ? backendBaseUrlCandidate
  : ''
const credentialIds = new Set(['openai', 'google', 'tavily', 'keenable', 'telegramBot'])
const localCredentialId = /^local:[a-z0-9]{1,32}$/
const windowActions = new Set(['minimize', 'toggle-maximize', 'close'])
const closeBehaviors = new Set(['auto', 'ask', 'minimize', 'quit'])
const closeAnswers = new Set(['shown', 'cancel', 'minimize', 'quit'])

function windowAction(value) {
  if (typeof value !== 'string' || !windowActions.has(value)) {
    throw new TypeError('Unsupported window action')
  }
  return value
}

function onWindowMaximized(listener) {
  if (typeof listener !== 'function') throw new TypeError('Invalid window listener')
  const handler = (_event, maximized) => listener(Boolean(maximized))
  ipcRenderer.on('window:maximized', handler)
  return () => ipcRenderer.removeListener('window:maximized', handler)
}

function credentialId(value) {
  if (typeof value !== 'string' || !(credentialIds.has(value) || localCredentialId.test(value))) {
    throw new TypeError('Unsupported credential id')
  }
  return value
}

function safeString(value, name, maxLength = 20000) {
  if (typeof value !== 'string' || value.length > maxLength) {
    throw new TypeError(`Invalid ${name}`)
  }
  return value
}

function optionalString(value, name, maxLength = 4096) {
  if (value === undefined || value === null || value === '') return ''
  return safeString(value, name, maxLength)
}

function theme(value) {
  if (value !== 'dark' && value !== 'light') {
    throw new TypeError('Invalid theme')
  }
  return value
}

function mcpCredential(input) {
  if (!input || typeof input !== 'object' || !['migrate', 'replace', 'delete'].includes(input.action)) {
    throw new TypeError('Invalid MCP credential operation')
  }
  const b = input.binding
  if (!b || !/^[a-f0-9]{32}$/.test(b.server_id) || !['stdio', 'streamable_http'].includes(b.transport)
    || b.target !== (b.transport === 'stdio' ? 'env' : 'headers')
    || typeof b.key !== 'string' || !/^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(b.key)) {
    throw new TypeError('Invalid MCP credential binding')
  }
  return { action: input.action, binding: { server_id: b.server_id, transport: b.transport, target: b.target, key: b.key },
    ...(input.action === 'replace' ? { value: safeString(input.value, 'MCP credential value') } : {}) }
}

const electronAPI = Object.freeze({
  isCompanion: process.argv.includes('--monaw-companion'),
  showCompanion: () => ipcRenderer.invoke('companion:show'),
  closeCompanion: () => ipcRenderer.invoke('companion:close'),
  expandCompanion: (expanded, height) => {
    if (typeof expanded !== 'boolean' || (height !== undefined && !Number.isInteger(height))) throw new TypeError('Invalid companion size')
    return ipcRenderer.invoke('companion:expand', expanded, height)
  },
  moveCompanion: (phase) => {
    if (!['start', 'move', 'end'].includes(phase)) throw new TypeError('Invalid companion move')
    return ipcRenderer.invoke('companion:move', phase)
  },
  openMainFromCompanion: (conversationId = '') => ipcRenderer.invoke('companion:open-main', optionalString(conversationId, 'conversation id', 128)),
  companionDisplays: () => ipcRenderer.invoke('companion:displays'),
  captureCompanionScreen: (displayId) => ipcRenderer.invoke('companion:capture', safeString(displayId, 'display id', 128)),
  ackCompanionHandoff: (id) => ipcRenderer.invoke('companion:ack-handoff', safeString(id, 'conversation id', 128)),
  takeCompanionHandoff: () => ipcRenderer.invoke('companion:take-handoff'),
  onCompanionHidden: (listener) => {
    if (typeof listener !== 'function') throw new TypeError('Invalid companion listener')
    const handler = () => listener()
    ipcRenderer.on('companion:hidden', handler)
    return () => ipcRenderer.removeListener('companion:hidden', handler)
  },
  onCompanionHandoff: (listener) => {
    if (typeof listener !== 'function') throw new TypeError('Invalid handoff listener')
    const handler = () => listener()
    ipcRenderer.on('companion:handoff', handler)
    return () => ipcRenderer.removeListener('companion:handoff', handler)
  },
  updateStatus: () => ipcRenderer.invoke('updates:status'),
  checkForUpdates: () => ipcRenderer.invoke('updates:check'),
  installUpdate: () => ipcRenderer.invoke('updates:install'),
  onUpdateState: (listener) => {
    if (typeof listener !== 'function') throw new TypeError('Invalid update listener')
    const handler = (_event, state) => listener(state)
    ipcRenderer.on('updates:state', handler)
    return () => ipcRenderer.removeListener('updates:state', handler)
  },
  getControlSession: () => ipcRenderer.invoke('control:get-session'),
  // Hand off a project key through a fixed write-only desktop channel.
  changeComposioKey: (input) => {
    if (!input || !['save', 'remove'].includes(input.action)) throw new TypeError('Invalid Composio operation')
    return ipcRenderer.invoke('composio:key', { action: input.action,
      ...(input.action === 'save' ? { value: safeString(input.value, 'Composio key', 4096) } : {}) })
  },
  credentialStatus: () => ipcRenderer.invoke('credentials:status'),
  setCredential: (id, value) => ipcRenderer.invoke('credentials:set', credentialId(id), safeString(value, 'credential value')),
  deleteCredential: (id) => ipcRenderer.invoke('credentials:delete', credentialId(id)),
  applyStoredCredentials: () => ipcRenderer.invoke('credentials:apply'),
  changeMcpCredential: (input) => ipcRenderer.invoke('mcp:credential', mcpCredential(input)),
  selectDirectory: (defaultPath) => ipcRenderer.invoke('dialog:select-directory', optionalString(defaultPath, 'default path')),
  selectReport: (defaultPath) => ipcRenderer.invoke('dialog:select-report', optionalString(defaultPath, 'default path')),
  setTheme: (value) => ipcRenderer.invoke('theme:set', theme(value)),
  writeClipboardText: (text) => ipcRenderer.invoke('clipboard:write-text', safeString(text, 'clipboard text')),
  openAttachment: (id, conversationId = '') => ipcRenderer.invoke('files:open',
    safeString(id, 'file id', 128), optionalString(conversationId, 'conversation id', 128)),
  windowControl: (action) => ipcRenderer.invoke('window:control', windowAction(action)),
  getCloseBehavior: () => ipcRenderer.invoke('window:get-close-behavior'),
  setCloseBehavior: (value) => {
    if (!closeBehaviors.has(value)) throw new TypeError('Invalid close behavior')
    return ipcRenderer.invoke('window:set-close-behavior', value)
  },
  onCloseRequested: (listener) => {
    if (typeof listener !== 'function') throw new TypeError('Invalid close listener')
    const handler = () => listener()
    ipcRenderer.on('window:close-requested', handler)
    return () => ipcRenderer.removeListener('window:close-requested', handler)
  },
  answerClose: (answer, remember) => {
    if (!closeAnswers.has(answer)) throw new TypeError('Invalid close answer')
    return ipcRenderer.invoke('window:answer-close', answer, Boolean(remember))
  },
  isWindowMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  onWindowMaximized,
  clearAppCache: () => ipcRenderer.invoke('storage:clear-app-cache'),
  backendBaseUrl,
  platform: process.platform,
  isElectron: true,
})

contextBridge.exposeInMainWorld('electronAPI', electronAPI)
