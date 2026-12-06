/**
 * Container-Aware Compact Toolbar Hook
 *
 * Measures a toolbar element via ResizeObserver and returns true when its width
 * drops below `thresholdPx`, allowing document toolbar switches (`Source`,
 * `Comments`, `Metadata`) to collapse smoothly to icon-only buttons whenever
 * viewport or sidepanel widths make horizontal space tight.
 */

import { RefObject, useEffect, useState } from 'react'

export function useCompactToolbar(
  containerRef: RefObject<HTMLElement | null>,
  thresholdPx: number
): boolean {
  const [isCompact, setIsCompact] = useState(false)

  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    const update = (width: number) => {
      if (width > 0) {
        setIsCompact(width < thresholdPx)
      }
    }

    update(el.getBoundingClientRect().width)

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver((entries) => {
        for (const entry of entries) {
          update(entry.contentRect.width)
        }
      })
      observer.observe(el)
      return () => observer.disconnect()
    }

    const onResize = () => update(el.getBoundingClientRect().width)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [containerRef, thresholdPx])

  return isCompact
}
