/**
 * Unit tests for DSH ACP MCP Configuration & Profile Discovery (`mcpConfig.ts`).
 */

import { describe, it, expect } from 'vitest'
import { parseDshProfileMcpYaml, toAcpMcpServers } from './mcpConfig'
import type { McpServerConfig } from './types'

describe('mcpConfig', () => {
  it('converts enabled stdio and HTTP servers to exact DSH ACP wire format', () => {
    const servers: McpServerConfig[] = [
      {
        id: '1',
        name: 'brainpick',
        enabled: true,
        transport: 'stdio',
        command: '/usr/bin/env',
        args: ['brainpick', 'mcp'],
        env: [{ name: 'BRAIN_MODE', value: 'read' }]
      },
      {
        id: '2',
        name: 'disabled-one',
        enabled: false,
        transport: 'stdio',
        command: '/usr/bin/true',
        args: []
      },
      {
        id: '3',
        name: 'web-search',
        enabled: true,
        transport: 'http',
        url: 'http://stabilitee:4109/mcp',
        headers: [{ name: 'X-Client', value: 'markus' }]
      }
    ]

    const wire = toAcpMcpServers(servers)
    expect(wire).toEqual([
      {
        name: 'brainpick',
        command: '/usr/bin/env',
        args: ['brainpick', 'mcp'],
        env: [{ name: 'BRAIN_MODE', value: 'read' }]
      },
      {
        type: 'http',
        name: 'web-search',
        url: 'http://stabilitee:4109/mcp',
        headers: [{ name: 'X-Client', value: 'markus' }]
      }
    ])
    // Ensure stdio entry strictly omits `type` (required by @deepseek-ai/dsh-acp)
    expect('type' in wire[0]).toBe(false)
  })

  it('safely discovers stdio and streamable-http MCP entries from DSH YAML while skipping !!js lines', () => {
    const yaml = `
- insert:
    - id: mcp-web-search
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: web-search
        transport: streamable-http
        url: http://stabilitee:4109/mcp
- insert:
    - id: mcp-secret-server
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: asr-dictionary
        transport: streamable-http
        url: http://stabilitee:4120/mcp
        headers:
          Authorization: !!js '\`Bearer \${process.env.TOKEN}\`'
- insert:
    - id: mcp-brainpick
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: brainpick
        transport: stdio
        command: /home/lab/.local/bin/brainpick
        args: ['mcp']
        failOnStartupError: false
`
    const discovered = parseDshProfileMcpYaml(yaml)
    expect(discovered).toHaveLength(3)
    expect(discovered[0]).toMatchObject({
      name: 'web-search',
      transport: 'http',
      url: 'http://stabilitee:4109/mcp',
      enabled: false
    })
    expect(discovered[2]).toMatchObject({
      name: 'brainpick',
      transport: 'stdio',
      command: '/home/lab/.local/bin/brainpick',
      args: ['mcp'],
      enabled: false
    })
  })
})
