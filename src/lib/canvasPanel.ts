/**
 * Canvas Sidepanel Mode Utilities
 *
 * Shared mode type and pure state transition for the unified document Canvas
 * sidepanel (`Source` or `Comments`). Clicking a different mode switches to it;
 * clicking the mode that is already open closes the panel.
 */

export type CanvasPanelMode = 'source' | 'comments' | null

export function toggleCanvasPanelMode(
  current: CanvasPanelMode,
  target: Exclude<CanvasPanelMode, null>
): CanvasPanelMode {
  return current === target ? null : target
}
