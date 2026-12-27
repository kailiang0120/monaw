const { installStdioErrorHandlers } = require('./stdio-errors.cjs')
installStdioErrorHandlers()

const { app, BrowserWindow, ipcMain, dialog, session, shell, nativeTheme, safeStorage, clipboard, Notification, screen, desktopCapturer, Tray, Menu } = require('electron')
const { createCompanion } = require('./companion.cjs')
const { createCloseBehavior } = require('./close-behavior.cjs')
const { endAfterSaving } = require('./final-exit.cjs')
const path = require('path')
const os = require('os')
const { spawn } = require('child_process')
const http = require('http')
const fs = require('fs')
const { fileURLToPath } = require('url')
const runtimeConfig = require('../config/runtime.json')
const { backendLaunch } = require('./backend-launch.cjs')
const { stopBackendGroup, stopBackendTree } = require('./backend-process.cjs')
const { createUpdateController } = require('./updates.cjs')
const { portInUse, startupFailureMessage } = require('./backend-startup.cjs')
const { showStartupMessage } = require('./message-window.cjs')
const { backendPort, useDevelopmentRenderer } = require('./runtime-options.cjs')
const {
  generateControlSecret,
  generateControlSessionId,
  loadOrCreateControlProfileId,
  mintControlSession,
  normalizeBackendHost,
} = require('./control-auth')
const { backendUpdate, createCredentialVault, isCredentialId } = require('./credential-vault')
const { createMcpCredentialVault, createMcpCredentialService } = require('./mcp-credential-vault.cjs')
const { isExternalOpenableUrl, windowOpenTarget } = require('./navigation-policy')
const MAX_IPC_STRING_LENGTH = 20_000

const BACKEND_HOST = normalizeBackendHost(
  runtimeConfig.backendHost,
  process.env.MONAW_ALLOW_UNSAFE_BACKEND_HOST === '1'
)
const BACKEND_PORT = backendPort(runtimeConfig)
const BACKEND_BASE_URL = `http://${BACKEND_HOST}:${BACKEND_PORT}`
const CONTROL_SECRET = generateControlSecret()
const CONTROL_SESSION_ID = generateControlSessionId()
let CONTROL_PROFILE_ID = null
const BACKEND_RESTART_EXIT_CODE = 78
const isDev = !app.isPackaged
const useDevServer = useDevelopmentRenderer(app.isPackaged)
const APP_USER_MODEL_ID = 'com.monaw.agent'
const LEGACY_USER_DATA_DIR_NAMES = ['AI Agent', 'ai-agent']
const APP_THEME_COLORS = {
  dark: '#262624',
  light: '#faf9f5',
}
const WINDOW_ACTIONS = new Set(['minimize', 'toggle-maximize', 'close'])

let companion = null
let closeBehavior = null
let companionHandoff = ''
let mainWindow = null
let backendProcess = null
let backendUvCommand = null
let appQuitting = false
let backendReady = false
let updateController = null

function currentBackendLaunch() {
  return backendLaunch({
    packaged: !isDev,
    resourcesPath: process.resourcesPath,
    sourceBackendDir: path.join(__dirname, '../../backend'),
    uvCommand: backendUvCommand,
    host: BACKEND_HOST,
    port: BACKEND_PORT,
  })
}

function getMonawHomeDir() {
  return process.env.MONAW_HOME || process.env.AGENT_HOME || path.join(os.homedir(), '.monaw')
}

function installUserDataDir() {
  const userDataDir = path.join(getMonawHomeDir(), 'runtime', 'electron')
  fs.mkdirSync(userDataDir, { recursive: true })
  app.setPath('userData', userDataDir)
}

function getBackendRuntimeDir() {
  return path.join(getMonawHomeDir(), 'runtime')
}

function getBackendWorkspaceDir() {
  if (process.env.AGENT_WORKSPACE_DIR) return process.env.AGENT_WORKSPACE_DIR
  try {
    return path.join(app.getPath('documents'), 'monaw')
  } catch (err) {
    console.warn('[main] Documents folder unavailable; using the Monaw home workspace:', err.message)
    return path.join(getMonawHomeDir(), 'workspace')
  }
}

function rotateFileIfNeeded(filePath, maxBytes = 5 * 1024 * 1024) {
  try {
    if (!fs.existsSync(filePath) || fs.statSync(filePath).size <= maxBytes) return
    const rotatedPath = `${filePath}.1`
    if (fs.existsSync(rotatedPath)) fs.unlinkSync(rotatedPath)
    fs.renameSync(filePath, rotatedPath)
  } catch (err) {
    console.warn('[main] Failed to rotate log', filePath, err.message)
  }
}

function attachBackendLogging(runtimeDir, proc) {
  const logPath = path.join(runtimeDir, 'backend.log')
  rotateFileIfNeeded(logPath)
  const logStream = fs.createWriteStream(logPath, { flags: 'a' })
  const writeLog = (streamName, data) => {
    const text = data.toString()
    logStream.write(`[${new Date().toISOString()}] [${streamName}] ${text}`)
  }

  console.log('[main] Backend log file:', logPath)
  proc.stdout?.on('data', (d) => writeLog('stdout', d))
  proc.stderr?.on('data', (d) => writeLog('stderr', d))
  proc.on('error', (err) => {
    logStream.write(`[${new Date().toISOString()}] [error] ${err.stack || err.message}\n`)
    console.error('[backend] process error', err.message)
  })
  proc.on('exit', (code) => {
    const line = `[${new Date().toISOString()}] [exit] code=${code}\n`
    logStream.write(line)
    logStream.end()
    console.log('[backend] exited with code', code)
    if (backendProcess === proc) backendProcess = null
    if (!appQuitting && !backendReady && code !== BACKEND_RESTART_EXIT_CODE) {
      reportStartupFailure({ kind: 'exited', code }, logPath)
      return
    }
    if (!appQuitting && code === BACKEND_RESTART_EXIT_CODE) {
      console.log('[main] Backend requested restart; respawning')
      setTimeout(() => {
        spawnBackend()
        waitForBackend().then(applyStoredCredentialsToBackend).catch((err) => {
          console.error('[main] Backend restart did not become ready:', err.message)
        })
      }, 500)
    }
  })
}

function spawnBackend() {
  const runtimeDir = getBackendRuntimeDir()
  const workspaceDir = getBackendWorkspaceDir()
  fs.mkdirSync(runtimeDir, { recursive: true })
  fs.mkdirSync(workspaceDir, { recursive: true })

  const launch = currentBackendLaunch()

  console.log('[main] Spawning backend from', launch.cwd, 'with', launch.command)

  const proc = spawn(
    launch.command,
    launch.args,
    {
      cwd: launch.cwd,
      env: {
        ...process.env,
        ...launch.env,
        MONAW_CONTROL_SECRET: CONTROL_SECRET,
        MONAW_ALLOW_DEVELOPMENT_TOKEN: '0',
        CORS_ALLOW_ORIGINS: useDevServer
          ? 'http://localhost:5275,http://127.0.0.1:5275'
          : 'null',
        CORS_ALLOW_ORIGIN_REGEX: '',
        AGENT_RUNTIME_DIR: process.env.AGENT_RUNTIME_DIR || runtimeDir,
        AGENT_WORKSPACE_DIR: process.env.AGENT_WORKSPACE_DIR || workspaceDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      // Keep uv and its child in a group owned exclusively by this app.
      detached: process.platform !== 'win32',
    }
  )
  backendProcess = proc
  attachBackendLogging(runtimeDir, proc)
}

installUserDataDir()
// One Monaw per data folder: a second launch would start a second backend on the same port.
const hasInstanceLock = app.requestSingleInstanceLock()
if (!hasInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  })
}

let startupFailureShown = false
let startupFailureWindow = null
function reportStartupFailure(reason, logPath = path.join(getBackendRuntimeDir(), 'backend.log')) {
  console.error('[main] Backend startup failed:', JSON.stringify(reason))
  // Keep the reason with the backend log, where support looks first.
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true })
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] [startup] failed ${JSON.stringify(reason)}\n`)
  } catch (err) {
    console.warn('[main] Failed to record startup failure', err.message)
  }
  if (startupFailureShown) return
  startupFailureShown = true
  const { title, message, detail } = startupFailureMessage(reason, { port: BACKEND_PORT, logPath })
  startupFailureWindow = showStartupMessage({
    BrowserWindow, parent: mainWindow, title, message, detail,
    theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
    onClose: () => {
      startupFailureWindow = null
      app.quit()
    },
  })
}
if (process.platform === 'win32') {
  app.setAppUserModelId(APP_USER_MODEL_ID)
}

function runCommandAndCapture(cmd, args, options = {}) {
  return new Promise((resolve) => {
    const proc = spawn(cmd, args, options)
    let stdout = ''
    let stderr = ''
    proc.stdout?.on('data', (d) => { stdout += d.toString() })
    proc.stderr?.on('data', (d) => { stderr += d.toString() })
    proc.on('error', (err) => {
      resolve({ ok: false, code: -1, stdout, stderr: String(err) })
    })
    proc.on('close', (code) => {
      resolve({ ok: code === 0, code, stdout, stderr })
    })
  })
}

function resolveUvCandidates() {
  const candidates = []
  if (process.env.AGENT_UV_PATH) candidates.push(process.env.AGENT_UV_PATH)
  candidates.push(process.platform === 'win32' ? 'uv.exe' : 'uv')
  return [...new Set(candidates)]
}

async function pickBackendUv() {
  for (const candidate of resolveUvCandidates()) {
    const result = await runCommandAndCapture(candidate, ['--version'])
    if (result.ok) return candidate
  }
  return process.platform === 'win32' ? 'uv.exe' : 'uv'
}

function killBackend() {
  if (!backendProcess) return
  const proc = backendProcess
  backendProcess = null
  if (process.platform === 'win32') {
    const { timedOut, ms } = stopBackendTree(proc)
    if (timedOut || ms > 2000) {
      // Quitting was slow. Leave the reason where support looks first.
      try {
        fs.appendFileSync(path.join(getBackendRuntimeDir(), 'backend.log'),
          `[${new Date().toISOString()}] [shutdown] stopping the backend took ${ms} ms${timedOut ? '; left to finish in the background' : ''}\n`)
      } catch (err) {
        console.warn('[main] Failed to record a slow shutdown', err.message)
      }
    }
  } else {
    stopBackendGroup(proc)
  }
}

function waitForBackend(retries = 30, delay = 1000) {
  return new Promise((resolve, reject) => {
    let attempts = 0
    const check = () => {
      http
        .get(`${BACKEND_BASE_URL}/health`, (res) => {
          if (res.statusCode === 200) {
            backendReady = true
            console.log('[main] Backend ready')
            resolve()
          } else {
            retry()
          }
        })
        .on('error', retry)
    }
    const retry = () => {
      attempts++
      if (attempts >= retries) {
        reject(new Error('Backend failed to start'))
      } else {
        setTimeout(check, delay)
      }
    }
    check()
  })
}

function buildContentSecurityPolicy() {
  const backendHttp = BACKEND_BASE_URL
  const viteHttp = 'http://localhost:5275'
  const viteLoopbackHttp = 'http://127.0.0.1:5275'
  const viteWs = 'ws://localhost:5275'
  const viteLoopbackWs = 'ws://127.0.0.1:5275'

  if (useDevServer) {
    return [
      "default-src 'self'",
      `script-src 'self' 'unsafe-inline' 'unsafe-eval' ${viteHttp} ${viteLoopbackHttp}`,
      `connect-src 'self' ${backendHttp} ${viteHttp} ${viteLoopbackHttp} ${viteWs} ${viteLoopbackWs}`,
      `img-src 'self' data: blob: ${backendHttp}`,
      "style-src 'self' 'unsafe-inline'",
      "font-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
      "form-action 'none'",
    ].join('; ')
  }

  return [
    "default-src 'self'",
    "script-src 'self'",
    `connect-src 'self' ${backendHttp}`,
    `img-src 'self' data: blob: ${backendHttp}`,
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'none'",
  ].join('; ')
}

function installContentSecurityPolicy() {
  const policy = buildContentSecurityPolicy()
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [policy],
      },
    })
  })
}

function isTrustedRendererUrl(value) {
  if (!value) return false
  try {
    const url = new URL(value)
    if (useDevServer) return url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname) && url.port === '5275'
    if (url.protocol !== 'file:') return false
    return path.resolve(fileURLToPath(url)) === path.resolve(__dirname, '../dist/index.html')
  } catch {
    return false
  }
}

function isTrustedRenderer(webContents, value) {
  if (webContents.id !== mainWindow?.webContents.id && !companion?.owns(webContents)) return false
  return isTrustedRendererUrl(value || webContents.getURL())
}

function updateBackendSettings(payload) {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(payload), 'utf8')
    const session = mintControlSession(CONTROL_SECRET, CONTROL_SESSION_ID, undefined, undefined, CONTROL_PROFILE_ID)
    const request = http.request(
      `${BACKEND_BASE_URL}/api/settings`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${session.token}`,
          'Content-Type': 'application/json',
          'Content-Length': String(body.length),
        },
      },
      (response) => {
        const chunks = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('end', () => {
          if (response.statusCode && response.statusCode >= 200 && response.statusCode < 300) {
            resolve()
            return
          }
          const detail = Buffer.concat(chunks).toString('utf8').slice(0, 500)
          reject(new Error(`Backend credential sync failed (${response.statusCode}): ${detail}`))
        })
      },
    )
    request.setTimeout(10_000, () => request.destroy(new Error('Backend credential sync timed out')))
    request.on('error', reject)
    request.on('finish', () => body.fill(0))
    request.end(body)
  })
}

function assertTrustedIpcSender(event) {
  if (!event?.sender || !isTrustedRenderer(event.sender, event.senderFrame?.url)) {
    throw new Error('IPC request rejected from untrusted renderer')
  }
}

function assertIpcString(value, name, maxLength = MAX_IPC_STRING_LENGTH) {
  if (typeof value !== 'string' || value.length > maxLength) {
    throw new Error(`IPC request rejected: invalid ${name}`)
  }
  return value
}

function assertOptionalIpcString(value, name, maxLength = MAX_IPC_STRING_LENGTH) {
  if (value === undefined || value === null || value === '') return ''
  return assertIpcString(value, name, maxLength)
}

function assertCredentialId(id) {
  const value = assertIpcString(id, 'credential id', 80)
  if (!isCredentialId(value)) {
    throw new Error('IPC request rejected: unsupported credential id')
  }
  return value
}

function assertTheme(value) {
  if (value !== 'light' && value !== 'dark') {
    throw new Error('IPC request rejected: invalid theme')
  }
  return value
}

function openExternalUrl(value) {
  if (!isExternalOpenableUrl(value)) return false
  shell.openExternal(value).catch((err) => {
    console.warn('[main] Failed to open external URL', value, err.message)
  })
  return true
}

function handleUntrustedNavigation(event, url) {
  if (isTrustedRendererUrl(url)) return
  if (openExternalUrl(url)) {
    event.preventDefault()
    return
  }
  event.preventDefault()
}

// Voice input, and a notification when an action waits for approval.
const RENDERER_PERMISSIONS = new Set(['media', 'notifications'])

function installPermissionHandler() {
  session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    const allowed = RENDERER_PERMISSIONS.has(permission) && isTrustedRenderer(webContents, requestingOrigin)
    console.log('[main] Permission check', { permission, requestingOrigin, allowed })
    return allowed
  })
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const requestingUrl = (details && details.requestingUrl) || webContents.getURL()
    const allowed = RENDERER_PERMISSIONS.has(permission) && isTrustedRenderer(webContents, requestingUrl)
    console.log('[main] Permission request', { permission, requestingUrl, allowed })
    callback(allowed)
  })
}

function getAppIconPath() {
  const iconPath = path.join(__dirname, '../assets/app-icon.png')
  return fs.existsSync(iconPath) ? iconPath : undefined
}

function applyNativeTheme(theme) {
  const safeTheme = theme === 'light' ? 'light' : 'dark'
  nativeTheme.themeSource = safeTheme
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setBackgroundColor(APP_THEME_COLORS[safeTheme])
  }
}

function createWindow() {
  const appIconPath = getAppIconPath()
  if (process.platform === 'darwin' && appIconPath && app.dock) {
    app.dock.setIcon(appIconPath)
  }

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    // On Windows and Linux the renderer draws its own window buttons in the
    // app bar (window:control), so no native caption buttons are shown.
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    ...(process.platform === 'darwin'
      ? { frame: false, trafficLightPosition: { x: 16, y: 15 } }
      : {}),
    autoHideMenuBar: true,
    backgroundColor: APP_THEME_COLORS.dark,
    ...(appIconPath ? { icon: appIconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: isDev && process.env.MONAW_DEVTOOLS === '1',
      additionalArguments: [`--monaw-backend-base-url=${BACKEND_BASE_URL}`],
    },
  })

  if (useDevServer) {
    mainWindow.loadURL('http://localhost:5275')
    if (process.env.MONAW_DEVTOOLS === '1') {
      mainWindow.webContents.openDevTools({ mode: 'detach' })
    }
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'))
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (windowOpenTarget(url, { isTrustedRendererUrl, backendBaseUrl: BACKEND_BASE_URL }) === 'external') {
      openExternalUrl(url)
    }
    return { action: 'deny' }
  })

  mainWindow.webContents.on('will-navigate', handleUntrustedNavigation)
  mainWindow.webContents.on('will-frame-navigate', handleUntrustedNavigation)
  mainWindow.webContents.on('will-redirect', handleUntrustedNavigation)

  const sendMaximized = () => mainWindow?.webContents.send('window:maximized', mainWindow.isMaximized())
  mainWindow.on('maximize', sendMaximized)
  mainWindow.on('unmaximize', sendMaximized)
  mainWindow.on('close', event => closeBehavior.onClose(event, mainWindow))
  mainWindow.on('closed', () => { mainWindow = null })
}

app.whenReady().then(async () => {
  if (!hasInstanceLock) return
  try {
    CONTROL_PROFILE_ID = loadOrCreateControlProfileId({
      safeStorage,
      store: await getStore(),
      profileContext: getMonawHomeDir(),
      platform: process.platform,
    })
  } catch (err) {
    // A missing OS encryption service disables cross-restart Run/Undo identity.
    // Never fall back to a renderer-provided or plaintext profile id.
    CONTROL_PROFILE_ID = null
    console.error('[main] Profile-bound recovery is unavailable:', err.message)
  }
  installContentSecurityPolicy()
  installPermissionHandler()
  if (await portInUse(BACKEND_HOST, BACKEND_PORT)) {
    reportStartupFailure({ kind: 'port_in_use' })
    return
  }
  if (!currentBackendLaunch().frozen) backendUvCommand = await pickBackendUv()
  spawnBackend()
  closeBehavior = createCloseBehavior({
    store: await getStore().catch((err) => {
      console.error('[main] Window settings are unavailable:', err.message)
      return null
    }),
    ipcMain, assertTrusted: assertTrustedIpcSender, mainWindow: () => mainWindow,
    trayInUse: () => Boolean(companion?.enabled()), quitting: () => appQuitting, quit: () => app.quit(),
  })
  createWindow()

  ipcMain.handle('companion:take-handoff', event => {
    assertTrustedIpcSender(event)
    if (event.sender.id !== mainWindow?.webContents.id) throw new Error('Main window required')
    const id = companionHandoff
    return id
  })
  ipcMain.handle('companion:ack-handoff', (event, id) => {
    assertTrustedIpcSender(event)
    if (event.sender.id !== mainWindow?.webContents.id) throw new Error('Main window required')
    if (id === companionHandoff) companionHandoff = ''
  })
  // The tray and window are created only when the user chooses companion mode.
  companion = createCompanion({ BrowserWindow, screen, desktopCapturer, ipcMain, Tray, Menu,
    icon: getAppIconPath(), preload: path.join(__dirname, 'preload.js'), backendBaseUrl: BACKEND_BASE_URL,
    useDevServer, assertTrusted: assertTrustedIpcSender, trustedUrl: isTrustedRendererUrl,
    openExternal: openExternalUrl, quitting: () => appQuitting, quit: () => app.quit(),
    hideMain: () => mainWindow?.hide(),
    // The backend applies the same hidden-window list as the agent's screenshots. It finds windows only on Windows.
    captureDisplay: process.platform === 'win32' ? captureDisplayWithoutPrivateWindows : null,
    showMain: conversationId => {
      // Without a conversation, keep any handoff the main window has not acknowledged yet.
      if (conversationId) companionHandoff = conversationId
      if (!mainWindow || mainWindow.isDestroyed()) createWindow()
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show(); mainWindow.focus()
      if (conversationId) mainWindow.webContents.send('companion:handoff')
    } })

  const updatesEnabled = app.isPackaged && process.platform === 'win32'
  const updater = updatesEnabled ? require('electron-updater').autoUpdater : null
  updateController = createUpdateController({
    updater, version: app.getVersion(), enabled: updatesEnabled,
    installDirectory: updatesEnabled ? path.dirname(process.execPath) : undefined,
    publish: (state) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('updates:state', state)
      if (state.status === 'ready' && Notification.isSupported()) {
        const notice = new Notification({ title: 'Monaw update ready', body: `Version ${state.latestVersion} is ready. Open Settings > About to install it.` })
        notice.on('click', () => { if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); mainWindow.focus() } })
        notice.show()
      }
    },
  })
  if (updatesEnabled) {
    const firstCheck = setTimeout(() => { void updateController.check() }, 30_000)
    const periodicCheck = setInterval(() => { void updateController.check() }, 6 * 60 * 60 * 1000)
    firstCheck.unref()
    periodicCheck.unref()
  }

  waitForBackend().then(applyStoredCredentialsToBackend).catch((err) => {
    console.error('[main] Backend startup or credential sync failed:', err.message)
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  appQuitting = true
  killBackend()
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('before-quit', () => {
  appQuitting = true
  companion?.dispose()
  killBackend()
})

endAfterSaving({ app, getSession: () => session.defaultSession })

let store = null
function readLegacyStoreData() {
  const appDataDir = app.getPath('appData')
  const currentUserData = path.resolve(app.getPath('userData'))
  const merged = {}
  for (const dirName of LEGACY_USER_DATA_DIR_NAMES) {
    const configPath = path.join(appDataDir, dirName, 'config.json')
    const legacyUserData = path.resolve(path.dirname(configPath))
    if (legacyUserData === currentUserData || !fs.existsSync(configPath)) continue
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'))
      if (parsed && typeof parsed === 'object') Object.assign(merged, parsed)
    } catch (err) {
      console.warn('[main] Failed to read legacy key store', configPath, err.message)
    }
  }
  return Object.keys(merged).length > 0 ? merged : null
}

function legacyConfigPaths() {
  const appDataDir = app.getPath('appData')
  const currentUserData = path.resolve(app.getPath('userData'))
  return LEGACY_USER_DATA_DIR_NAMES
    .map((dirName) => path.join(appDataDir, dirName, 'config.json'))
    .filter((configPath) => path.resolve(path.dirname(configPath)) !== currentUserData)
}

function deleteLegacyStoreKey(key) {
  for (const configPath of legacyConfigPaths()) {
    if (!fs.existsSync(configPath)) continue
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'))
      if (!parsed || typeof parsed !== 'object' || !(key in parsed)) continue
      delete parsed[key]
      fs.writeFileSync(configPath, JSON.stringify(parsed, null, 2), 'utf8')
    } catch (err) {
      console.warn('[main] Failed to delete legacy key', configPath, key, err.message)
    }
  }
}

async function getStore() {
  if (!store) {
    const { default: Store } = await import('electron-store')
    store = new Store()
  }
  return store
}

let credentialVault = null
let mcpCredentialService = null
async function getMcpCredentialService() {
  if (!mcpCredentialService) {
    mcpCredentialService = getStore().then(currentStore => createMcpCredentialService({
      vault: createMcpCredentialVault({ safeStorage, store: currentStore }),
      request: requestMcpBackend,
    }))
  }
  return mcpCredentialService
}

function captureDisplayWithoutPrivateWindows(displayId) {
  const display = screen.getAllDisplays().find((item) => String(item.id) === displayId)
  if (!display) return Promise.reject(new Error('Choose an available display'))
  const bounds = screen.dipToScreenRect(null, display.bounds)
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(bounds), 'utf8')
    // This scope never appears in control:get-session, so a page cannot take a picture by itself.
    const session = mintControlSession(CONTROL_SECRET, CONTROL_SESSION_ID, undefined, ['screen:capture'])
    const request = http.request(`${BACKEND_BASE_URL}/api/screen/snapshot`, {
      method: 'POST', headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json',
        'Content-Length': String(body.length) },
    }, (response) => {
      const chunks = []
      let size = 0
      response.on('data', (chunk) => {
        size += chunk.length
        if (size > 96 * 1024 * 1024) request.destroy(new Error('The snapshot is too large'))
        else chunks.push(chunk)
      })
      response.on('end', () => {
        try {
          const result = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          if (response.statusCode !== 200) throw new Error(result.message || 'Screen capture failed. Try again.')
          resolve({ dataUrl: result.data_url, hiddenWindows: result.hidden_windows })
        } catch (error) { reject(error instanceof SyntaxError ? new Error('Screen capture failed. Try again.') : error) }
      })
    })
    request.setTimeout(20_000, () => request.destroy(new Error('Screen capture took too long. Try again.')))
    request.on('error', reject)
    request.end(body)
  })
}

/** Resolves to the file's path. The page never receives this scope, so it can only name a file by its ID. */
function locateAttachment(id, conversationId) {
  const session = mintControlSession(CONTROL_SECRET, CONTROL_SESSION_ID, undefined, ['files:locate'])
  const query = conversationId ? `?conversation_id=${encodeURIComponent(conversationId)}` : ''
  return new Promise((resolve, reject) => {
    const request = http.get(`${BACKEND_BASE_URL}/api/files/${encodeURIComponent(id)}/location${query}`, {
      headers: { Authorization: `Bearer ${session.token}` },
    }, (response) => {
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk))
      response.on('end', () => {
        if (response.statusCode === 404) return reject(new Error('The file was moved, renamed or deleted.'))
        if (response.statusCode === 415) return reject(new Error('Monaw does not open this type of file.'))
        try { resolve(assertIpcString(JSON.parse(Buffer.concat(chunks).toString('utf8')).path, 'file path', 32768)) }
        catch { reject(new Error('Monaw could not find the file. Try again.')) }
      })
    })
    request.setTimeout(10_000, () => request.destroy())
    request.on('error', () => reject(new Error('Monaw could not find the file. Try again.')))
  })
}

function requestMcpBackend(method, suffix, payload) {
  return new Promise((resolve, reject) => {
    const body = payload === undefined ? null : Buffer.from(JSON.stringify(payload), 'utf8')
    // This scope never appears in control:get-session or in renderer state.
    const session = mintControlSession(CONTROL_SECRET, CONTROL_SESSION_ID, undefined, ['mcp:credentials'])
    const request = http.request(`${BACKEND_BASE_URL}/api/settings/mcp-credentials${suffix}`, {
      method, headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json',
        ...(body ? { 'Content-Length': String(body.length) } : {}) },
    }, (response) => {
      const chunks = []
      let size = 0
      response.on('data', chunk => {
        size += chunk.length
        if (size > 512 * 1024) request.destroy(new Error('MCP credential response exceeds its limit'))
        else chunks.push(chunk)
      })
      response.on('end', () => {
        try {
          if (response.statusCode < 200 || response.statusCode >= 300) {
            throw new Error(`MCP credential operation failed (${response.statusCode}); reload saved settings and retry`)
          }
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        } catch { reject(new Error('MCP credential response was unsuccessful or invalid; reload saved settings and retry')) }
        finally { for (const chunk of chunks) chunk.fill(0) }
      })
    })
    request.setTimeout(20_000, () => request.destroy(new Error('MCP credential handoff timed out; retry to reconcile')))
    request.on('error', reject)
    request.on('close', () => body?.fill(0))
    request.end(body)
  })
}

async function getCredentialVault() {
  if (!credentialVault) {
    const currentStore = await getStore()
    const candidate = createCredentialVault({
      safeStorage,
      store: currentStore,
      legacyData: readLegacyStoreData() || {},
      deleteLegacyValue: deleteLegacyStoreKey,
    })
    candidate.migrate()
    credentialVault = candidate
  }
  return credentialVault
}

async function applyStoredCredentialsToBackend() {
  const vault = await getCredentialVault()
  const payload = vault.backendPayload()
  try {
    if (Object.keys(payload).length > 0) {
      await updateBackendSettings(payload)
    }
    await (await getMcpCredentialService()).apply()
    return vault.status()
  } finally {
    for (const key of Object.keys(payload)) {
      payload[key] = ''
    }
  }
}

ipcMain.handle('control:get-session', async (event) => {
  assertTrustedIpcSender(event)
  return mintControlSession(CONTROL_SECRET, CONTROL_SESSION_ID, undefined, undefined, CONTROL_PROFILE_ID)
})

ipcMain.handle('updates:status', (event) => {
  assertTrustedIpcSender(event)
  return updateController?.getState() || { currentVersion: app.getVersion(), status: 'unavailable' }
})

ipcMain.handle('updates:check', async (event) => {
  assertTrustedIpcSender(event)
  return updateController ? updateController.check() : { currentVersion: app.getVersion(), status: 'unavailable' }
})

ipcMain.handle('updates:install', (event) => {
  assertTrustedIpcSender(event)
  return updateController?.install() || false
})

/** Send a user-entered Composio key through a privileged, fixed backend route. */
// Keep credential scope and response bodies out of the renderer's ordinary API session.
ipcMain.handle('composio:key', async (event, input) => {
  assertTrustedIpcSender(event)
  if (!input || !['save', 'remove'].includes(input.action)) throw new Error('Invalid Composio operation')
  const value = input.action === 'save' ? assertIpcString(input.value, 'Composio key', 4096) : null
  const body = value === null ? null : Buffer.from(JSON.stringify({ api_key: value }))
  const session = mintControlSession(CONTROL_SECRET, CONTROL_SESSION_ID, undefined, ['connectors:credentials'])
  return new Promise((resolve, reject) => {
    const request = http.request(`${BACKEND_BASE_URL}/api/connectors/composio/key`, {
      method: input.action === 'save' ? 'PUT' : 'DELETE',
      headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json',
        ...(body ? { 'Content-Length': body.length } : {}) },
    }, (response) => {
      response.resume()
      response.on('end', () => {
        if (response.statusCode >= 200 && response.statusCode < 300) resolve({ ok: true })
        else reject(new Error('Could not save Composio configuration. Check your Platform key and project permissions.'))
      })
    })
    request.setTimeout(30000, () => request.destroy(new Error('Composio setup timed out. Please retry.')))
    request.on('error', () => reject(new Error('Could not reach the local backend. Please retry.')))
    request.on('close', () => body?.fill(0))
    request.end(body)
  })
})

ipcMain.handle('credentials:status', async (event) => {
  assertTrustedIpcSender(event)
  return (await getCredentialVault()).status()
})

ipcMain.handle('credentials:set', async (event, id, value) => {
  assertTrustedIpcSender(event)
  const credentialId = assertCredentialId(id)
  const credentialValue = assertIpcString(value, 'credential value')
  const vault = await getCredentialVault()
  vault.setCredential(credentialId, credentialValue)
  await updateBackendSettings(backendUpdate(credentialId, credentialValue))
  return vault.status()
})

ipcMain.handle('credentials:delete', async (event, id) => {
  assertTrustedIpcSender(event)
  const credentialId = assertCredentialId(id)
  const vault = await getCredentialVault()
  vault.deleteCredential(credentialId)
  await updateBackendSettings(backendUpdate(credentialId, ''))
  return vault.status()
})

ipcMain.handle('credentials:apply', async (event) => {
  assertTrustedIpcSender(event)
  return applyStoredCredentialsToBackend()
})

ipcMain.handle('mcp:credential', async (event, input) => {
  assertTrustedIpcSender(event)
  try {
    return await (await getMcpCredentialService()).operate(input)
  } catch {
    // Neither OS/SDK exceptions nor transport responses may echo plaintext.
    throw new Error('MCP credential change could not complete. Check saved server configuration and OS encryption, then retry; a prepared migration will resume safely.')
  }
})

ipcMain.handle('theme:set', async (event, theme) => {
  assertTrustedIpcSender(event)
  applyNativeTheme(assertTheme(theme))
})

ipcMain.handle('window:control', async (event, action) => {
  assertTrustedIpcSender(event)
  if (!WINDOW_ACTIONS.has(action)) throw new Error('IPC request rejected: invalid window action')
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window) return false
  if (action === 'minimize') window.minimize()
  else if (action === 'close') window.close()
  else if (window.isMaximized()) window.unmaximize()
  else window.maximize()
  return window.isMaximized()
})

ipcMain.handle('storage:clear-app-cache', async (event) => {
  assertTrustedIpcSender(event)
  // Cached pages, compiled scripts and shaders; settings and sign-ins stay.
  const appSession = event.sender.session
  await appSession.clearCache()
  await appSession.clearCodeCaches({})
  await appSession.clearStorageData({ storages: ['shadercache'] })
  return true
})

ipcMain.handle('window:is-maximized', async (event) => {
  assertTrustedIpcSender(event)
  return Boolean(BrowserWindow.fromWebContents(event.sender)?.isMaximized())
})

ipcMain.handle('clipboard:write-text', async (event, text) => {
  assertTrustedIpcSender(event)
  clipboard.writeText(assertIpcString(text, 'clipboard text'))
})

ipcMain.handle('files:open', async (event, id, conversationId) => {
  assertTrustedIpcSender(event)
  const fileId = assertIpcString(id, 'file id', 128)
  const conversation = assertOptionalIpcString(conversationId, 'conversation id', 128)
  try {
    return await shell.openPath(await locateAttachment(fileId, conversation))
  } catch (error) { return error.message }
})

ipcMain.handle('dialog:select-report', async (event, defaultPath) => {
  assertTrustedIpcSender(event)
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose inventory report',
    defaultPath: assertOptionalIpcString(defaultPath, 'default path', 4096) || undefined,
    filters: [{ name: 'Reports', extensions: ['csv', 'xlsx'] }],
    properties: ['openFile'],
  })
  return result.canceled ? '' : result.filePaths[0] || ''
})

ipcMain.handle('dialog:select-directory', async (event, defaultPath) => {
  assertTrustedIpcSender(event)
  const safeDefaultPath = assertOptionalIpcString(defaultPath, 'default path', 4096)
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose folder',
    defaultPath: safeDefaultPath || undefined,
    properties: ['openDirectory', 'createDirectory'],
  })
  if (result.canceled || !result.filePaths.length) return ''
  return result.filePaths[0]
})
