export {}

type FixedCredentialId = 'openai' | 'google' | 'tavily' | 'keenable' | 'telegramBot'
/** Each local model service has its own key, by service ID. */
type CredentialId = FixedCredentialId | `local:${string}`
type CredentialStatus = Record<FixedCredentialId, boolean> & { localServices: string[] }

declare global {
  type UpdateState = {
    currentVersion: string
    status: 'unavailable' | 'idle' | 'checking' | 'up-to-date' | 'downloading' | 'ready' | 'error'
    latestVersion?: string
    progress?: number
    error?: string
  }
  /** What closing the main window does. "auto" quits, or hides to the tray once the mascot was used. */
  type CloseBehavior = 'auto' | 'ask' | 'minimize' | 'quit'
  interface Window {
    electronAPI?: {
      isCompanion?: boolean
      showCompanion?: () => Promise<boolean>
      closeCompanion?: () => Promise<boolean>
      expandCompanion?: (expanded: boolean, height?: number) => Promise<boolean>
      moveCompanion?: (phase: 'start' | 'move' | 'end') => Promise<boolean>
      openMainFromCompanion?: (conversationId?: string) => Promise<boolean>
      companionDisplays?: () => Promise<Array<{ id: string; label: string }>>
      captureCompanionScreen?: (displayId: string) => Promise<{ dataUrl: string; displayId: string; capturedAt: string; hiddenWindows: number | null }>
      ackCompanionHandoff?: (id: string) => Promise<void>
      onCompanionHidden?: (listener: () => void) => () => void
      takeCompanionHandoff?: () => Promise<string>
      onCompanionHandoff?: (listener: () => void) => () => void
      updateStatus?: () => Promise<UpdateState>
      checkForUpdates?: () => Promise<UpdateState>
      installUpdate?: () => Promise<boolean>
      onUpdateState?: (listener: (state: UpdateState) => void) => () => void
      getControlSession: () => Promise<{ token: string; expiresAt: number }>
      changeComposioKey?: (input: { action: 'save' | 'remove'; value?: string }) => Promise<{ ok: boolean }>
      credentialStatus: () => Promise<CredentialStatus>
      setCredential: (id: CredentialId, value: string) => Promise<CredentialStatus>
      deleteCredential: (id: CredentialId) => Promise<CredentialStatus>
      applyStoredCredentials: () => Promise<CredentialStatus>
      changeMcpCredential: (input: {
        action: 'migrate' | 'replace' | 'delete'
        binding: { server_id: string; transport: 'stdio' | 'streamable_http'; target: 'env' | 'headers'; key: string }
        value?: string
      }) => Promise<{ ok: boolean }>
      selectDirectory?: (defaultPath?: string) => Promise<string>
      selectReport?: (defaultPath?: string) => Promise<string>
      setTheme?: (theme: 'dark' | 'light') => Promise<void>
      /** Opens a reply's file in its default app. Returns what went wrong, or an empty string. */
      openAttachment?: (id: string, conversationId?: string) => Promise<string>
      writeClipboardText?: (text: string) => Promise<void>
      windowControl?: (action: 'minimize' | 'toggle-maximize' | 'close') => Promise<boolean>
      getCloseBehavior?: () => Promise<CloseBehavior>
      setCloseBehavior?: (value: CloseBehavior) => Promise<CloseBehavior>
      /** The main window was closed while Settings says to ask. Returns a function that stops listening. */
      onCloseRequested?: (listener: () => void) => () => void
      /** "shown" says the question is on screen; the other answers settle it. */
      answerClose?: (answer: 'shown' | 'cancel' | 'minimize' | 'quit', remember: boolean) => Promise<void>
      isWindowMaximized?: () => Promise<boolean>
      /** Returns a function that stops listening. */
      onWindowMaximized?: (listener: (maximized: boolean) => void) => () => void
      /** Clears the window's HTTP, code and shader caches. */
      clearAppCache?: () => Promise<boolean>
      backendBaseUrl: string
      platform?: string
      isElectron: boolean
    }
  }
}
