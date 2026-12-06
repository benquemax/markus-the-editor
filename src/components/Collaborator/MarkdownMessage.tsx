/**
 * MarkdownMessage Component
 *
 * Renders Markdown output from the Markus Collaborator agent inside a compact,
 * cleanly styled container using the sanitized `renderCollaboratorMarkdown`
 * renderer.
 */

import { useMemo } from 'react'
import { cn } from '../../lib/utils'
import { renderCollaboratorMarkdown } from '../../lib/collaboratorMarkdown'

interface MarkdownMessageProps {
  content: string
  className?: string
}

export function MarkdownMessage({ content, className }: MarkdownMessageProps) {
  const html = useMemo(() => renderCollaboratorMarkdown(content), [content])

  return (
    <div
      className={cn('collaborator-markdown break-words', className)}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}
