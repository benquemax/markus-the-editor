/**
 * Unit tests for SSH Git parsers, SSH config host parser, and hardened OpenSSH
 * CLI argument generation (`electron/ssh/sshGit.ts` and `electron/ssh/sshClient.ts`).
 */

import { describe, it, expect } from 'vitest'
import {
  parsePorcelainStatusZ,
  parseUnifiedDiffHunks,
  validateGitBranchName,
  validateGitConfigKey
} from './sshGit'
import { buildSshArgs, parseSshConfigHosts, wrapPosixCommand } from './sshClient'

describe('sshGit & sshClient pure parsers', () => {
  it('parses porcelain -b -z status with ahead/behind, modified, untracked, and renames with spaces', () => {
    const raw = [
      '## main...origin/main [ahead 2, behind 1]',
      ' M docs/my notes.md',
      '?? new agent file.md',
      'R  renamed target.md',
      'old source.md',
      'D  deleted.md',
      ''
    ].join('\0')

    const parsed = parsePorcelainStatusZ(raw)
    expect(parsed.current).toBe('main')
    expect(parsed.tracking).toBe('origin/main')
    expect(parsed.ahead).toBe(2)
    expect(parsed.behind).toBe(1)
    expect(parsed.files).toEqual([
      { path: 'docs/my notes.md', index: ' ', working_dir: 'M' },
      { path: 'new agent file.md', index: '?', working_dir: '?' },
      { path: 'renamed target.md', index: 'R', working_dir: ' ' },
      { path: 'deleted.md', index: 'D', working_dir: ' ' }
    ])
  })

  it('handles brand-new git repo with no commits yet and detached HEAD', () => {
    expect(parsePorcelainStatusZ('## No commits yet on main\0?? README.md\0')).toEqual({
      current: 'main',
      tracking: null,
      ahead: 0,
      behind: 0,
      files: [{ path: 'README.md', index: '?', working_dir: '?' }]
    })

    expect(parsePorcelainStatusZ('## Initial commit on develop\0UU conflict.md\0')).toEqual({
      current: 'develop',
      tracking: null,
      ahead: 0,
      behind: 0,
      files: [{ path: 'conflict.md', index: 'U', working_dir: 'U' }]
    })

    expect(parsePorcelainStatusZ('## HEAD (no branch)\0')).toEqual({
      current: null,
      tracking: null,
      ahead: 0,
      behind: 0,
      files: []
    })
  })

  it('parses unified=0 diff hunks with anchored regex, distinguishes added vs modified, and skips pure deletions', () => {
    const diff = [
      'diff --git a/README.md b/README.md',
      '@@ -3,0 +4,2 @@',
      '+line 4',
      '+@@ -99,1 +99,1 @@ fake hunk inside added content',
      '@@ -10,2 +12,0 @@',
      '-removed 1',
      '-removed 2',
      '@@ -20 +20 @@',
      '-old',
      '+new'
    ].join('\n')

    expect(parseUnifiedDiffHunks(diff)).toEqual([
      { startLine: 4, endLine: 5, type: 'added' },
      { startLine: 20, endLine: 20, type: 'modified' }
    ])
  })

  it('validates Git branch names and config keys against flag injection', () => {
    expect(validateGitBranchName('feature/ssh-workspace')).toBe('feature/ssh-workspace')
    expect(() => validateGitBranchName('--orphan')).toThrow()
    expect(() => validateGitBranchName('a..b')).toThrow()
    expect(() => validateGitBranchName('bad name')).toThrow()

    expect(validateGitConfigKey('user.name')).toBe('user.name')
    expect(() => validateGitConfigKey('--global')).toThrow()
    expect(() => validateGitConfigKey('core;rm')).toThrow()
  })

  it('wraps POSIX scripts in base64 /bin/sh payload immune to fish/csh metacharacters', () => {
    const wrapped = wrapPosixCommand("echo 'hello $USER' && ls -- \"a'b\"")
    expect(wrapped).toMatch(/^\/bin\/sh -c 'eval "\$\(printf %s [A-Za-z0-9+/=]+ \| \(base64 -d 2>\/dev\/null \|\| base64 -D\)\)"'$/)
  })

  it('parses ~/.ssh/config named hosts while ignoring wildcards and comments', () => {
    const cfg = `
# Global defaults
Host *
  ServerAliveInterval 60

Host ferocitee stabilitee
  User lab
  Port 2222

Host devbox # inline comment
  HostName 10.0.0.42
  User deploy

Match host devbox
  User should-not-override

Host !excluded *.internal
  User ignored
`
    expect(parseSshConfigHosts(cfg)).toEqual([
      { alias: 'ferocitee', user: 'lab', port: 2222 },
      { alias: 'stabilitee', user: 'lab', port: 2222 },
      { alias: 'devbox', hostName: '10.0.0.42', user: 'deploy' }
    ])
  })

  it('builds safe non-interactive and TTY OpenSSH CLI arguments with -- terminator', () => {
    const nonInteractive = buildSshArgs({ target: 'lab@ferocitee', port: 2222 }, { disableControlMaster: true })
    expect(nonInteractive).toContain('-T')
    expect(nonInteractive).toContain('BatchMode=yes')
    expect(nonInteractive).toContain('-p')
    expect(nonInteractive).toContain('2222')
    expect(nonInteractive.slice(-2)).toEqual(['--', 'lab@ferocitee'])

    const ttyArgs = buildSshArgs({ target: 'ferocitee' }, { tty: true, disableControlMaster: true })
    expect(ttyArgs).toContain('-t')
    expect(ttyArgs).not.toContain('BatchMode=yes')
    expect(ttyArgs.slice(-2)).toEqual(['--', 'ferocitee'])
  })
})
