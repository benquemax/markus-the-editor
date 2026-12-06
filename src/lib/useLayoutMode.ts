/**
 * Layout mode hook for responsive horizontal/vertical switching.
 *
 * Uses the standard side-by-side column layout whenever the viewport is wide
 * enough (>= 720px), and switches to a stacked vertical layout on narrow screens.
 */

import { useState, useEffect } from 'react'

const VERTICAL_BREAKPOINT = 720

export function useLayoutMode() {
  const [isVertical, setIsVertical] = useState(
    () => window.innerWidth < VERTICAL_BREAKPOINT
  )

  useEffect(() => {
    const handleResize = () => {
      setIsVertical(window.innerWidth < VERTICAL_BREAKPOINT)
    }

    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [])

  return { isVertical }
}
