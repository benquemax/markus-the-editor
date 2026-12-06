/**
 * ThemedSelect Component
 *
 * Custom Radix UI Select dropdown that matches Markus's light and dark themes
 * seamlessly (avoiding harsh OS-native white `<select>` popups on Linux).
 * Supports both flat and grouped option lists, gracefully handles empty-string
 * values (e.g. DSH ACP's provider-default reasoning effort), and suppresses
 * redundant group headers when a group contains a single identically-named item.
 */

import * as Select from '@radix-ui/react-select'
import { Check, ChevronDown } from 'lucide-react'
import { cn } from '../lib/utils'

export interface SelectChoice {
  value: string
  label: string
}

export interface SelectGroup {
  group: string
  label: string
  options: SelectChoice[]
}

export type SelectOptionItem = SelectChoice | SelectGroup

interface ThemedSelectProps {
  value: string
  onValueChange: (value: string) => void
  options: SelectOptionItem[]
  disabled?: boolean
  title?: string
  ariaLabel?: string
  triggerClassName?: string
  contentClassName?: string
}

// Radix Select forbids empty-string item values; map "" cleanly at the boundary
const EMPTY_SENTINEL = '__markus_select_empty__'

function toWireValue(val: string): string {
  return val === '' ? EMPTY_SENTINEL : val
}

function fromWireValue(val: string): string {
  return val === EMPTY_SENTINEL ? '' : val
}

function isGroup(item: SelectOptionItem): item is SelectGroup {
  return 'options' in item && Array.isArray(item.options)
}

const ITEM_CLASS = cn(
  'relative flex items-center gap-2 pl-7 pr-3 py-1.5 text-xs rounded-md outline-none select-none cursor-pointer',
  'text-popover-foreground data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground',
  'data-[disabled]:opacity-40 data-[disabled]:pointer-events-none'
)

export function ThemedSelect({
  value,
  onValueChange,
  options,
  disabled = false,
  title,
  ariaLabel,
  triggerClassName,
  contentClassName
}: ThemedSelectProps) {
  return (
    <Select.Root
      value={toWireValue(value)}
      onValueChange={(next) => onValueChange(fromWireValue(next))}
      disabled={disabled}
    >
      <Select.Trigger
        title={title}
        aria-label={ariaLabel || title}
        className={cn(
          'inline-flex items-center justify-between gap-1.5 h-6 px-2 text-[11px] rounded-md',
          'border border-border/80 bg-background text-foreground',
          'hover:bg-accent/60 focus:outline-none focus:ring-1 focus:ring-ring',
          'disabled:opacity-50 disabled:cursor-not-allowed transition-colors',
          triggerClassName
        )}
      >
        <span className="truncate">
          <Select.Value />
        </span>
        <Select.Icon className="flex-shrink-0 text-muted-foreground">
          <ChevronDown className="w-3 h-3" />
        </Select.Icon>
      </Select.Trigger>

      <Select.Portal>
        <Select.Content
          position="popper"
          sideOffset={4}
          align="start"
          className={cn(
            'z-[100] min-w-[180px] max-w-[280px] max-h-[300px] overflow-hidden',
            'bg-popover/95 backdrop-blur-md text-popover-foreground',
            'border border-border rounded-xl shadow-xl',
            contentClassName
          )}
        >
          <Select.Viewport className="p-1.5 overflow-y-auto thin-scrollbar">
            {options.map((item, idx) => {
              if (isGroup(item)) {
                // Skip redundant group label when group only has one item with the exact same label
                const hideGroupHeader =
                  item.options.length === 1 &&
                  item.options[0].label.trim().toLowerCase() === item.label.trim().toLowerCase()

                return (
                  <Select.Group key={`${item.group}-${idx}`}>
                    {idx > 0 && <Select.Separator className="h-px bg-border/70 my-1" />}
                    {!hideGroupHeader && (
                      <Select.Label className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                        {item.label}
                      </Select.Label>
                    )}
                    {item.options.map((choice) => (
                      <Select.Item
                        key={choice.value || EMPTY_SENTINEL}
                        value={toWireValue(choice.value)}
                        className={ITEM_CLASS}
                      >
                        <Select.ItemIndicator className="absolute left-2 inline-flex items-center justify-center text-primary">
                          <Check className="w-3.5 h-3.5" />
                        </Select.ItemIndicator>
                        <Select.ItemText>{choice.label}</Select.ItemText>
                      </Select.Item>
                    ))}
                  </Select.Group>
                )
              }

              return (
                <Select.Item
                  key={item.value || EMPTY_SENTINEL}
                  value={toWireValue(item.value)}
                  className={ITEM_CLASS}
                >
                  <Select.ItemIndicator className="absolute left-2 inline-flex items-center justify-center text-primary">
                    <Check className="w-3.5 h-3.5" />
                  </Select.ItemIndicator>
                  <Select.ItemText>{item.label}</Select.ItemText>
                </Select.Item>
              )
            })}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  )
}
