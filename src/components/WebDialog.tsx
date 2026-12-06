/**
 * WebDialog Component
 *
 * Renders in-app modal dialogs when Markus runs in a web browser,
 * replacing Electron's native `dialog.showMessageBox`.
 */

import { useEffect, useState } from 'react'
import { AlertCircle, AlertTriangle, HelpCircle, Info } from 'lucide-react'
import { subscribeWebDialogs, WebDialogRequest } from '../lib/webBridge'
import { cn } from '../lib/utils'

export function WebDialog() {
  const [queue, setQueue] = useState<WebDialogRequest[]>([])
  const active = queue[0] || null

  useEffect(() => {
    return subscribeWebDialogs((req) => {
      setQueue(prev => [...prev, req])
    })
  }, [])

  const handleSelect = (index: number) => {
    if (!active) return
    active.resolve({ response: index })
    setQueue(prev => prev.slice(1))
  }

  useEffect(() => {
    if (!active) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        const cancelIndex = active.buttons.length - 1
        active.resolve({ response: cancelIndex })
        setQueue(prev => prev.slice(1))
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [active])

  if (!active) return null

  const Icon =
    active.type === 'error' ? AlertCircle :
    active.type === 'warning' ? AlertTriangle :
    active.type === 'question' ? HelpCircle :
    Info

  const iconColor =
    active.type === 'error' ? 'text-destructive' :
    active.type === 'warning' ? 'text-amber-500' :
    'text-primary'

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
      onClick={() => handleSelect(active.buttons.length - 1)}
    >
      <div
        className="bg-popover border border-border rounded-xl shadow-2xl w-full max-w-md overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        <div className="p-5 flex items-start gap-3.5">
          <div className={cn('p-2 rounded-lg bg-muted flex-shrink-0', iconColor)}>
            <Icon className="w-5 h-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold text-foreground">{active.title}</h3>
            <p className="text-sm text-muted-foreground mt-1.5 leading-relaxed whitespace-pre-wrap">
              {active.message}
            </p>
          </div>
        </div>
        <div className="flex items-center justify-end gap-2 px-5 py-3.5 bg-muted/40 border-t border-border">
          {active.buttons.map((label, idx) => (
            <button
              key={label}
              onClick={() => handleSelect(idx)}
              className={cn(
                'px-3.5 py-1.5 text-xs font-medium rounded-lg transition-colors',
                idx === 0
                  ? 'bg-primary text-primary-foreground hover:bg-primary/90 shadow-sm'
                  : 'border border-border bg-background text-foreground hover:bg-accent'
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
