/**
 * Collaborator & Extra-Effort Hostile PR-Reviewer Prompts and Verdict Parsers
 *
 * Pure functions that:
 * 1. Frame Markus's identity & live-editor environment instructions for DSH
 * 2. Build a **hostile, clean-context PR-review prompt** scoped STRICTLY to the
 *    changes made during the turn (plus directly related workspace files) using
 *    the user's configurable `ExtraEffortAspect[]` checklist — never auditing
 *    unrelated workspace files.
 * 3. Build a follow-up prompt allowing Markus to either fix valid issues OR
 *    conclude that no useful feedback remains (`[NO_USEFUL_FEEDBACK]`) to end
 *    the review cycle cleanly.
 */

import {
  CollaboratorTurnRequest,
  DEFAULT_EXTRA_EFFORT_ASPECTS,
  DocumentCommentInput,
  ExtraEffortAspect,
  VerificationIssue,
  VerificationReport
} from './types'

function formatCommentsBlock(comments: DocumentCommentInput[]): string {
  return comments
    .map((c, idx) => {
      const quote = c.highlightedText ? `Highlighted text: "${c.highlightedText}"` : '(Document-level comment)'
      const fileLine = c.filePath ? `File: ${c.filePath}\n` : ''
      const thread = c.entries.map(e => `  - ${e.author}: ${e.text}`).join('\n')
      return `Comment #${idx + 1} [${c.id}]:\n${fileLine}${quote}\nNotes:\n${thread}`
    })
    .join('\n\n')
}

/**
 * Harness-specific environment instructions injected into DeepSeek Harness (dsh)
 * turns so the agent knows its identity (Markus) and how Markus's editor,
 * live file sync, comments, and Extra-effort PR review work.
 */
export const MARKUS_HARNESS_INSTRUCTIONS = [
  '## Identity & Environment (Markus)',
  'Your name is **Markus**. You are an AI writing and editing collaborator embedded inside **Markus**, a local-first WYSIWYG Markdown and workspace editor.',
  '- **Live GUI sync**: Markus watches all open files on disk in real time (including atomic writes) and immediately reflects your file edits in the user\'s WYSIWYG editor and Git diff gutter. Edit files directly on disk rather than pasting whole rewrites into chat.',
  '- **Human-like comment collaboration**: Users leave inline margin comments in Markdown files (stored as `<!-- COMMENT: [...] -->highlighted<!-- /COMMENT -->` markers) or highlight passages and send them to you. Live open comments from the active editor tab (including unsaved comments) are included directly in your prompt context below — you do NOT need to grep disk to see them. Treat margin comments like editorial notes from a human co-author — address every comment thoroughly, and remove a comment\'s markers only once it is fully resolved.',
  '- **Document formats to preserve**: Respect YAML frontmatter (`--- ... ---`), Mermaid code blocks (` ```mermaid `), Markdown tables, and block `<img>` tags.',
  '- **Workspace instructions & skills**: Check for `AGENTS.md` (and any writing style guides, glossaries, or conventions it references) in the workspace, and use any available skills or MCP tools when relevant.',
  '- **Cross-file consistency**: When changing facts, terminology, names, dates, outlines, or decisions in one file, check directly related files in the workspace and update them or flag discrepancies.',
  '- **Advocatus Diaboli review**: When the user enables *Advocatus Diaboli*, an independent hostile reviewer with a clean context will scrutinize ONLY your changes before you deliver your final reply to the user.'
].join('\n')

/**
 * Builds the prompt sent to the primary DSH Collaborator session.
 */
export function buildCollaboratorPrompt(req: CollaboratorTurnRequest): string {
  const sections: string[] = [MARKUS_HARNESS_INSTRUCTIONS]

  const contextLines: string[] = []
  if (req.activeFilePath) {
    contextLines.push(`- Active file: ${req.activeFilePath}`)
  }
  if (req.workspaceFolders && req.workspaceFolders.length > 0) {
    contextLines.push(`- Workspace folders: ${req.workspaceFolders.join(', ')}`)
  }
  if (contextLines.length > 0) {
    sections.push(`## Workspace Context\n${contextLines.join('\n')}`)
  }

  if (req.highlightedSelection && req.highlightedSelection.trim()) {
    sections.push(`## Highlighted Passage\n> ${req.highlightedSelection.trim().replace(/\n/g, '\n> ')}`)
  }

  if (req.comments && req.comments.length > 0) {
    sections.push(`## Document Comments to Address\n${formatCommentsBlock(req.comments)}`)
  } else if (req.activeDocumentComments && req.activeDocumentComments.length > 0) {
    const dirtyNote = req.activeFileIsDirty
      ? '\n_(Note: the active editor tab has unsaved changes, so these live margin comments may not be saved to disk yet.)_\n'
      : ''
    sections.push(`## Open Margin Comments in Active Document${dirtyNote}\n${formatCommentsBlock(req.activeDocumentComments)}`)
  }

  sections.push(`## Request\n${req.prompt.trim()}`)

  if (req.verify) {
    sections.push(
      'Advocatus Diaboli review is ENABLED for this turn:\n' +
      '- If this request requires editing or creating files: execute the edits cleanly on disk, then leave only a brief 1–2 line internal draft note of what you changed (do NOT write a full final reply to the user yet — Advocatus Diaboli will review your changes first, and you will write the final summary for the user once all changes are finalized).\n' +
      '- If this request is read-only (no file edits needed, e.g. answering a question): reply directly and concisely to the user.'
    )
  } else {
    sections.push(
      'Keep your final response concise: list the files you updated, confirm how each comment or request was addressed, and note any workspace discrepancies you caught.'
    )
  }

  return sections.join('\n\n')
}

/**
 * Builds the **hostile, clean-context PR review** prompt for the Extra effort
 * reviewer subagent. Strictly scoped to the changes made in the turn (and only
 * the workspace files directly affected by those changes) — never a whole-repo audit.
 */
export function buildVerifierPrompt(params: {
  originalRequest: string
  activeFilePath?: string | null
  editedFiles: string[]
  gitDiff?: string | null
  comments?: DocumentCommentInput[]
  collaboratorSummary: string
  aspects?: ExtraEffortAspect[]
}): string {
  const filesList = params.editedFiles.length > 0
    ? params.editedFiles.map(f => `- ${f}`).join('\n')
    : params.activeFilePath
      ? `- ${params.activeFilePath}`
      : '- (inspect only the files changed for this request)'

  const commentsSection = params.comments && params.comments.length > 0
    ? `\n## Targeted Margin Comments\n${formatCommentsBlock(params.comments)}\n`
    : ''

  const diffSection = params.gitDiff && params.gitDiff.trim()
    ? `\n## Diff of Changes Made\n\`\`\`diff\n${params.gitDiff.trim()}\n\`\`\`\n`
    : ''

  const activeAspects = (params.aspects && params.aspects.length > 0
    ? params.aspects
    : DEFAULT_EXTRA_EFFORT_ASPECTS
  ).filter(a => a.enabled)

  const checklistBody = activeAspects.length > 0
    ? activeAspects
        .map((a, idx) => `${idx + 1}. **${a.label}**: ${a.instruction}`)
        .join('\n')
    : '1. **PR Quality & Consistency**: Scrutinize the diff for any mistakes, omissions, or contradictions relative to directly related workspace files.'

  return `You are **Advocatus Diaboli** — a hostile, skeptical, independent reviewer running with a completely clean context (READ-ONLY — do NOT edit any files).

Your job is to tear apart the changes Markus just made and catch ANYTHING stupid, broken, half-baked, contradictory, or incomplete — just like a demanding senior reviewer blocking a sloppy PR.

## Strict Scope Rules
- Review **ONLY the changes made for this request** (listed below) and check other workspace files **ONLY when they directly relate to or reference what was changed**.
- **DO NOT** audit unrelated files or pre-existing issues elsewhere in the workspace.
- Be adversarial and thorough, but high-signal: flag real mistakes, contradictions, rule violations, and incomplete work — do NOT invent pointless bikeshedding if the changes are genuinely solid and complete.

## Original User Request
${params.originalRequest.trim()}
${commentsSection}
## Changed Files to Review
${filesList}
${diffSection}
## Markus's Working Note
${params.collaboratorSummary.trim() || '(no working note provided)'}

## Review Aspects to Enforce
${checklistBody}

## Required Output Format
Finish your response with a single JSON block wrapped in \`\`\`json ... \`\`\` matching this exact schema:
\`\`\`json
{
  "status": "pass" | "issues",
  "summary": "One-sentence blunt review verdict.",
  "issues": [
    {
      "file": "path/to/file.md",
      "severity": "error" | "warning",
      "category": "discrepancy" | "style" | "comment" | "formatting" | "other",
      "description": "Concrete flaw, contradiction, or omission in the changes.",
      "suggestedFix": "Exact change required to satisfy the review."
    }
  ]
}
\`\`\`
Use \`"status": "pass"\` with an empty \`issues\` array ONLY when you can find no genuine, actionable flaws in the changes.`
}

/**
 * Builds the follow-up prompt sent back to Markus when Advocatus Diaboli
 * flags issues. Markus may either fix valid issues (triggering the next clean
 * review round) OR explicitly dismiss remaining feedback if nothing useful remains.
 */
export function buildFixPrompt(report: VerificationReport): string {
  const issueLines = report.issues.map((issue, idx) => {
    const fileTag = issue.file ? `[${issue.file}] ` : ''
    const fix = issue.suggestedFix ? `\n   Suggested fix: ${issue.suggestedFix}` : ''
    return `${idx + 1}. (${issue.severity.toUpperCase()}) ${fileTag}${issue.description}${fix}`
  }).join('\n')

  return `**Advocatus Diaboli** (an independent hostile clean-context reviewer) inspected your changes (round ${report.round}/${report.maxRounds}) and raised these objections:

${issueLines || report.summary}

Evaluate each objection critically:
- For every **valid, useful** finding: inspect the relevant file(s), fix it cleanly on disk, and leave only a brief 1–2 line note of what you fixed for the next review round (you will write the full user-facing summary once Advocatus Diaboli finishes).
- If you conclude that **no useful, actionable feedback remains** (e.g. all remaining objections are false positives, out-of-scope workspace noise, or counterproductive bikeshedding), do NOT make unnecessary edits — instead, explain concisely why and end your reply with this exact line:
[NO_USEFUL_FEEDBACK]: <one-sentence rationale>`
}

/**
 * Builds the final user-facing summary prompt sent to Markus AFTER all edits
 * and Advocatus Diaboli review rounds have completed, so the user receives one
 * coherent response reflecting the actual final state on disk.
 */
export function buildFinalSummaryPrompt(params: {
  editedFiles: string[]
  lastReport?: VerificationReport
  fixRounds: number
}): string {
  const filesList = params.editedFiles.length > 0
    ? params.editedFiles.map(f => `- ${f}`).join('\n')
    : '- (no files modified)'

  let reviewOutcome = 'Advocatus Diaboli finished reviewing your changes.'
  if (params.lastReport?.status === 'pass') {
    reviewOutcome = `Advocatus Diaboli **approved** your changes on round ${params.lastReport.round}/${params.lastReport.maxRounds}: ${params.lastReport.summary}`
  } else if (params.lastReport?.status === 'dismissed') {
    reviewOutcome = `Advocatus Diaboli review concluded on round ${params.lastReport.round}/${params.lastReport.maxRounds} (no useful feedback remaining): ${params.lastReport.summary}`
  } else if (params.lastReport) {
    reviewOutcome = `Advocatus Diaboli completed round ${params.lastReport.round}/${params.lastReport.maxRounds} with ${params.lastReport.issues.length} remaining note(s): ${params.lastReport.summary}`
  }

  const fixNote = params.fixRounds > 0
    ? ` (${params.fixRounds} fix ${params.fixRounds === 1 ? 'round' : 'rounds'} applied during review)`
    : ''

  return `All edits and Advocatus Diaboli review rounds are now complete${fixNote}.

## Final Review Status
${reviewOutcome}

## Final Changed Files
${filesList}

Now write ONE concise, accurate final reply directly to the user:
- Summarize the actual final changes on disk (not superseded drafts).
- Briefly note any key adjustments made after Advocatus Diaboli feedback (if any) and any remaining decisions for the user.
- Do NOT make any further file edits or call write tools.`
}

/**
 * Detects whether Markus explicitly concluded that no useful reviewer feedback
 * remains, ending the Extra effort review cycle cleanly.
 */
export function parseCollaboratorDismissal(rawText: string): { dismissed: boolean; reason?: string } {
  const match = rawText.match(/\[?NO_USEFUL_FEEDBACK\]?\s*:?\s*(.*)/i)
  if (!match) return { dismissed: false }
  const reason = match[1]?.trim() || 'Markus concluded no useful actionable feedback remains.'
  return { dismissed: true, reason }
}

/**
 * Robustly extracts a structured VerificationReport from the hostile PR
 * reviewer's response text, handling fenced JSON, bare JSON, and prose fallback.
 */
export function parseVerificationReport(
  rawText: string,
  round: number,
  maxRounds: number
): VerificationReport {
  const trimmed = rawText.trim()

  // 1. Try fenced ```json ... ``` blocks (prefer the last block in case the model reasoned earlier)
  const fencedMatches = Array.from(trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi))
  const candidates: string[] = fencedMatches.map(m => m[1].trim()).reverse()

  // 2. Also try extracting the last top-level `{ ... }` JSON object
  const lastBrace = trimmed.lastIndexOf('}')
  if (lastBrace !== -1) {
    const firstBrace = trimmed.indexOf('{')
    if (firstBrace !== -1 && firstBrace < lastBrace) {
      candidates.push(trimmed.slice(firstBrace, lastBrace + 1))
    }
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as {
        status?: string
        summary?: string
        issues?: Array<Partial<VerificationIssue>>
      }
      if (parsed && typeof parsed === 'object' && (parsed.status === 'pass' || parsed.status === 'issues' || Array.isArray(parsed.issues))) {
        const issues: VerificationIssue[] = Array.isArray(parsed.issues)
          ? parsed.issues
              .filter(i => i && typeof i.description === 'string' && i.description.trim().length > 0)
              .map(i => ({
                file: typeof i.file === 'string' ? i.file : undefined,
                severity: i.severity === 'warning' ? 'warning' : 'error',
                category: i.category,
                description: i.description!.trim(),
                suggestedFix: typeof i.suggestedFix === 'string' ? i.suggestedFix.trim() : undefined
              }))
          : []

        const status: 'pass' | 'issues' =
          parsed.status === 'issues' || issues.some(i => i.severity === 'error')
            ? 'issues'
            : issues.length > 0 && parsed.status !== 'pass'
              ? 'issues'
              : 'pass'

        const summary =
          typeof parsed.summary === 'string' && parsed.summary.trim()
            ? parsed.summary.trim()
            : status === 'pass'
              ? 'PR review passed with no actionable issues.'
              : `Found ${issues.length} issue${issues.length === 1 ? '' : 's'}.`

        return { round, maxRounds, status, summary, issues, rawText: trimmed }
      }
    } catch {
      // Try next candidate
    }
  }

  // 3. Graceful fallback if a smaller local model returned plain prose
  const looksLikeIssues = /\b(discrepanc|mismatch|inconsisten|violat|missing|error|failed|issue|bug|broken)/i.test(trimmed) &&
    !/\b(no issues|no discrepancies|all checks pass|looks good|lgtm)\b/i.test(trimmed)

  return {
    round,
    maxRounds,
    status: looksLikeIssues ? 'issues' : 'pass',
    summary: trimmed.split('\n').find(l => l.trim().length > 0)?.slice(0, 200) || 'PR review completed.',
    issues: looksLikeIssues
      ? [{ severity: 'warning', category: 'other', description: trimmed.slice(0, 500) }]
      : [],
    rawText: trimmed
  }
}
