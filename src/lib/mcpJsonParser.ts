/**
 * MCP JSON Config Parser (`mcp.json`)
 *
 * Pure client-side parser for standard `{ "mcpServers": { ... } }` snippets
 * (compatible with Claude Desktop, Cursor, VS Code, and Antigravity configs),
 * plus key-value helpers for editing env/header text fields in Settings.
 */

import type { McpKeyValue, McpServerConfig } from './dshTypes'

function recordToKeyValues(rec: unknown): McpKeyValue[] {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return []
  return Object.entries(rec as Record<string, unknown>)
    .filter(([k]) => k.trim().length > 0)
    .map(([name, value]) => ({ name: name.trim(), value: String(value ?? '') }))
}

/**
 * Parses a JSON string containing either `{ "mcpServers": { ... } }` or a
 * direct map `{ "brainpick": { "command": "...", "args": ["mcp"] } }` into
 * Markus `McpServerConfig[]`.
 */
export function parseMcpJsonConfig(rawJson: string): McpServerConfig[] {
  const parsed = JSON.parse(rawJson) as Record<string, unknown>
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Expected a JSON object containing an "mcpServers" map.')
  }

  const map =
    parsed.mcpServers && typeof parsed.mcpServers === 'object' && !Array.isArray(parsed.mcpServers)
      ? (parsed.mcpServers as Record<string, unknown>)
      : parsed

  const results: McpServerConfig[] = []
  for (const [name, entry] of Object.entries(map)) {
    const cleanName = name.trim()
    if (!cleanName || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const cfg = entry as Record<string, unknown>

    const url = typeof cfg.url === 'string' ? cfg.url.trim()
      : typeof cfg.serverUrl === 'string' ? cfg.serverUrl.trim()
      : ''
    const command = typeof cfg.command === 'string' ? cfg.command.trim() : ''

    if (url && !command) {
      results.push({
        id: `mcp-${cleanName}-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        name: cleanName,
        enabled: cfg.disabled === true ? false : true,
        transport: 'http',
        url,
        headers: recordToKeyValues(cfg.headers)
      })
    } else if (command) {
      const args = Array.isArray(cfg.args) ? cfg.args.map(a => String(a)) : []
      results.push({
        id: `mcp-${cleanName}-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        name: cleanName,
        enabled: cfg.disabled === true ? false : true,
        transport: 'stdio',
        command,
        args,
        env: recordToKeyValues(cfg.env)
      })
    }
  }

  if (results.length === 0) {
    throw new Error('No valid stdio or HTTP MCP servers found in JSON.')
  }
  return results
}

/**
 * Splits a shell-like argument string (`mcp --root "/path with spaces"`) into an array.
 */
export function parseArgsString(raw: string): string[] {
  const args: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (quote) {
      if (ch === quote) {
        quote = null
      } else {
        current += ch
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        args.push(current)
        current = ''
      }
    } else {
      current += ch
    }
  }
  if (current.length > 0) args.push(current)
  return args
}

/**
 * Parses `KEY=VALUE` (or `Header: Value` when separator is `:`) lines into McpKeyValue[].
 */
export function parseKeyValueLines(raw: string, separator: '=' | ':'): McpKeyValue[] {
  return raw
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      const idx = line.indexOf(separator)
      if (idx <= 0) return null
      return {
        name: line.slice(0, idx).trim(),
        value: line.slice(idx + 1).trim()
      }
    })
    .filter((entry): entry is McpKeyValue => entry !== null && entry.name.length > 0)
}

export function formatKeyValueLines(entries: McpKeyValue[] = [], separator: '=' | ':'): string {
  const joiner = separator === ':' ? ': ' : '='
  return entries.map(e => `${e.name}${joiner}${e.value}`).join('\n')
}
