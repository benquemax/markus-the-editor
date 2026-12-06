/**
 * CommandPalette Component
 *
 * Keyboard-driven command launcher triggered by Ctrl+P / Cmd+P or the header pill.
 * Supports fuzzy substring filtering, arrow key navigation, and instant execution.
 */

import { useEffect, useState, useCallback } from 'react'
import { Search } from 'lucide-react'
import { cn } from '../lib/utils'

interface Command {
  id: string
  label: string
  shortcut?: string
  action: () => void
}

interface CommandPaletteProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  commands: Command[]
}

export function CommandPalette({ open, onOpenChange, commands }: CommandPaletteProps) {
  const [query, setQuery] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)

  const filteredCommands = commands.filter(
    cmd => cmd.label.toLowerCase().includes(query.toLowerCase())
  )

  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    if (!open) return

    if (e.key === 'Escape') {
      e.preventDefault()
      onOpenChange(false)
      return
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSelectedIndex(i => Math.min(i + 1, filteredCommands.length - 1))
      return
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSelectedIndex(i => Math.max(i - 1, 0))
      return
    }

    if (e.key === 'Enter' && filteredCommands.length > 0) {
      e.preventDefault()
      filteredCommands[selectedIndex]?.action()
      onOpenChange(false)
      return
    }
  }, [open, onOpenChange, filteredCommands, selectedIndex])

  useEffect(() => {
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [handleKeyDown])

  useEffect(() => {
    if (open) {
      setQuery('')
      setSelectedIndex(0)
    }
  }, [open])

  useEffect(() => {
    setSelectedIndex(0)
  }, [query])

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[16vh] p-4"
      onClick={() => onOpenChange(false)}
    >
      <div className="fixed inset-0 bg-black/45 backdrop-blur-sm" />
      <div
        className="relative bg-popover/95 backdrop-blur-md border border-border rounded-xl shadow-2xl w-full max-w-lg overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-border">
          <Search className="w-4 h-4 text-muted-foreground flex-shrink-0" />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Type a command..."
            className="w-full bg-transparent outline-none text-sm text-foreground placeholder:text-muted-foreground"
          />
        </div>
        <div className="max-h-80 overflow-y-auto thin-scrollbar p-1.5">
          {filteredCommands.length === 0 ? (
            <div className="px-3 py-6 text-center text-sm text-muted-foreground">
              No matching commands
            </div>
          ) : (
            filteredCommands.map((cmd, index) => (
              <button
                key={cmd.id}
                className={cn(
                  'w-full px-3 py-2 rounded-lg flex items-center justify-between text-left text-sm transition-colors',
                  index === selectedIndex
                    ? 'bg-accent text-accent-foreground font-medium'
                    : 'text-foreground/90 hover:bg-accent/60'
                )}
                onMouseEnter={() => setSelectedIndex(index)}
                onClick={() => {
                  cmd.action()
                  onOpenChange(false)
                }}
              >
                <span>{cmd.label}</span>
                {cmd.shortcut && (
                  <kbd className="text-[11px] font-mono text-muted-foreground bg-muted/90 border border-border/70 px-1.5 py-0.5 rounded-md">
                    {cmd.shortcut}
                  </kbd>
                )}
              </button>
            ))
          )}
        </div>
        <div className="flex items-center justify-between px-4 py-2 bg-muted/40 border-t border-border text-[11px] text-muted-foreground">
          <span>↑↓ Navigate · ↵ Run</span>
          <span>Esc Close</span>
        </div>
      </div>
    </div>
  )
}
