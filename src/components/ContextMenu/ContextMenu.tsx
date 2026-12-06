/**
 * ContextMenu Component
 *
 * A right-click context menu rendered at the pointer coordinates (clamped inside
 * the viewport). Uses mousedown preventDefault on menu buttons so clicking an item
 * never steals focus or collapses the ProseMirror text selection before the item's
 * action executes.
 */

import { useEffect, useRef, useLayoutEffect, useState } from 'react'

export interface ContextMenuItem {
  id: string
  label: string
  shortcut?: string
  action: () => void
}

interface ContextMenuProps {
  items: ContextMenuItem[]
  position: { x: number; y: number }
  onClose: () => void
}

export function ContextMenu({ items, position, onClose }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [coords, setCoords] = useState(position)

  // Clamp menu position inside the viewport after measuring its rendered dimensions
  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el) {
      setCoords(position)
      return
    }
    const rect = el.getBoundingClientRect()
    const pad = 8
    const maxX = Math.max(pad, window.innerWidth - rect.width - pad)
    const maxY = Math.max(pad, window.innerHeight - rect.height - pad)
    setCoords({
      x: Math.min(Math.max(pad, position.x), maxX),
      y: Math.min(Math.max(pad, position.y), maxY)
    })
  }, [position])

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      // Ignore the right-click itself that opened the menu
      if (e.button === 2) return
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose()
      }
    }

    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }

    const frameId = requestAnimationFrame(() => {
      document.addEventListener('mousedown', handleClickOutside, true)
      document.addEventListener('keydown', handleEscape)
    })

    return () => {
      cancelAnimationFrame(frameId)
      document.removeEventListener('mousedown', handleClickOutside, true)
      document.removeEventListener('keydown', handleEscape)
    }
  }, [onClose])

  return (
    <div
      ref={menuRef}
      role="menu"
      onContextMenu={e => e.preventDefault()}
      className="fixed z-50 min-w-[210px] bg-popover/95 backdrop-blur-md text-popover-foreground border border-border rounded-xl shadow-xl p-1.5"
      style={{ left: coords.x, top: coords.y }}
    >
      {items.map(item => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          className="w-full text-left px-2.5 py-1.5 text-xs rounded-lg hover:bg-accent hover:text-accent-foreground flex items-center justify-between gap-4 transition-colors"
          onMouseDown={(e) => {
            // Prevent browser focus shift from collapsing ProseMirror's text selection
            e.preventDefault()
            e.stopPropagation()
          }}
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            item.action()
            onClose()
          }}
        >
          <span className="font-medium">{item.label}</span>
          {item.shortcut && (
            <kbd className="text-[10px] font-mono text-muted-foreground">{item.shortcut}</kbd>
          )}
        </button>
      ))}
    </div>
  )
}
