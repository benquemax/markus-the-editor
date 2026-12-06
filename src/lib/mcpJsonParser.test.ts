/**
 * Unit tests for MCP JSON Config Parser (`mcpJsonParser.ts`).
 */

import { describe, it, expect } from 'vitest'
import { formatKeyValueLines, parseArgsString, parseKeyValueLines, parseMcpJsonConfig } from './mcpJsonParser'

describe('mcpJsonParser', () => {
  it('parses standard mcpServers JSON for both stdio and HTTP entries', () => {
    const json = JSON.stringify({
      mcpServers: {
        brainpick: {
          command: '/home/lab/.local/bin/brainpick',
          args: ['mcp'],
          env: { LOG_LEVEL: 'info' }
        },
        search: {
          url: 'http://stabilitee:4109/mcp',
          headers: { 'X-Source': 'markus' }
        }
      }
    })

    const servers = parseMcpJsonConfig(json)
    expect(servers).toHaveLength(2)
    expect(servers[0]).toMatchObject({
      name: 'brainpick',
      transport: 'stdio',
      command: '/home/lab/.local/bin/brainpick',
      args: ['mcp'],
      env: [{ name: 'LOG_LEVEL', value: 'info' }],
      enabled: true
    })
    expect(servers[1]).toMatchObject({
      name: 'search',
      transport: 'http',
      url: 'http://stabilitee:4109/mcp',
      headers: [{ name: 'X-Source', value: 'markus' }],
      enabled: true
    })
  })

  it('parses quoted argument strings and key/value lines', () => {
    expect(parseArgsString('mcp --root "/my docs/brain" --verbose')).toEqual([
      'mcp',
      '--root',
      '/my docs/brain',
      '--verbose'
    ])

    const env = parseKeyValueLines('FOO=bar\nTOKEN=abc=123', '=')
    expect(env).toEqual([
      { name: 'FOO', value: 'bar' },
      { name: 'TOKEN', value: 'abc=123' }
    ])
    expect(formatKeyValueLines(env, '=')).toBe('FOO=bar\nTOKEN=abc=123')
  })
})
