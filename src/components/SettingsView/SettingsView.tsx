/**
 * SettingsView Component
 *
 * Modal overlay for application preferences: appearance theme (Light/Dark/System),
 * comment author nickname, DeepSeek Harness runtime source (Auto / System /
 * Bundled DSH with one-click managed installation), Extra effort hostile PR
 * reviewer aspects, MCP server management, and desktop terminal opacity.
 */

import { useState, useEffect, useCallback, useRef } from 'react'
import { X, Sun, Moon, Monitor, Check, ShieldCheck, Download, Loader2 } from 'lucide-react'
import type { ThemeMode } from '../TabBar'
import {
  DEFAULT_DSH_SETTINGS,
  DEFAULT_EXTRA_EFFORT_ASPECTS,
  DshRuntimeInfo,
  DshSettings,
  DshSourceMode
} from '../../lib/dshTypes'
import { McpServerSection } from './McpServerSection'
import { ExtraEffortSection } from './ExtraEffortSection'
import { ThemedSelect } from '../ThemedSelect'
import { cn } from '../../lib/utils'

interface SettingsViewProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  theme?: ThemeMode
  onThemeChange?: (theme: ThemeMode) => void
  isElectron?: boolean
}

const STORE_KEY = 'commentNickname'

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string; Icon: typeof Sun }> = [
  { value: 'light', label: 'Light', Icon: Sun },
  { value: 'dark', label: 'Dark', Icon: Moon },
  { value: 'system', label: 'System', Icon: Monitor }
]

const DSH_SOURCE_OPTIONS: Array<{ value: DshSourceMode; label: string }> = [
  { value: 'auto', label: 'Auto' },
  { value: 'system', label: 'System DSH' },
  { value: 'bundled', label: 'Bundled DSH' }
]

export function SettingsView({
  open,
  onOpenChange,
  theme = 'system',
  onThemeChange,
  isElectron = true
}: SettingsViewProps) {
  const [nickname, setNickname] = useState('')
  const [gitName, setGitName] = useState<string | null>(null)
  const [terminalOpacity, setTerminalOpacity] = useState(75)
  const [dshSettings, setDshSettings] = useState<DshSettings>(DEFAULT_DSH_SETTINGS)
  const [runtimeInfo, setRuntimeInfo] = useState<DshRuntimeInfo | null>(null)
  const [installingBundled, setInstallingBundled] = useState(false)
  const [installError, setInstallError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setInstallError(null)

    window.electron.store.get(STORE_KEY).then((val: unknown) => {
      if (typeof val === 'string') setNickname(val)
    })

    window.electron.store.get('terminalOpacity').then((val: unknown) => {
      if (typeof val === 'number') setTerminalOpacity(val)
    })

    window.electron.git.getConfig('user.name').then((name: string | null) => {
      setGitName(name)
    }).catch(() => {})

    window.electron.dsh.getSettings().then((s: DshSettings) => {
      if (s) {
        setDshSettings({
          ...DEFAULT_DSH_SETTINGS,
          ...s,
          dshSource: s.dshSource ?? 'auto',
          extraEffortAspects: Array.isArray(s.extraEffortAspects) && s.extraEffortAspects.length > 0
            ? s.extraEffortAspects
            : DEFAULT_EXTRA_EFFORT_ASPECTS,
          mcpServers: Array.isArray(s.mcpServers) ? s.mcpServers : []
        })
      }
    }).catch(() => {})

    window.electron.dsh.getRuntimeInfo().then((info: DshRuntimeInfo) => {
      if (info) setRuntimeInfo(info)
    }).catch(() => {})

    requestAnimationFrame(() => inputRef.current?.focus())
  }, [open])

  useEffect(() => {
    if (!open) return

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onOpenChange(false)
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [open, onOpenChange])

  const handleInstallBundled = useCallback(async () => {
    setInstallingBundled(true)
    setInstallError(null)
    try {
      const res = await window.electron.dsh.installBundled()
      if (res.info) setRuntimeInfo(res.info)
      if (!res.success) {
        setInstallError(res.error || 'Could not install managed DSH runtime.')
      }
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : String(err))
    } finally {
      setInstallingBundled(false)
    }
  }, [])

  const handleSave = useCallback(async () => {
    await window.electron.store.set(STORE_KEY, nickname.trim())
    if (isElectron) {
      await window.electron.store.set('terminalOpacity', terminalOpacity)
    }
    await window.electron.dsh.setSettings({
      ...dshSettings,
      command: dshSettings.command.trim() || 'dsh'
    })
    setSaved(true)
    setTimeout(() => setSaved(false), 2000)
  }, [nickname, terminalOpacity, isElectron, dshSettings])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      handleSave()
    }
  }

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[8vh] bg-black/50 backdrop-blur-sm p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onOpenChange(false)
      }}
    >
      <div className="bg-popover border border-border rounded-xl shadow-2xl w-full max-w-lg overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-border">
          <div>
            <h2 className="text-sm font-semibold text-foreground">Settings</h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Customize appearance, DSH runtime, Advocatus Diaboli review, and MCP servers
            </p>
          </div>
          <button
            onClick={() => onOpenChange(false)}
            className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
            aria-label="Close settings"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content */}
        <div className="p-5 space-y-5 max-h-[72vh] overflow-y-auto thin-scrollbar">
          {/* Theme selector */}
          {onThemeChange && (
            <div>
              <label className="block text-xs font-medium text-foreground mb-2">
                Appearance
              </label>
              <div className="grid grid-cols-3 gap-2">
                {THEME_OPTIONS.map(({ value, label, Icon }) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => onThemeChange(value)}
                    className={cn(
                      'flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border transition-all',
                      theme === value
                        ? 'border-primary bg-primary/10 text-primary shadow-sm'
                        : 'border-border bg-background text-muted-foreground hover:text-foreground hover:bg-accent/60'
                    )}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Comment nickname */}
          <div>
            <label className="block text-xs font-medium text-foreground mb-1.5">
              Comment author name
            </label>
            <input
              ref={inputRef}
              type="text"
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={gitName || 'Anonymous'}
              className="w-full text-sm px-3 py-2 border border-border rounded-lg bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-ring/40 focus:border-ring transition-colors"
            />
            <p className="text-xs text-muted-foreground mt-1.5">
              {gitName
                ? `Leave empty to use git user.name (${gitName})`
                : 'Used as your display name in margin comments'}
            </p>
          </div>

          {/* Collaborator (DeepSeek Harness ACP) */}
          <div className="pt-4 border-t border-border space-y-3.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <ShieldCheck className="w-3.5 h-3.5 text-primary" />
              <span>Markus Collaborator (DeepSeek Harness)</span>
            </div>

            {/* DSH Runtime selector: Auto / System / Bundled */}
            <div className="space-y-2">
              <label className="block text-xs font-medium text-muted-foreground">
                DSH Runtime Source
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                {DSH_SOURCE_OPTIONS.map(opt => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setDshSettings(prev => ({ ...prev, dshSource: opt.value }))}
                    className={cn(
                      'px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-all',
                      dshSettings.dshSource === opt.value
                        ? 'border-primary bg-primary/10 text-primary shadow-sm'
                        : 'border-border bg-background text-muted-foreground hover:text-foreground hover:bg-accent/60'
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {runtimeInfo && (
                <div className="rounded-lg border border-border/70 bg-muted/25 px-3 py-2 text-[11px] space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">System DSH:</span>
                    {runtimeInfo.systemAvailable ? (
                      <span className="font-mono text-emerald-600 dark:text-emerald-400 truncate">
                        {runtimeInfo.systemVersion ? `v${runtimeInfo.systemVersion}` : 'Found'} ({runtimeInfo.systemPath})
                      </span>
                    ) : (
                      <span className="text-muted-foreground">Not installed</span>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">Bundled / Managed DSH:</span>
                    {runtimeInfo.bundledAvailable ? (
                      <span className="font-mono text-emerald-600 dark:text-emerald-400 truncate">
                        {runtimeInfo.bundledVersion ? `v${runtimeInfo.bundledVersion}` : 'Installed'} ({runtimeInfo.bundledKind})
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={handleInstallBundled}
                        disabled={installingBundled}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-primary/12 text-primary hover:bg-primary/20 font-medium disabled:opacity-50 transition-colors"
                      >
                        {installingBundled ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Download className="w-3 h-3" />
                        )}
                        <span>{installingBundled ? 'Installing...' : 'Install Managed DSH'}</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {installError && (
                <div className="text-[11px] text-destructive bg-destructive/10 border border-destructive/30 rounded-md px-2.5 py-1.5">
                  {installError}
                </div>
              )}
            </div>

            {dshSettings.dshSource !== 'bundled' && (
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  System DSH CLI command
                </label>
                <input
                  type="text"
                  value={dshSettings.command}
                  onChange={(e) => setDshSettings(prev => ({ ...prev, command: e.target.value }))}
                  placeholder="dsh"
                  className="w-full text-xs font-mono px-3 py-1.5 border border-border rounded-lg bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-ring/40"
                />
                <p className="text-[11px] text-muted-foreground mt-1">
                  Launched with <code className="font-mono">--profile acp</code> over stdio
                </p>
              </div>
            )}

            {/* Advocatus Diaboli (Hostile Clean-Context Reviewer) */}
            <label className="flex items-start gap-2.5 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={dshSettings.autoVerify}
                onChange={(e) => setDshSettings(prev => ({ ...prev, autoVerify: e.target.checked }))}
                className="mt-0.5 accent-primary"
              />
              <div>
                <div className="text-xs font-medium text-foreground">Advocatus Diaboli</div>
                <div className="text-[11px] text-muted-foreground">
                  After file edits, spawns a clean-context hostile reviewer scoped only to your changes until approved or Markus concludes no useful feedback remains
                </div>
              </div>
            </label>

            <div className="flex items-center justify-between pl-6">
              <label className="text-xs text-muted-foreground">Max review rounds</label>
              <ThemedSelect
                value={String(dshSettings.maxVerifyRounds)}
                onValueChange={(val) => setDshSettings(prev => ({ ...prev, maxVerifyRounds: Number(val) }))}
                ariaLabel="Max review rounds"
                triggerClassName="h-7 px-2.5 text-xs"
                options={[
                  { value: '2', label: '2 rounds' },
                  { value: '3', label: '3 rounds' },
                  { value: '4', label: '4 rounds' },
                  { value: '5', label: '5 rounds' }
                ]}
              />
            </div>

            <ExtraEffortSection
              aspects={dshSettings.extraEffortAspects}
              onChange={(extraEffortAspects) => setDshSettings(prev => ({ ...prev, extraEffortAspects }))}
            />

            <label className="flex items-start gap-2.5 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={dshSettings.autoApproveEdits}
                onChange={(e) => setDshSettings(prev => ({ ...prev, autoApproveEdits: e.target.checked }))}
                className="mt-0.5 accent-primary"
              />
              <div>
                <div className="text-xs font-medium text-foreground">Auto-approve workspace edits</div>
                <div className="text-[11px] text-muted-foreground">
                  Uncheck to review and approve each tool call manually in the Collaborator panel
                </div>
              </div>
            </label>
          </div>

          {/* MCP Servers mounted onto Markus Collaborator */}
          <McpServerSection
            servers={dshSettings.mcpServers}
            onChange={(mcpServers) => setDshSettings(prev => ({ ...prev, mcpServers }))}
          />

          {/* Terminal opacity (desktop only) */}
          {isElectron && (
            <div className="pt-4 border-t border-border">
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-medium text-foreground">
                  Dropdown terminal opacity
                </label>
                <span className="text-xs font-mono text-muted-foreground">
                  {terminalOpacity}%
                </span>
              </div>
              <input
                type="range"
                min={10}
                max={100}
                value={terminalOpacity}
                onChange={(e) => setTerminalOpacity(Number(e.target.value))}
                className="w-full accent-primary"
              />
              <p className="text-xs text-muted-foreground mt-1">
                Controls background opacity of the quake-style terminal
              </p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-5 py-3.5 bg-muted/40 border-t border-border">
          {saved && (
            <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400 mr-auto font-medium">
              <Check className="w-3.5 h-3.5" />
              Saved
            </span>
          )}
          <button
            onClick={() => onOpenChange(false)}
            className="text-xs font-medium px-3.5 py-1.5 rounded-lg border border-border bg-background hover:bg-accent transition-colors"
          >
            Close
          </button>
          <button
            onClick={handleSave}
            className="text-xs font-medium px-3.5 py-1.5 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 shadow-sm transition-colors"
          >
            Save
          </button>
        </div>
      </div>
    </div>
  )
}
