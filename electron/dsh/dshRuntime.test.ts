/**
 * Unit tests for DSH Runtime Resolution (`dshRuntime.ts`).
 */

import { describe, it, expect } from 'vitest'
import { getDshRuntimeInfo, getManagedDshDir, resolveDshSpawn } from './dshRuntime'

describe('dshRuntime', () => {
  it('computes a user-scoped managed DSH directory path', () => {
    const dir = getManagedDshDir()
    expect(dir).toContain('markus')
    expect(dir).toContain('dsh-runtime')
  })

  it('reports structured runtime info without throwing', () => {
    const info = getDshRuntimeInfo('dsh')
    expect(typeof info.systemAvailable).toBe('boolean')
    expect(typeof info.bundledAvailable).toBe('boolean')
    expect(typeof info.nodeCompatible).toBe('boolean')
  })

  it('throws a clear guidance message when bundled mode is selected without bundled runtime installed', () => {
    const info = getDshRuntimeInfo('dsh')
    if (!info.bundledAvailable) {
      expect(() => resolveDshSpawn('dsh', 'bundled')).toThrow(/Bundled DSH runtime is not installed/i)
    }
  })
})
