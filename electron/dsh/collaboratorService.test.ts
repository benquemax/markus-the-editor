/**
 * Unit tests for DSH Collaborator default model selection (`collaboratorService.ts`).
 */

import { describe, it, expect } from 'vitest'
import { pickPreferredDefaultModel } from './collaboratorService'
import type { DshConfigOption } from './types'

describe('pickPreferredDefaultModel', () => {
  it('switches from deepseek-official or ferocitee backup to llm-proxy or stabilitee (ACP JSON tuples)', () => {
    const optsWithProxy: DshConfigOption[] = [
      {
        id: 'model',
        name: 'Model',
        type: 'select',
        currentValue: '["deepseek-official","deepseek-v4-flash"]',
        options: [
          { value: '["deepseek-official","deepseek-v4-flash"]', name: 'deepseek-v4-flash' },
          {
            group: 'llm-proxy',
            name: 'llm-proxy',
            options: [{ value: '["llm-proxy","qwen4-vanilla"]', name: 'Qwen4 35b vanilla (proxy)' }]
          },
          {
            group: 'qwen4-stabilitee',
            name: 'Qwen4-35b @ stabilitee',
            options: [{ value: '["qwen4-stabilitee","qwen4-35b-a3b"]', name: 'Qwen4-35b @ stabilitee' }]
          },
          {
            group: 'qwen4-ferocitee',
            name: 'Qwen4 35b @ ferocitee',
            options: [{ value: '["qwen4-ferocitee","qwen4-35b-a3b-backup"]', name: 'Qwen4 35b @ ferocitee' }]
          }
        ]
      }
    ]
    expect(pickPreferredDefaultModel(optsWithProxy)).toBe('["llm-proxy","qwen4-vanilla"]')

    const optsDirectOnly: DshConfigOption[] = [
      {
        id: 'model',
        name: 'Model',
        type: 'select',
        currentValue: '["deepseek-official","deepseek-v4-flash"]',
        options: [
          { value: '["deepseek-official","deepseek-v4-flash"]', name: 'deepseek-v4-flash' },
          { value: '["qwen4-stabilitee","qwen4-35b-a3b"]', name: 'Qwen4-35b @ stabilitee' },
          { value: '["qwen4-ferocitee","qwen4-35b-a3b-backup"]', name: 'Qwen4 35b @ ferocitee' }
        ]
      }
    ]
    expect(pickPreferredDefaultModel(optsDirectOnly)).toBe('["qwen4-stabilitee","qwen4-35b-a3b"]')
  })

  it('keeps an already-primary model unchanged', () => {
    const opts: DshConfigOption[] = [
      {
        id: 'model',
        name: 'Model',
        type: 'select',
        currentValue: '["qwen4-stabilitee","qwen4-35b-a3b"]',
        options: [
          { value: '["qwen4-stabilitee","qwen4-35b-a3b"]', name: 'Qwen4-35b @ stabilitee' },
          { value: '["qwen4-ferocitee","qwen4-35b-a3b-backup"]', name: 'Qwen4 35b @ ferocitee' }
        ]
      }
    ]
    expect(pickPreferredDefaultModel(opts)).toBeNull()
  })
})
