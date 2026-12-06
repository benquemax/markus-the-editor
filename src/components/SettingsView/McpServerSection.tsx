/**
 * McpServerSection Component
 *
 * Manages Model Context Protocol (MCP) servers mounted onto Markus Collaborator
 * sessions (`dsh --profile acp`). Supports:
 * - Adding, editing, toggling, and deleting `stdio` and `Streamable HTTP` servers
 * - Importing standard `{ "mcpServers": { ... } }` JSON snippets
 * - One-click discovery & import of existing servers from local DSH profiles
 */

import { useState } from 'react'
import { Server, Plus, Trash2, Pencil, Download, FileJson, Terminal, Globe, Check, X } from 'lucide-react'
import type { McpServerConfig } from '../../lib/dshTypes'
import { formatKeyValueLines, parseArgsString, parseKeyValueLines, parseMcpJsonConfig } from '../../lib/mcpJsonParser'
import { cn } from '../../lib/utils'

interface McpServerSectionProps {
  servers: McpServerConfig[]
  onChange: (servers: McpServerConfig[]) => void
}

interface EditorDraft {
  id: string | null
  name: string
  transport: 'stdio' | 'http'
  command: string
  argsText: string
  envText: string
  url: string
  headersText: string
  enabled: boolean
}

const EMPTY_DRAFT: EditorDraft = {
  id: null,
  name: '',
  transport: 'stdio',
  command: '',
  argsText: '',
  envText: '',
  url: '',
  headersText: '',
  enabled: true
}

const FIELD_CLASS =
  'w-full text-xs px-2.5 py-1.5 border border-border rounded-md bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-ring/40'

export function McpServerSection({ servers, onChange }: McpServerSectionProps) {
  const [draft, setDraft] = useState<EditorDraft | null>(null)
  const [showJsonImport, setShowJsonImport] = useState(false)
  const [jsonInput, setJsonInput] = useState('')
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null)
  const [discovering, setDiscovering] = useState(false)

  const openNewServer = () => {
    setShowJsonImport(false)
    setNotice(null)
    setDraft({ ...EMPTY_DRAFT })
  }

  const openEditServer = (server: McpServerConfig) => {
    setShowJsonImport(false)
    setNotice(null)
    setDraft({
      id: server.id,
      name: server.name,
      transport: server.transport,
      command: server.command || '',
      argsText: (server.args || []).join(' '),
      envText: formatKeyValueLines(server.env, '='),
      url: server.url || '',
      headersText: formatKeyValueLines(server.headers, ':'),
      enabled: server.enabled
    })
  }

  const handleSaveDraft = () => {
    if (!draft) return
    const name = draft.name.trim()
    if (!name) {
      setNotice({ kind: 'error', text: 'Server name is required.' })
      return
    }
    if (draft.transport === 'stdio' && !draft.command.trim()) {
      setNotice({ kind: 'error', text: 'Command path or executable name is required for stdio servers.' })
      return
    }
    if (draft.transport === 'http' && !/^https?:\/\//i.test(draft.url.trim())) {
      setNotice({ kind: 'error', text: 'A valid http:// or https:// URL is required for HTTP servers.' })
      return
    }

    const nextServer: McpServerConfig = {
      id: draft.id || `mcp-${name}-${Date.now()}`,
      name,
      enabled: draft.enabled,
      transport: draft.transport,
      ...(draft.transport === 'stdio'
        ? {
            command: draft.command.trim(),
            args: parseArgsString(draft.argsText),
            env: parseKeyValueLines(draft.envText, '=')
          }
        : {
            url: draft.url.trim(),
            headers: parseKeyValueLines(draft.headersText, ':')
          })
    }

    const exists = draft.id && servers.some(s => s.id === draft.id)
    const updated = exists
      ? servers.map(s => (s.id === draft.id ? nextServer : s))
      : [...servers, nextServer]

    onChange(updated)
    setDraft(null)
    setNotice(null)
  }

  const handleToggleEnabled = (id: string) => {
    onChange(servers.map(s => (s.id === id ? { ...s, enabled: !s.enabled } : s)))
  }

  const handleDelete = (id: string) => {
    onChange(servers.filter(s => s.id !== id))
  }

  const handleImportFromDsh = async () => {
    setDiscovering(true)
    setNotice(null)
    try {
      const discovered: McpServerConfig[] = await window.electron.dsh.discoverMcpServers()
      if (!discovered || discovered.length === 0) {
        setNotice({ kind: 'info', text: 'No MCP servers found in ~/.dsh profiles.' })
        return
      }
      const existingNames = new Set(servers.map(s => s.name.toLowerCase()))
      const toAdd = discovered.filter((d: McpServerConfig) => !existingNames.has(d.name.toLowerCase()))
      if (toAdd.length === 0) {
        setNotice({ kind: 'info', text: 'All discovered DSH MCP servers are already listed.' })
        return
      }
      onChange([...servers, ...toAdd])
      setNotice({
        kind: 'info',
        text: `Imported ${toAdd.length} server${toAdd.length === 1 ? '' : 's'} from DSH profile (enable the ones you want to mount).`
      })
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) })
    } finally {
      setDiscovering(false)
    }
  }

  const handleImportJson = () => {
    setNotice(null)
    try {
      const parsed = parseMcpJsonConfig(jsonInput)
      const existingNames = new Set(servers.map(s => s.name.toLowerCase()))
      const merged = [
        ...servers,
        ...parsed.filter(p => !existingNames.has(p.name.toLowerCase()))
      ]
      onChange(merged)
      setJsonInput('')
      setShowJsonImport(false)
      setNotice({ kind: 'info', text: `Imported ${parsed.length} MCP server${parsed.length === 1 ? '' : 's'} from JSON.` })
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Invalid JSON' })
    }
  }

  return (
    <div className="pt-4 border-t border-border space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <Server className="w-3.5 h-3.5 text-primary" />
          <span>MCP Servers</span>
          {servers.length > 0 && (
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
              {servers.filter(s => s.enabled).length}/{servers.length} active
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleImportFromDsh}
            disabled={discovering}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md border border-border bg-background hover:bg-accent text-foreground disabled:opacity-50 transition-colors"
            title="Discover and import MCP servers configured in ~/.dsh profiles"
          >
            <Download className="w-3 h-3" />
            <span>{discovering ? 'Scanning...' : 'Import DSH'}</span>
          </button>
          <button
            type="button"
            onClick={() => { setDraft(null); setShowJsonImport(v => !v); setNotice(null) }}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md border border-border bg-background hover:bg-accent text-foreground transition-colors"
            title="Import standard mcp.json configuration"
          >
            <FileJson className="w-3 h-3" />
            <span>JSON</span>
          </button>
          <button
            type="button"
            onClick={openNewServer}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md bg-primary/12 text-primary hover:bg-primary/20 transition-colors"
          >
            <Plus className="w-3 h-3" />
            <span>Add</span>
          </button>
        </div>
      </div>

      <p className="text-[11px] text-muted-foreground leading-relaxed">
        Enabled MCP servers are mounted onto Markus Collaborator sessions via DSH ACP (<code className="font-mono">stdio</code> or Streamable HTTP). Click <strong>Save</strong> to apply changes.
      </p>

      {notice && (
        <div
          className={cn(
            'text-[11px] px-2.5 py-1.5 rounded-md border',
            notice.kind === 'error'
              ? 'border-destructive/30 bg-destructive/10 text-destructive'
              : 'border-primary/30 bg-primary/8 text-foreground'
          )}
        >
          {notice.text}
        </div>
      )}

      {/* Server List */}
      {servers.length === 0 && !draft && !showJsonImport ? (
        <div className="rounded-lg border border-dashed border-border/80 p-3 text-center text-[11px] text-muted-foreground">
          No MCP servers configured yet. Click <strong>Import DSH</strong> to pull servers from your DSH profile (e.g. <code className="font-mono">brainpick</code>), or click <strong>Add</strong>.
        </div>
      ) : (
        <div className="space-y-1.5">
          {servers.map(server => (
            <div
              key={server.id}
              className="flex items-center gap-2 px-2.5 py-2 rounded-lg border border-border/80 bg-background/70"
            >
              <input
                type="checkbox"
                checked={server.enabled}
                onChange={() => handleToggleEnabled(server.id)}
                aria-label={`Enable ${server.name}`}
                className="accent-primary flex-shrink-0"
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-medium text-foreground truncate">{server.name}</span>
                  <span className="inline-flex items-center gap-0.5 text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-muted text-muted-foreground font-mono flex-shrink-0">
                    {server.transport === 'stdio' ? <Terminal className="w-2.5 h-2.5" /> : <Globe className="w-2.5 h-2.5" />}
                    {server.transport}
                  </span>
                </div>
                <div className="text-[11px] font-mono text-muted-foreground truncate mt-0.5">
                  {server.transport === 'stdio'
                    ? `${server.command || ''} ${(server.args || []).join(' ')}`.trim()
                    : server.url || ''}
                </div>
              </div>
              <button
                type="button"
                onClick={() => openEditServer(server)}
                className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
                title={`Edit ${server.name}`}
                aria-label={`Edit ${server.name}`}
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => handleDelete(server.id)}
                className="p-1 rounded-md text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                title={`Remove ${server.name}`}
                aria-label={`Remove ${server.name}`}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Import mcp.json box */}
      {showJsonImport && (
        <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-2">
          <div className="text-xs font-medium text-foreground">Paste MCP JSON</div>
          <textarea
            rows={5}
            value={jsonInput}
            onChange={e => setJsonInput(e.target.value)}
            placeholder={'{\n  "mcpServers": {\n    "brainpick": { "command": "brainpick", "args": ["mcp"] }\n  }\n}'}
            className="w-full text-[11px] font-mono p-2 rounded-md border border-border bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-ring/40"
          />
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => { setShowJsonImport(false); setNotice(null) }}
              className="px-2.5 py-1 text-[11px] rounded-md border border-border bg-background hover:bg-accent"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleImportJson}
              className="px-2.5 py-1 text-[11px] font-medium rounded-md bg-primary text-primary-foreground hover:bg-primary/90"
            >
              Import Servers
            </button>
          </div>
        </div>
      )}

      {/* Inline Add / Edit Form */}
      {draft && (
        <div className="rounded-lg border border-primary/40 bg-muted/30 p-3 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-foreground">
              {draft.id ? `Edit "${draft.name}"` : 'New MCP Server'}
            </span>
            <div className="inline-flex rounded-md border border-border overflow-hidden text-[11px]">
              <button
                type="button"
                onClick={() => setDraft({ ...draft, transport: 'stdio' })}
                className={cn(
                  'px-2 py-0.5 transition-colors',
                  draft.transport === 'stdio' ? 'bg-primary text-primary-foreground font-medium' : 'bg-background text-muted-foreground hover:text-foreground'
                )}
              >
                stdio
              </button>
              <button
                type="button"
                onClick={() => setDraft({ ...draft, transport: 'http' })}
                className={cn(
                  'px-2 py-0.5 transition-colors',
                  draft.transport === 'http' ? 'bg-primary text-primary-foreground font-medium' : 'bg-background text-muted-foreground hover:text-foreground'
                )}
              >
                HTTP
              </button>
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-muted-foreground mb-1">Server Name</label>
            <input
              type="text"
              value={draft.name}
              onChange={e => setDraft({ ...draft, name: e.target.value })}
              placeholder="e.g. brainpick, github, web-search"
              className={cn(FIELD_CLASS, 'font-mono')}
            />
          </div>

          {draft.transport === 'stdio' ? (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-muted-foreground mb-1">Command</label>
                  <input
                    type="text"
                    value={draft.command}
                    onChange={e => setDraft({ ...draft, command: e.target.value })}
                    placeholder="/home/lab/.local/bin/brainpick"
                    className={cn(FIELD_CLASS, 'font-mono')}
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-muted-foreground mb-1">Arguments</label>
                  <input
                    type="text"
                    value={draft.argsText}
                    onChange={e => setDraft({ ...draft, argsText: e.target.value })}
                    placeholder="mcp"
                    className={cn(FIELD_CLASS, 'font-mono')}
                  />
                </div>
              </div>
              <div>
                <label className="block text-[11px] text-muted-foreground mb-1">Environment Variables (optional, KEY=VALUE per line)</label>
                <textarea
                  rows={2}
                  value={draft.envText}
                  onChange={e => setDraft({ ...draft, envText: e.target.value })}
                  placeholder="API_KEY=..."
                  className={cn(FIELD_CLASS, 'font-mono')}
                />
              </div>
            </>
          ) : (
            <>
              <div>
                <label className="block text-[11px] text-muted-foreground mb-1">Streamable HTTP URL</label>
                <input
                  type="text"
                  value={draft.url}
                  onChange={e => setDraft({ ...draft, url: e.target.value })}
                  placeholder="http://localhost:3000/mcp"
                  className={cn(FIELD_CLASS, 'font-mono')}
                />
              </div>
              <div>
                <label className="block text-[11px] text-muted-foreground mb-1">HTTP Headers (optional, Name: Value per line)</label>
                <textarea
                  rows={2}
                  value={draft.headersText}
                  onChange={e => setDraft({ ...draft, headersText: e.target.value })}
                  placeholder="Authorization: Bearer ..."
                  className={cn(FIELD_CLASS, 'font-mono')}
                />
              </div>
            </>
          )}

          <div className="flex items-center justify-end gap-1.5 pt-1">
            <button
              type="button"
              onClick={() => { setDraft(null); setNotice(null) }}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] rounded-md border border-border bg-background hover:bg-accent"
            >
              <X className="w-3 h-3" />
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSaveDraft}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md bg-primary text-primary-foreground hover:bg-primary/90"
            >
              <Check className="w-3 h-3" />
              {draft.id ? 'Update Server' : 'Add Server'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
