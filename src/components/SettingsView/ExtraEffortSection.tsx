/**
 * ExtraEffortSection Component
 *
 * Configurable checklist of review aspects enforced by the hostile clean-context
 * PR Reviewer subagent when `Extra effort` is enabled. Users can toggle built-in
 * aspects on/off or add custom review aspects tailored to their workflow.
 */

import { useState } from 'react'
import { Plus, Trash2, Check, X } from 'lucide-react'
import type { ExtraEffortAspect } from '../../lib/dshTypes'

interface ExtraEffortSectionProps {
  aspects: ExtraEffortAspect[]
  onChange: (aspects: ExtraEffortAspect[]) => void
}

const INPUT_CLASS =
  'w-full text-xs px-2.5 py-1.5 border border-border rounded-md bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-ring/40'

export function ExtraEffortSection({ aspects, onChange }: ExtraEffortSectionProps) {
  const [adding, setAdding] = useState(false)
  const [label, setLabel] = useState('')
  const [instruction, setInstruction] = useState('')

  const handleToggle = (id: string) => {
    onChange(aspects.map(a => (a.id === id ? { ...a, enabled: !a.enabled } : a)))
  }

  const handleDelete = (id: string) => {
    onChange(aspects.filter(a => a.id !== id))
  }

  const handleAdd = () => {
    const cleanLabel = label.trim()
    const cleanInstruction = instruction.trim()
    if (!cleanLabel || !cleanInstruction) return

    const next: ExtraEffortAspect = {
      id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      label: cleanLabel,
      description: cleanInstruction,
      instruction: cleanInstruction,
      enabled: true,
      builtIn: false
    }
    onChange([...aspects, next])
    setLabel('')
    setInstruction('')
    setAdding(false)
  }

  return (
    <div className="pl-6 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-muted-foreground">
          Review aspects ({aspects.filter(a => a.enabled).length}/{aspects.length} enabled)
        </span>
        <button
          type="button"
          onClick={() => setAdding(v => !v)}
          className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded-md text-primary hover:bg-primary/10 transition-colors"
        >
          <Plus className="w-3 h-3" />
          <span>Add aspect</span>
        </button>
      </div>

      <div className="space-y-1.5">
        {aspects.map(aspect => (
          <div
            key={aspect.id}
            className="flex items-start gap-2 px-2.5 py-1.5 rounded-lg border border-border/70 bg-background/60"
          >
            <input
              type="checkbox"
              checked={aspect.enabled}
              onChange={() => handleToggle(aspect.id)}
              aria-label={`Enable review aspect ${aspect.label}`}
              className="mt-0.5 accent-primary flex-shrink-0"
            />
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-foreground">{aspect.label}</div>
              <div className="text-[11px] text-muted-foreground leading-snug mt-0.5">
                {aspect.description}
              </div>
            </div>
            {!aspect.builtIn && (
              <button
                type="button"
                onClick={() => handleDelete(aspect.id)}
                className="p-1 rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                title={`Remove ${aspect.label}`}
                aria-label={`Remove ${aspect.label}`}
              >
                <Trash2 className="w-3 h-3" />
              </button>
            )}
          </div>
        ))}
      </div>

      {adding && (
        <div className="rounded-lg border border-primary/40 bg-muted/30 p-2.5 space-y-2">
          <input
            type="text"
            value={label}
            onChange={e => setLabel(e.target.value)}
            placeholder="Aspect title (e.g. Tone & Finnish grammar)"
            className={INPUT_CLASS}
          />
          <textarea
            rows={2}
            value={instruction}
            onChange={e => setInstruction(e.target.value)}
            placeholder="What should the hostile PR reviewer check for in the changes?"
            className={INPUT_CLASS}
          />
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => { setAdding(false); setLabel(''); setInstruction('') }}
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded-md border border-border bg-background hover:bg-accent"
            >
              <X className="w-3 h-3" />
              Cancel
            </button>
            <button
              type="button"
              onClick={handleAdd}
              disabled={!label.trim() || !instruction.trim()}
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-40"
            >
              <Check className="w-3 h-3" />
              Add
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
