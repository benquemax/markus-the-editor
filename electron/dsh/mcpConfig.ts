/**
 * MCP Server Configuration & Discovery Helpers for DeepSeek Harness (DSH) ACP
 *
 * Translates Markus's user-configured `McpServerConfig[]` into the exact wire
 * format validated by `@deepseek-ai/dsh-acp`'s `session/new` (`mcpServers`):
 * - stdio servers: `{ name, command (absolute path), args, env }` (no `type` key)
 * - HTTP servers:  `{ type: 'http', name, url, headers }`
 *
 * Also supports safely discovering existing non-secret `@deepseek-ai/dsh-mcp-client`
 * servers (such as `brainpick` or `web-search`) from the user's DSH profile YAML
 * without ever evaluating `!!js` expressions or reading credential files.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'
import type { McpKeyValue, McpServerConfig } from './types'

export type AcpMcpServerWire =
  | {
      name: string
      command: string
      args: string[]
      env: McpKeyValue[]
    }
  | {
      type: 'http'
      name: string
      url: string
      headers: McpKeyValue[]
    }

/**
 * Resolves a command name (e.g. `brainpick`, `npx`, `~/bin/tool`) to an
 * absolute executable path, as required by `@deepseek-ai/dsh-acp`.
 */
export function resolveExecutablePath(rawCommand: string): string {
  const trimmed = rawCommand.trim()
  if (!trimmed) return ''

  // Expand leading ~/
  const expanded = trimmed.startsWith('~/')
    ? path.join(os.homedir(), trimmed.slice(2))
    : trimmed

  if (path.isAbsolute(expanded)) {
    return expanded
  }

  // Search PATH plus common user-local directories (~/.local/bin, /usr/local/bin, /usr/bin)
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean)
  const extraDirs = [
    path.join(os.homedir(), '.local', 'bin'),
    path.join(os.homedir(), 'bin'),
    '/usr/local/bin',
    '/usr/bin'
  ]
  const seen = new Set<string>()
  for (const dir of [...pathDirs, ...extraDirs]) {
    if (seen.has(dir)) continue
    seen.add(dir)
    const candidate = path.join(dir, expanded)
    try {
      fs.accessSync(candidate, fs.constants.X_OK)
      return candidate
    } catch {
      // Keep searching
    }
  }

  return expanded
}

/**
 * Converts enabled Markus MCP server definitions into `@deepseek-ai/dsh-acp`
 * `session/new` `mcpServers` wire declarations.
 */
export function toAcpMcpServers(servers: McpServerConfig[] = []): AcpMcpServerWire[] {
  const wire: AcpMcpServerWire[] = []

  for (const server of servers) {
    if (!server.enabled) continue
    const name = server.name.trim()
    if (!name) continue

    if (server.transport === 'http') {
      const url = (server.url || '').trim()
      if (!url) continue
      const headers = (server.headers || [])
        .map(h => ({ name: h.name.trim(), value: h.value }))
        .filter(h => h.name.length > 0)
      wire.push({
        type: 'http',
        name,
        url,
        headers
      })
    } else {
      const resolvedCmd = resolveExecutablePath(server.command || '')
      if (!resolvedCmd) continue
      const args = (server.args || []).map(a => String(a))
      const env = (server.env || [])
        .map(e => ({ name: e.name.trim(), value: e.value }))
        .filter(e => e.name.length > 0)
      wire.push({
        name,
        command: resolvedCmd,
        args,
        env
      })
    }
  }

  return wire
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

function parseInlineYamlStringList(raw: string): string[] {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return []
  const inner = trimmed.slice(1, -1).trim()
  if (!inner) return []
  return inner
    .split(',')
    .map(part => unquoteYamlScalar(part))
    .filter(Boolean)
}

/**
 * Safely parses non-secret `@deepseek-ai/dsh-mcp-client` blocks from a DSH
 * profile YAML string (without ever evaluating `!!js` tags).
 */
export function parseDshProfileMcpYaml(rawYaml: string): McpServerConfig[] {
  const lines = rawYaml.split('\n')
  const discovered: McpServerConfig[] = []
  const seenNames = new Set<string>()

  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes('@deepseek-ai/dsh-mcp-client')) continue

    // Scan forward until the next `- id:` or top-level `- ` entry
    let serverName = ''
    let transport: 'stdio' | 'http' | null = null
    let command = ''
    let args: string[] = []
    let url = ''
    let inArgsList = false
    let argsIndent = -1

    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j]
      if (/^- /.test(line) || /^\s*- id:/.test(line)) break
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      // Skip any !!js dynamic secret expression lines safely
      if (trimmed.includes('!!js')) {
        inArgsList = false
        continue
      }

      const indent = line.search(/\S/)
      if (inArgsList) {
        if (indent > argsIndent && trimmed.startsWith('- ')) {
          const item = unquoteYamlScalar(trimmed.slice(2))
          if (item) args.push(item)
          continue
        } else {
          inArgsList = false
        }
      }

      const kv = trimmed.match(/^([A-Za-z0-9_]+):\s*(.*)$/)
      if (!kv) continue
      const [, key, val] = kv

      if (key === 'serverName') {
        serverName = unquoteYamlScalar(val)
      } else if (key === 'transport') {
        const t = unquoteYamlScalar(val).toLowerCase()
        if (t === 'stdio') transport = 'stdio'
        else if (t === 'streamable-http' || t === 'http') transport = 'http'
      } else if (key === 'command') {
        command = unquoteYamlScalar(val)
      } else if (key === 'url') {
        url = unquoteYamlScalar(val)
      } else if (key === 'args') {
        if (val.trim().startsWith('[')) {
          args = parseInlineYamlStringList(val)
        } else if (!val.trim()) {
          inArgsList = true
          argsIndent = indent
        }
      }
    }

    if (!serverName || !transport || seenNames.has(serverName)) continue
    if (transport === 'stdio' && !command) continue
    if (transport === 'http' && !url) continue

    seenNames.add(serverName)
    discovered.push({
      id: `dsh-${serverName}`,
      name: serverName,
      enabled: false,
      transport,
      ...(transport === 'stdio' ? { command, args, env: [] } : { url, headers: [] })
    })
  }

  return discovered
}

/**
 * Discovers existing MCP server definitions configured in the user's local
 * DSH profiles (`~/.dsh/profiles/{web,headless,acp}/cordis.*.yml`).
 */
export function discoverDshProfileMcpServers(): McpServerConfig[] {
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const candidates = [
    path.join(dshHome, 'profiles', 'web', 'cordis.managed.yml'),
    path.join(dshHome, 'profiles', 'web', 'cordis.local.yml'),
    path.join(dshHome, 'profiles', 'headless', 'cordis.patch.yml'),
    path.join(dshHome, 'profiles', 'acp', 'cordis.patch.yml')
  ]

  const merged: McpServerConfig[] = []
  const seen = new Set<string>()

  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue
      const raw = fs.readFileSync(filePath, 'utf-8')
      for (const srv of parseDshProfileMcpYaml(raw)) {
        if (!seen.has(srv.name)) {
          seen.add(srv.name)
          merged.push(srv)
        }
      }
    } catch {
      // Ignore unreadable profile files
    }
  }

  return merged
}
