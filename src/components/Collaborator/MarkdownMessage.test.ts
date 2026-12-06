/**
 * Unit tests for Collaborator Markdown Renderer (`MarkdownMessage.tsx`).
 *
 * Verifies rich Markdown rendering (headings, lists, code, links) and XSS safety
 * (raw HTML escaping and blocking javascript: links).
 */

import { describe, it, expect } from 'vitest'
import { renderCollaboratorMarkdown } from '../../lib/collaboratorMarkdown'

describe('renderCollaboratorMarkdown', () => {
  it('renders headings, bold, lists, inline code, and fenced code blocks', () => {
    const md = [
      '## Summary',
      '',
      '- Updated **Welcome.md** with `Source` toggle',
      '- Verified links',
      '',
      '```ts',
      'const x = 1',
      '```'
    ].join('\n')

    const html = renderCollaboratorMarkdown(md)
    expect(html).toContain('<h2>Summary</h2>')
    expect(html).toContain('<strong>Welcome.md</strong>')
    expect(html).not.toContain('http://Welcome.md')
    expect(html).toContain('<code>Source</code>')
    expect(html).toContain('<ul>')
    expect(html).toContain('<pre><code class="language-ts">const x = 1')
  })

  it('escapes raw HTML tags and rejects javascript: URLs', () => {
    const md = '<script>alert(1)</script> [click](javascript:alert(2)) [docs](https://example.com)'
    const html = renderCollaboratorMarkdown(md)

    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
    expect(html).not.toContain('href="javascript:')
    expect(html).toContain('href="https://example.com"')
    expect(html).toContain('target="_blank"')
    expect(html).toContain('rel="noopener noreferrer"')
  })
})
