/**
 * Unit tests for Canvas sidepanel switching logic (`CanvasSplitLayout.tsx`).
 */

import { describe, it, expect } from 'vitest'
import { toggleCanvasPanelMode } from '../lib/canvasPanel'

describe('toggleCanvasPanelMode', () => {
  it('opens a panel mode when currently closed', () => {
    expect(toggleCanvasPanelMode(null, 'source')).toBe('source')
    expect(toggleCanvasPanelMode(null, 'comments')).toBe('comments')
  })

  it('switches directly between source and comments when clicking the other mode', () => {
    expect(toggleCanvasPanelMode('source', 'comments')).toBe('comments')
    expect(toggleCanvasPanelMode('comments', 'source')).toBe('source')
  })

  it('closes the panel when clicking the mode that is already open', () => {
    expect(toggleCanvasPanelMode('source', 'source')).toBeNull()
    expect(toggleCanvasPanelMode('comments', 'comments')).toBeNull()
  })
})
