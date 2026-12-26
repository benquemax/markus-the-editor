/**
 * Unit tests for renderer Remote SSH URI helpers (`src/lib/remotePath.ts`).
 */

import { describe, it, expect } from 'vitest'
import {
  isRemotePath,
  parseRemoteUri,
  getPathDisplayName,
  getParentWorkspacePath,
  isPathInsideFolder,
  findEnclosingFolder,
  joinWorkspacePath,
  resolvePathAgainstWorkspace,
  parseSshQuickSpec
} from './remotePath'

describe('renderer remotePath helpers', () => {
  it('detects and parses ssh:// URIs for display', () => {
    expect(isRemotePath('ssh://lab@ferocitee/home/lab/Git/markus-the-writer')).toBe(true)
    expect(isRemotePath('/home/lab/Git/markus-the-writer')).toBe(false)

    expect(parseRemoteUri('ssh://lab@ferocitee:2222/home/lab/Git/markus-the-writer')).toEqual({
      authority: 'lab@ferocitee:2222',
      hostLabel: 'lab@ferocitee:2222',
      remotePath: '/home/lab/Git/markus-the-writer',
      name: 'markus-the-writer'
    })
    expect(getPathDisplayName('ssh://lab@ferocitee/home/lab/Git/repo')).toBe('repo')
    expect(getPathDisplayName('/home/lab/local-repo')).toBe('local-repo')
  })

  it('joins workspace paths and resolves remote DSH reported paths back to ssh:// URIs', () => {
    const ws = 'ssh://lab@ferocitee/home/lab/Git/repo'
    expect(joinWorkspacePath(ws, 'notes.md')).toBe('ssh://lab@ferocitee/home/lab/Git/repo/notes.md')
    expect(resolvePathAgainstWorkspace('docs/guide.md', ws)).toBe(
      'ssh://lab@ferocitee/home/lab/Git/repo/docs/guide.md'
    )
    expect(resolvePathAgainstWorkspace('/home/lab/Git/repo/README.md', ws)).toBe(
      'ssh://lab@ferocitee/home/lab/Git/repo/README.md'
    )
    expect(resolvePathAgainstWorkspace('docs/../README.md', ws)).toBe(
      'ssh://lab@ferocitee/home/lab/Git/repo/README.md'
    )
    expect(resolvePathAgainstWorkspace('docs/guide.md', '/local/repo')).toBe('docs/guide.md')
  })

  it('computes parent paths and boundary-safe enclosing folders for local and ssh:// URIs', () => {
    expect(getParentWorkspacePath('ssh://lab@ferocitee/home/lab/file.md')).toBe('ssh://lab@ferocitee/home/lab')
    expect(getParentWorkspacePath('ssh://lab@ferocitee/file.md')).toBe('ssh://lab@ferocitee/')
    expect(getParentWorkspacePath('ssh://lab@ferocitee/')).toBeNull()
    expect(getParentWorkspacePath('/home/lab/file.md')).toBe('/home/lab')

    expect(isPathInsideFolder('/repo-2/file.md', '/repo')).toBe(false)
    expect(isPathInsideFolder('/repo/file.md', '/repo')).toBe(true)
    expect(isPathInsideFolder('ssh://lab@host/file.md', 'ssh://lab@host/')).toBe(true)
    expect(
      findEnclosingFolder('ssh://lab@host/home/lab/repo/sub/a.md', [
        'ssh://lab@host/home/lab',
        'ssh://lab@host/home/lab/repo'
      ])
    ).toBe('ssh://lab@host/home/lab/repo')
  })

  it('parses flexible user SSH specs including IPv6 and rejects unsafe inputs', () => {
    expect(parseSshQuickSpec('lab@ferocitee:~/Git/markus-the-writer')).toEqual({
      user: 'lab',
      host: 'ferocitee',
      port: undefined,
      path: '~/Git/markus-the-writer'
    })
    expect(parseSshQuickSpec('lab@[::1]:~/repo')).toEqual({
      user: 'lab',
      host: '[::1]',
      port: undefined,
      path: '~/repo'
    })
    expect(parseSshQuickSpec('ssh://ferocitee:2200/srv/docs')).toEqual({
      user: undefined,
      host: 'ferocitee',
      port: 2200,
      path: '/srv/docs'
    })
    expect(parseSshQuickSpec('-oProxyCommand=id:/tmp')).toBeNull()
    expect(parseSshQuickSpec('lab@ferocitee:99999:/tmp')).toBeNull()
  })
})
