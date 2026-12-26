/**
 * Unit tests for Remote SSH path parsing, normalization, validation, and
 * shell-injection-safe quoting (`electron/ssh/remotePath.ts`).
 */

import { describe, it, expect } from 'vitest'
import {
  isRemotePath,
  parseRemotePath,
  formatRemotePath,
  joinRemotePath,
  dirnameRemotePath,
  basenameRemotePath,
  relativeRemotePath,
  parseSshConnectInput,
  shellQuote,
  shellQuoteRemotePath,
  isValidSshHost,
  isValidSshUser,
  isValidSshPort
} from './remotePath'

describe('remotePath utilities', () => {
  it('parses canonical ssh:// URIs with user, host, port, and normalized paths', () => {
    expect(isRemotePath('ssh://lab@ferocitee/home/lab/Git/repo')).toBe(true)
    expect(isRemotePath('/home/lab/Git/repo')).toBe(false)

    expect(parseRemotePath('ssh://lab@ferocitee/home/lab/Git/markus-the-writer/')).toEqual({
      authority: 'lab@ferocitee',
      target: 'lab@ferocitee',
      user: 'lab',
      host: 'ferocitee',
      port: undefined,
      remotePath: '/home/lab/Git/markus-the-writer'
    })

    expect(parseRemotePath('ssh://lab@ferocitee:2222/home/lab/../lab/repo')).toEqual({
      authority: 'lab@ferocitee:2222',
      target: 'lab@ferocitee',
      user: 'lab',
      host: 'ferocitee',
      port: 2222,
      remotePath: '/home/lab/repo'
    })

    expect(parseRemotePath('ssh://ferocitee/srv/docs')).toEqual({
      authority: 'ferocitee',
      target: 'ferocitee',
      user: undefined,
      host: 'ferocitee',
      port: undefined,
      remotePath: '/srv/docs'
    })
  })

  it('rejects option-injection hosts, invalid usernames, bad ports, and NUL bytes', () => {
    expect(isValidSshHost('-oProxyCommand=evil')).toBe(false)
    expect(isValidSshHost('host;rm -rf /')).toBe(false)
    expect(isValidSshUser('-root')).toBe(false)
    expect(isValidSshPort(0)).toBe(false)
    expect(isValidSshPort(70000)).toBe(false)
    expect(isValidSshPort(2222)).toBe(true)

    expect(parseRemotePath('ssh://-oProxyCommand=id/tmp')).toBeNull()
    expect(parseRemotePath('ssh://lab@ferocitee:99999/tmp')).toBeNull()
    expect(parseRemotePath('ssh://lab@ferocitee/tmp/bad\0file')).toBeNull()
  })

  it('joins, computes dirname, basename, and relative paths accurately', () => {
    const base = formatRemotePath('lab@ferocitee', '/home/lab/Git/repo')
    expect(base).toBe('ssh://lab@ferocitee/home/lab/Git/repo')

    const file = joinRemotePath(base, 'docs', 'guide.md')
    expect(file).toBe('ssh://lab@ferocitee/home/lab/Git/repo/docs/guide.md')
    expect(dirnameRemotePath(file)).toBe('ssh://lab@ferocitee/home/lab/Git/repo/docs')
    expect(basenameRemotePath(file)).toBe('guide.md')
    expect(relativeRemotePath(base, file)).toBe('docs/guide.md')
    expect(relativeRemotePath('ssh://other/home/lab/Git/repo', file)).toBeNull()
  })

  it('parses flexible SCP-style and ssh:// user inputs', () => {
    expect(parseSshConnectInput('lab@ferocitee:~/Git/markus-the-writer')).toEqual({
      user: 'lab',
      host: 'ferocitee',
      port: undefined,
      path: '~/Git/markus-the-writer'
    })
    expect(parseSshConnectInput('ferocitee:/srv/notes')).toEqual({
      user: undefined,
      host: 'ferocitee',
      port: undefined,
      path: '/srv/notes'
    })
    expect(parseSshConnectInput('ssh://lab@ferocitee:2222/home/lab/repo')).toEqual({
      user: 'lab',
      host: 'ferocitee',
      port: 2222,
      path: '/home/lab/repo'
    })
    expect(parseSshConnectInput('-oProxyCommand=evil:/tmp')).toBeNull()
  })

  it('safely single-quotes shell arguments and tilde remote paths', () => {
    expect(shellQuote("it's $(rm -rf /) `id`")).toBe(`'it'\\''s $(rm -rf /) \`id\`'`)
    expect(shellQuoteRemotePath('~')).toBe('"$HOME"')
    expect(shellQuoteRemotePath('~/Git/my repo/it\'s.md')).toBe(`"$HOME/"'Git/my repo/it'\\''s.md'`)
    expect(shellQuoteRemotePath('/var/data/$TEST')).toBe(`'/var/data/$TEST'`)
    expect(() => shellQuote('bad\0byte')).toThrow()
  })
})
