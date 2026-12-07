/**
 * Unit tests for Markus Collaborator & Extra-Effort Hostile PR Reviewer prompt
 * builders, custom aspect injection, dismissal detection, and verdict parsing
 * (`electron/dsh/verifier.ts`).
 */

import { describe, it, expect } from 'vitest'
import {
  MARKUS_HARNESS_INSTRUCTIONS,
  buildCollaboratorPrompt,
  buildFinalSummaryPrompt,
  buildVerifierPrompt,
  buildFixPrompt,
  parseCollaboratorDismissal,
  parseVerificationReport
} from './verifier'

describe('dsh Advocatus Diaboli reviewer & Markus harness instructions', () => {
  it('identifies the collaborator as Markus and describes its live editor environment', () => {
    expect(MARKUS_HARNESS_INSTRUCTIONS).toContain('Your name is **Markus**')
    expect(MARKUS_HARNESS_INSTRUCTIONS).toContain('AGENTS.md')
    expect(MARKUS_HARNESS_INSTRUCTIONS).toContain('Advocatus Diaboli')
    expect(MARKUS_HARNESS_INSTRUCTIONS).toContain('<!-- COMMENT:')
  })

  it('instructs Markus to defer the final user summary when Advocatus Diaboli is enabled', () => {
    const prompt = buildCollaboratorPrompt({
      prompt: 'Update docs/guide.md',
      cwd: '/repo',
      verify: true
    })
    expect(prompt).toContain('Advocatus Diaboli review is ENABLED')
    expect(prompt).toContain('do NOT write a full final reply to the user yet')

    const summaryPrompt = buildFinalSummaryPrompt({
      editedFiles: ['docs/guide.md'],
      fixRounds: 1,
      lastReport: {
        round: 2,
        maxRounds: 2,
        status: 'pass',
        summary: 'All issues resolved.',
        issues: [],
        rawText: ''
      }
    })
    expect(summaryPrompt).toContain('docs/guide.md')
    expect(summaryPrompt).toContain('1 fix round applied')
    expect(summaryPrompt).toContain('Do NOT make any further file edits')
  })

  it('includes live activeDocumentComments (including unsaved notice) on normal chat prompts', () => {
    const prompt = buildCollaboratorPrompt({
      prompt: 'Can you look at my latest comment?',
      cwd: '/repo',
      activeFilePath: '/repo/index.md',
      activeFileIsDirty: true,
      activeDocumentComments: [
        {
          id: 'c9',
          highlightedText: 'Every',
          entries: [{ author: 'Tom', text: 'Is this verified?' }],
          filePath: '/repo/index.md'
        }
      ]
    })

    expect(prompt).toContain('Open Margin Comments in Active Document')
    expect(prompt).toContain('unsaved changes')
    expect(prompt).toContain('Highlighted text: "Every"')
    expect(prompt).toContain('Tom: Is this verified?')
  })

  it('builds a collaborator prompt including active file, selection, and margin comments', () => {
    const prompt = buildCollaboratorPrompt({
      prompt: 'Tighten this intro and fix the date mismatch',
      cwd: '/repo',
      activeFilePath: '/repo/docs/intro.md',
      workspaceFolders: ['/repo'],
      highlightedSelection: 'Launched in 2024.',
      comments: [
        {
          id: 'c1',
          highlightedText: 'Launched in 2024.',
          entries: [{ author: 'Tom', text: 'Check timeline.md — it says 2025' }],
          filePath: '/repo/docs/intro.md'
        }
      ]
    })

    expect(prompt).toContain('Your name is **Markus**')
    expect(prompt).toContain('/repo/docs/intro.md')
    expect(prompt).toContain('Launched in 2024.')
    expect(prompt).toContain('Tom: Check timeline.md — it says 2025')
    expect(prompt).toContain('Tighten this intro and fix the date mismatch')
  })

  it('builds a scoped hostile PR-reviewer prompt with diff and only enabled aspects', () => {
    const prompt = buildVerifierPrompt({
      originalRequest: 'Update release date to 2025',
      activeFilePath: '/repo/docs/intro.md',
      editedFiles: ['/repo/docs/intro.md'],
      gitDiff: '-Launched in 2024.\n+Launched in 2025.',
      collaboratorSummary: 'Updated intro.md to 2025.',
      aspects: [
        {
          id: 'custom-1',
          label: 'Finnish tone',
          description: 'Check natural Finnish',
          instruction: 'Ensure Finnish phrasing sounds natural.',
          enabled: true
        },
        {
          id: 'disabled-1',
          label: 'Disabled check',
          description: 'Should not appear',
          instruction: 'IGNORE ME',
          enabled: false
        }
      ]
    })

    expect(prompt).toContain('hostile')
    expect(prompt).toContain('READ-ONLY')
    expect(prompt).toContain('DO NOT** audit unrelated files')
    expect(prompt).toContain('Launched in 2025.')
    expect(prompt).toContain('**Finnish tone**')
    expect(prompt).not.toContain('IGNORE ME')
  })

  it('parses fenced JSON pass verdict cleanly', () => {
    const raw = `I inspected the diff and related timeline.md. Everything matches.

\`\`\`json
{
  "status": "pass",
  "summary": "All edits follow AGENTS.md and match timeline.md.",
  "issues": []
}
\`\`\``

    const report = parseVerificationReport(raw, 1, 4)
    expect(report.status).toBe('pass')
    expect(report.summary).toBe('All edits follow AGENTS.md and match timeline.md.')
    expect(report.issues).toEqual([])
    expect(report.round).toBe(1)
    expect(report.maxRounds).toBe(4)
  })

  it('parses issues verdict, builds fix prompt with NO_USEFUL_FEEDBACK option, and detects dismissal', () => {
    const raw = `\`\`\`json
{
  "status": "issues",
  "summary": "Found a date discrepancy in timeline.md.",
  "issues": [
    {
      "file": "docs/timeline.md",
      "severity": "error",
      "category": "discrepancy",
      "description": "timeline.md still lists launch year as 2024.",
      "suggestedFix": "Update timeline.md line 12 to 2025."
    }
  ]
}
\`\`\``

    const report = parseVerificationReport(raw, 1, 4)
    expect(report.status).toBe('issues')
    expect(report.issues).toHaveLength(1)

    const fixPrompt = buildFixPrompt(report)
    expect(fixPrompt).toContain('[docs/timeline.md]')
    expect(fixPrompt).toContain('[NO_USEFUL_FEEDBACK]')

    expect(parseCollaboratorDismissal('Fixed timeline.md cleanly.')).toEqual({ dismissed: false })
    expect(
      parseCollaboratorDismissal('Remaining point is out-of-scope.\n[NO_USEFUL_FEEDBACK]: Only stylistic nitpicks remain.')
    ).toEqual({
      dismissed: true,
      reason: 'Only stylistic nitpicks remain.'
    })
  })

  it('falls back gracefully when a local model returns prose instead of JSON', () => {
    const passProse = 'All checks pass. No discrepancies or style violations found.'
    expect(parseVerificationReport(passProse, 1, 4).status).toBe('pass')

    const issueProse = 'Found a discrepancy: chapter2.md still uses the old product name.'
    const issueReport = parseVerificationReport(issueProse, 1, 4)
    expect(issueReport.status).toBe('issues')
    expect(issueReport.issues).toHaveLength(1)
  })
})
