/**
 * useDarkMode Hook
 *
 * Reactively tracks whether the `.dark` class is applied to `document.documentElement`.
 * Used by non-Tailwind viewers (Monaco editor, JSON tree) so they immediately switch
 * themes when the user toggles Light/Dark/System mode.
 */

import { useState, useEffect } from 'react'

export function useDarkMode(): boolean {
  const [isDark, setIsDark] = useState(() =>
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
  )

  useEffect(() => {
    const root = document.documentElement
    const update = () => setIsDark(root.classList.contains('dark'))
    update()

    const observer = new MutationObserver(update)
    observer.observe(root, { attributes: true, attributeFilter: ['class'] })
    return () => observer.disconnect()
  }, [])

  return isDark
}
