/**
 * DocumentToolbarSwitch Component & Responsive Compact Hook
 *
 * Provides a consistent, container-aware switch button for document toolbars
 * (`Source`, `Comments`, `Metadata`) across Markdown, HTML, and Image viewers.
 *
 * Uses a ResizeObserver on the toolbar container (rather than only viewport
 * media queries) so labels automatically collapse to icon-only buttons whenever
 * horizontal space becomes tight—such as when the Workspace sidebar, Canvas
 * sidepanel, or Markus Collaborator panel are open simultaneously.
 */

import { ReactNode } from 'react'
import { cn } from '../lib/utils'

interface ToolbarSwitchButtonProps {
  icon: ReactNode
  label: string
  active: boolean
  compact: boolean
  onClick: () => void
  title?: string
  /** Optional small counter badge (e.g. open comment count) */
  badge?: number
  /** Optional subtle accent dot when inactive (e.g. frontmatter exists) */
  indicatorDot?: boolean
  /** Optional tone variant for active state */
  tone?: 'default' | 'amber'
  dataTestId?: string
}

export function ToolbarSwitchButton({
  icon,
  label,
  active,
  compact,
  onClick,
  title,
  badge,
  indicatorDot,
  tone = 'default',
  dataTestId
}: ToolbarSwitchButtonProps) {
  const activeClass =
    tone === 'amber'
      ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 font-medium ring-1 ring-amber-500/30'
      : 'bg-accent text-foreground font-medium ring-1 ring-border/80'

  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      aria-label={label}
      title={title || label}
      data-testid={dataTestId}
      className={cn(
        'relative flex items-center justify-center gap-1.5 h-7 rounded-md text-xs transition-colors flex-shrink-0',
        compact ? 'px-2' : 'px-2.5',
        active
          ? activeClass
          : 'text-muted-foreground hover:text-foreground hover:bg-accent/70'
      )}
    >
      <span className="flex-shrink-0 flex items-center">{icon}</span>
      {!compact && <span className="whitespace-nowrap">{label}</span>}
      {typeof badge === 'number' && badge > 0 && (
        <span
          className={cn(
            'inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full text-[10px] font-semibold leading-none',
            active
              ? 'bg-amber-600/20 text-amber-800 dark:text-amber-200'
              : 'bg-muted text-foreground/80'
          )}
        >
          {badge}
        </span>
      )}
      {indicatorDot && !active && (
        <span className="w-1.5 h-1.5 rounded-full bg-primary flex-shrink-0" />
      )}
    </button>
  )
}
