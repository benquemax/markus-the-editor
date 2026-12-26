/**
 * RemoteFolderDialog Component
 *
 * Modal dialog for adding a Remote SSH Workspace folder (e.g.
 * `lab@ferocitee:~/Git/markus-the-writer` or `ssh://host:2222/path`).
 * Discovers host aliases from `~/.ssh/config` for quick selection, verifies
 * SSH connectivity and directory existence, and detects Git repositories.
 */

import { useState, useEffect, useRef } from 'react'
import { Server, X, Loader2, AlertCircle, FolderGit2 } from 'lucide-react'
import { parseSshQuickSpec } from '../../lib/remotePath'
import { cn } from '../../lib/utils'

interface SshHostItem {
  alias: string
  hostName?: string
  user?: string
  port?: number
}

interface RemoteFolderDialogProps {
  isOpen: boolean
  onClose: () => void
  onConnected: (result: { path: string; isGitRepo: boolean; gitRoot?: string | null }) => void
}

export function RemoteFolderDialog({ isOpen, onClose, onConnected }: RemoteFolderDialogProps) {
  const [spec, setSpec] = useState('')
  const [port, setPort] = useState('')
  const [hosts, setHosts] = useState<SshHostItem[]>([])
  const [isConnecting, setIsConnecting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!isOpen) return
    setError(null)
    requestAnimationFrame(() => inputRef.current?.focus())

    window.electron.ssh
      ?.listHosts()
      .then((res: { success: boolean; hosts: SshHostItem[] }) => {
        if (res.success && Array.isArray(res.hosts)) {
          setHosts(res.hosts)
        }
      })
      .catch(() => {
        setHosts([])
      })
  }, [isOpen])

  const handleClose = () => {
    if (!isConnecting) onClose()
  }

  useEffect(() => {
    if (!isOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isConnecting) {
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isOpen, isConnecting, onClose])

  if (!isOpen) return null

  const handleSelectHost = (item: SshHostItem) => {
    const prefix = item.user ? `${item.user}@${item.alias}` : item.alias
    setSpec(`${prefix}:~/`)
    if (item.port) {
      setPort(String(item.port))
    } else {
      setPort('')
    }
    setError(null)
    requestAnimationFrame(() => {
      const el = inputRef.current
      if (el) {
        el.focus()
        el.setSelectionRange(el.value.length, el.value.length)
      }
    })
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = spec.trim()
    if (!trimmed) {
      setError('Enter an SSH target and folder path (e.g. lab@ferocitee:~/Git/repo)')
      return
    }

    const parsed = parseSshQuickSpec(trimmed)
    if (!parsed) {
      setError('Invalid SSH format. Use user@host:~/path or ssh://user@host/path')
      return
    }

    let parsedPort: number | undefined = parsed.port
    if (port.trim()) {
      const num = Number(port.trim())
      if (!Number.isInteger(num) || num < 1 || num > 65535) {
        setError('Port must be a number between 1 and 65535')
        return
      }
      parsedPort = num
    }

    setIsConnecting(true)
    setError(null)
    try {
      const result = await window.electron.ssh.connectFolder({
        spec: trimmed,
        port: parsedPort
      })
      if (!result.success || !result.path) {
        setError(result.error || 'Could not connect to remote folder')
        return
      }
      onConnected({
        path: result.path,
        isGitRepo: Boolean(result.isGitRepo),
        gitRoot: result.gitRoot
      })
      setSpec('')
      setPort('')
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setIsConnecting(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-[2px] p-4"
      onClick={handleClose}
    >
      <div
        className="w-full max-w-md rounded-xl border border-border bg-card text-foreground shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-muted/40">
          <div className="flex items-center gap-2">
            <Server className="w-4 h-4 text-blue-500 dark:text-blue-400" />
            <h2 className="text-sm font-semibold">Add Remote Folder (SSH)</h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={isConnecting}
            className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent disabled:opacity-40 transition-colors"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-3.5">
          <div>
            <label className="block text-xs font-medium text-foreground mb-1">
              SSH Host &amp; Remote Path
            </label>
            <input
              ref={inputRef}
              type="text"
              value={spec}
              onChange={(e) => {
                const nextSpec = e.target.value
                setSpec(nextSpec)
                if (parseSshQuickSpec(nextSpec)?.port !== undefined) {
                  setPort('')
                }
                setError(null)
              }}
              placeholder="lab@ferocitee:~/Git/markus-the-writer"
              disabled={isConnecting}
              className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-border bg-background text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-ring/40 disabled:opacity-50"
            />
            <p className="text-[11px] text-muted-foreground mt-1">
              Uses your local <code className="font-mono">~/.ssh/config</code> and <code className="font-mono">ssh-agent</code>. Works with both Git repositories and regular directories.
            </p>
          </div>

          {hosts.length > 0 && (
            <div>
              <div className="text-[11px] font-medium text-muted-foreground mb-1.5">
                Hosts from ~/.ssh/config
              </div>
              <div className="flex flex-wrap gap-1.5 max-h-24 overflow-auto">
                {hosts.map((item) => (
                  <button
                    key={item.alias}
                    type="button"
                    onClick={() => handleSelectHost(item)}
                    disabled={isConnecting}
                    className={cn(
                      'inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-mono',
                      'border border-border/80 bg-muted/40 hover:bg-accent text-foreground transition-colors'
                    )}
                    title={item.hostName ? `${item.user ? `${item.user}@` : ''}${item.hostName}` : item.alias}
                  >
                    <Server className="w-2.5 h-2.5 text-blue-500 dark:text-blue-400" />
                    <span>{item.alias}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="flex items-center justify-between gap-3">
            <label className="text-xs text-muted-foreground">
              Custom SSH port (optional)
            </label>
            <input
              type="text"
              inputMode="numeric"
              value={port}
              onChange={(e) => setPort(e.target.value)}
              placeholder="22"
              disabled={isConnecting}
              className="w-24 px-2.5 py-1 text-xs font-mono rounded-md border border-border bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-ring/40"
            />
          </div>

          <div className="flex items-start gap-2 px-2.5 py-2 rounded-lg bg-muted/40 border border-border/60 text-[11px] text-muted-foreground">
            <FolderGit2 className="w-3.5 h-3.5 mt-0.5 text-primary flex-shrink-0" />
            <span>
              Remote Git status, editable HEAD diffs, Quake terminal SSH shell, and remote DSH Collaborator connect automatically.
            </span>
          </div>

          {error && (
            <div className="flex items-start gap-2 px-2.5 py-2 rounded-lg border border-destructive/30 bg-destructive/10 text-xs text-destructive">
              <AlertCircle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
              <span className="break-words">{error}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={isConnecting}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-border bg-background hover:bg-accent transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isConnecting || !spec.trim()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50 transition-colors"
            >
              {isConnecting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Connecting...</span>
                </>
              ) : (
                <>
                  <Server className="w-3.5 h-3.5" />
                  <span>Connect Folder</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
