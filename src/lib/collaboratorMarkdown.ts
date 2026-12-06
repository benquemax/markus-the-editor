/**
 * Collaborator Markdown Renderer
 *
 * Converts Markdown output from the Markus Collaborator agent into sanitized
 * HTML using `markdown-it` with raw HTML disabled and strict link protocol
 * validation so agent responses render cleanly and safely.
 */

import MarkdownIt from 'markdown-it'

const SAFE_PROTOCOL_RE = /^(https?:|mailto:|#)/i

function createSafeMarkdownRenderer(): MarkdownIt {
  const md = new MarkdownIt({
    html: false,
    linkify: true,
    breaks: true,
    typographer: false
  })

  // Require explicit http(s):// schemes for auto-linking so Markdown filenames
  // like Welcome.md or AGENTS.md are never turned into bogus http://*.md links
  md.linkify.set({ fuzzyLink: false, fuzzyEmail: false })

  md.validateLink = (url: string) => SAFE_PROTOCOL_RE.test(url.trim())

  const defaultLinkOpen =
    md.renderer.rules.link_open ||
    ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options))

  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx]
    const href = token.attrGet('href') || ''
    if (/^https?:/i.test(href)) {
      token.attrSet('target', '_blank')
      token.attrSet('rel', 'noopener noreferrer')
    }
    return defaultLinkOpen(tokens, idx, options, env, self)
  }

  return md
}

const markdownRenderer = createSafeMarkdownRenderer()

export function renderCollaboratorMarkdown(markdown: string): string {
  if (!markdown) return ''
  return markdownRenderer.render(markdown)
}
