/**
 * MetadataPanel Component
 *
 * A collapsible drawer that sits above the ProseMirror editor, allowing users
 * to view and edit YAML frontmatter fields. Designed for static site generators
 * (Hugo, Jekyll, Astro, MDX) and structured markdown notes.
 */

import { useCallback } from 'react'
import { ChevronDown, Plus, X, Tag } from 'lucide-react'
import { cn } from '../../lib/utils'
import { FrontmatterField } from '../../lib/frontmatter'

interface MetadataPanelProps {
  fields: FrontmatterField[]
  onChange: (fields: FrontmatterField[]) => void
  isOpen: boolean
  onToggle: () => void
  /** When true, the toggle control lives in EditorToolbar instead of rendering a separate bar */
  hideToggleButton?: boolean
}

const INPUT_CLASS = cn(
  'px-2.5 py-1.5 text-xs rounded-md',
  'bg-background border border-border/80',
  'text-foreground placeholder:text-muted-foreground/50',
  'outline-none focus:ring-2 focus:ring-ring/40 focus:border-ring transition-colors'
)

export function MetadataPanel({
  fields,
  onChange,
  isOpen,
  onToggle,
  hideToggleButton = false
}: MetadataPanelProps) {
  const hasFields = fields.length > 0

  const handleFieldChange = useCallback((index: number, prop: keyof FrontmatterField, value: string) => {
    const updated = [...fields]
    updated[index] = { ...updated[index], [prop]: value }
    onChange(updated)
  }, [fields, onChange])

  const handleDelete = useCallback((index: number) => {
    onChange(fields.filter((_, i) => i !== index))
  }, [fields, onChange])

  const handleAdd = useCallback(() => {
    onChange([...fields, { key: '', value: '' }])
  }, [fields, onChange])

  return (
    <div className="flex-shrink-0">
      {!hideToggleButton && (
        <button
          onClick={onToggle}
          className={cn(
            'flex items-center gap-1.5 px-3 py-1.5 text-xs text-muted-foreground',
            'hover:text-foreground transition-colors select-none'
          )}
          title={isOpen ? 'Hide metadata' : 'Show metadata'}
        >
          <ChevronDown
            className={cn(
              'w-3.5 h-3.5 transition-transform duration-200',
              !isOpen && '-rotate-90'
            )}
          />
          <span>Metadata</span>
          {!isOpen && hasFields && (
            <span className="w-1.5 h-1.5 rounded-full bg-primary" />
          )}
        </button>
      )}

      {/* Expandable drawer */}
      <div
        className={cn(
          'overflow-hidden transition-[max-height] duration-200 ease-in-out',
          isOpen ? 'max-h-96' : 'max-h-0'
        )}
      >
        <div className="px-4 py-3 border-b border-border/80 bg-muted/30">
          <div className="max-w-[780px] mx-auto">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                <Tag className="w-3 h-3" />
                <span>Frontmatter Properties</span>
              </div>
              <button
                onClick={handleAdd}
                className="flex items-center gap-1 px-2 py-1 text-xs font-medium text-primary hover:bg-primary/10 rounded-md transition-colors"
              >
                <Plus className="w-3 h-3" />
                <span>Add property</span>
              </button>
            </div>

            {fields.length === 0 ? (
              <p className="text-xs text-muted-foreground py-1">
                No frontmatter properties yet. Click &ldquo;Add property&rdquo; to attach YAML metadata.
              </p>
            ) : (
              <div className="space-y-1.5">
                {fields.map((field, index) => (
                  <div key={index} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={field.key}
                      onChange={e => handleFieldChange(index, 'key', e.target.value)}
                      placeholder="key"
                      className={cn('w-[30%] font-mono', INPUT_CLASS)}
                    />
                    <input
                      type="text"
                      value={field.value}
                      onChange={e => handleFieldChange(index, 'value', e.target.value)}
                      placeholder="value"
                      className={cn('flex-1', INPUT_CLASS)}
                    />
                    <button
                      onClick={() => handleDelete(index)}
                      className="p-1.5 text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors rounded-md"
                      title="Remove property"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
