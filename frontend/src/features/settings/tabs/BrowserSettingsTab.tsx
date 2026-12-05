import { AlertCircle, CheckCircle2, Copy, Loader2, Puzzle, RotateCcw } from 'lucide-react'
import { FolderInput, Note, PageHeader, SettingRow, SettingsCard, StackedRow } from '../../../components/ui/Panel'
import type {
  AgentSettings,
  BrowserExtensionInstallResult,
  BrowserUseDiagnostics,
} from '../../../lib/api/types'
import { BROWSER_COPY, PAGE_COPY } from '../settingsCopy'

function StatusCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="st-status-cell px-4 py-3">
      <p className="st-hint">{label}</p>
      <p className="st-label mt-1 capitalize">{value}</p>
    </div>
  )
}

function extensionConnectionStatus(diagnostics: BrowserUseDiagnostics | null, skillEnabled: boolean): string {
  if (!skillEnabled) return 'Off'
  if (!diagnostics) return 'Checking'
  const extension = diagnostics.extension
  if (!extension?.installed) return 'Not set up'
  if (extension.connected) return 'Connected'
  // The built-in browser server the extension connects to.
  if (diagnostics.devtools.state === 'failed' || diagnostics.devtools.state === 'unhealthy') return 'Needs attention'
  return 'Waiting for Chrome'
}

export function BrowserSettingsTab({
  draft,
  browserSkillEnabled,
  browserDiagnostics,
  reconnectingBrowser,
  installingExtension,
  extensionInstall,
  extensionError,
  extensionFolderCopied,
  extensionCopyError,
  allowedDomainsText,
  onReconnectBrowser,
  onInstallExtension,
  onCopyExtensionFolder,
  onAllowedDomainsChange,
  onChooseScreenshotsFolder,
  onUpdateDraft,
}: {
  draft: AgentSettings
  browserSkillEnabled: boolean
  browserDiagnostics: BrowserUseDiagnostics | null
  reconnectingBrowser: boolean
  installingExtension: boolean
  extensionInstall: BrowserExtensionInstallResult | null
  extensionError: string
  extensionFolderCopied: boolean
  extensionCopyError: string
  allowedDomainsText: string
  onReconnectBrowser: () => void
  onInstallExtension: () => void
  onCopyExtensionFolder: () => void
  onAllowedDomainsChange: (text: string) => void
  onChooseScreenshotsFolder?: () => void
  onUpdateDraft: (updater: (current: AgentSettings) => AgentSettings) => void
}) {
  const extensionStatus = browserDiagnostics?.extension
  const waitingForExtension = Boolean(extensionStatus?.installed) && !extensionStatus?.connected

  return (
    <>
      <PageHeader
        title={PAGE_COPY.browser.label}
        action={
          <button
            type="button"
            onClick={onReconnectBrowser}
            disabled={reconnectingBrowser || !browserSkillEnabled}
            title={BROWSER_COPY.reconnect}
            className="st-btn st-btn-secondary"
          >
            <RotateCcw size={13} />
            {reconnectingBrowser ? 'Reconnecting' : 'Reconnect'}
          </button>
        }
      />
      <div className="space-y-3">
        <SettingsCard title="Status">
          <div className="grid grid-cols-2">
            <StatusCell
              label="Chrome"
              value={!browserDiagnostics ? 'Checking' : browserDiagnostics.chrome_found ? 'Found' : 'Not found'}
            />
            <StatusCell
              label="Monaw extension"
              value={extensionConnectionStatus(browserDiagnostics, browserSkillEnabled)}
            />
          </div>
          {browserDiagnostics && !browserDiagnostics.chrome_found && (
            <div className="st-row-stacked">
              <Note tone="warn" icon={AlertCircle}>{BROWSER_COPY.chromeMissing}</Note>
            </div>
          )}
          {browserDiagnostics?.last_error && (
            <div className="st-row-stacked">
              <Note tone="warn">{browserDiagnostics.last_error}</Note>
            </div>
          )}
        </SettingsCard>

        <SettingsCard
          title="Monaw extension"
          description={BROWSER_COPY.extension}
          action={
            <button
              type="button"
              onClick={onInstallExtension}
              disabled={installingExtension}
              className={`st-btn ${extensionStatus?.installed ? 'st-btn-secondary' : 'st-btn-primary'}`}
            >
              {installingExtension ? <Loader2 size={13} className="animate-spin" /> : <Puzzle size={13} />}
              {installingExtension
                ? 'Setting up'
                : extensionStatus?.update_available
                  ? 'Update extension'
                  : extensionStatus?.installed
                    ? 'Set up again'
                    : 'Set up extension'}
            </button>
          }
        >
          {extensionStatus?.update_available && (
            <div className="st-row-stacked">
              <Note tone="info">{BROWSER_COPY.extensionUpdate}</Note>
            </div>
          )}
          {extensionError && (
            <div className="st-row-stacked">
              <Note tone="danger" icon={AlertCircle}>{extensionError}</Note>
            </div>
          )}
          {extensionStatus?.last_error && !extensionStatus.connected && (
            <div className="st-row-stacked">
              <Note tone="warn">{extensionStatus.last_error}</Note>
            </div>
          )}
          {extensionInstall && !extensionStatus?.connected && (
            <div className="st-row-stacked space-y-3">
              <ol className="list-decimal space-y-1 pl-5 text-sm" style={{ color: 'var(--st-text)' }}>
                {BROWSER_COPY.extensionSteps.map((step) => <li key={step}>{step}</li>)}
              </ol>
              <div className="flex items-center gap-2">
                <input
                  readOnly
                  value={extensionInstall.folder}
                  aria-label="Extension folder"
                  className="st-input flex-1"
                  onFocus={(event) => event.currentTarget.select()}
                />
                <button type="button" onClick={onCopyExtensionFolder} className="st-btn st-btn-secondary">
                  <Copy size={13} />
                  {extensionFolderCopied ? 'Copied' : 'Copy'}
                </button>
              </div>
              {extensionCopyError && <p role="alert" className="st-desc">{extensionCopyError}</p>}
              {!extensionInstall.extensions_page_opened && (
                <Note tone="info">Open chrome://extensions in Chrome yourself; Monaw could not open it.</Note>
              )}
              {waitingForExtension && (
                <p className="st-desc flex items-center gap-2">
                  <Loader2 size={13} className="animate-spin" />
                  Waiting for the extension to connect…
                </p>
              )}
            </div>
          )}
          {extensionStatus?.connected && (
            <div className="st-row-stacked">
              <Note tone="info" icon={CheckCircle2}>
                Connected{extensionStatus.connected_version ? ` (version ${extensionStatus.connected_version})` : ''}. Monaw uses the Chrome profile the extension is loaded in.
              </Note>
            </div>
          )}
        </SettingsCard>

        <SettingsCard title="My Chrome" description={BROWSER_COPY.usesYourProfile}>
          <SettingRow label="Navigation target domains" description={BROWSER_COPY.allowedDomains} wide>
            <input
              value={allowedDomainsText}
              aria-label="Navigation target domains"
              onChange={(e) => {
                const nextText = e.target.value
                onAllowedDomainsChange(nextText)
                onUpdateDraft((current) => ({
                  ...current,
                  browser: {
                    ...current.browser,
                    allowed_domains: nextText.split(',').map((item) => item.trim()).filter(Boolean),
                  },
                }))
              }}
              placeholder="example.com, docs.example.com"
              className="st-input"
            />
          </SettingRow>
        </SettingsCard>

        <SettingsCard title="Screenshots" description={BROWSER_COPY.screenshots}>
          <StackedRow label="Screenshots folder">
            <FolderInput
              ariaLabel="Screenshots folder"
              value={draft.browser.screenshots_dir}
              onChange={(screenshots_dir) => onUpdateDraft((current) => ({
                ...current,
                browser: { ...current.browser, screenshots_dir },
              }))}
              onBrowse={onChooseScreenshotsFolder}
            />
          </StackedRow>
        </SettingsCard>
      </div>
    </>
  )
}
