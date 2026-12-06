import { describe, it, expect } from 'vitest'
import { markdownParser, markdownSerializer, serializeMarkdownWithComments } from './markdown'
import { schema } from './schema'
import { extractComments, CommentThread } from '../lib/comments'

describe('Markdown Parser', () => {
  it('should parse plain text', () => {
    const doc = markdownParser.parse('Hello world')
    expect(doc).toBeDefined()
    expect(doc?.textContent).toBe('Hello world')
  })

  it('should parse headings', () => {
    const doc = markdownParser.parse('# Heading 1\n\n## Heading 2')
    expect(doc).toBeDefined()
    const h1 = doc?.firstChild
    expect(h1?.type.name).toBe('heading')
    expect(h1?.attrs.level).toBe(1)
  })

  it('should parse bold text', () => {
    const doc = markdownParser.parse('**bold text**')
    expect(doc).toBeDefined()
    const paragraph = doc?.firstChild
    const text = paragraph?.firstChild
    expect(text?.marks.some(m => m.type.name === 'strong')).toBe(true)
  })

  it('should parse italic text', () => {
    const doc = markdownParser.parse('*italic text*')
    expect(doc).toBeDefined()
    const paragraph = doc?.firstChild
    const text = paragraph?.firstChild
    expect(text?.marks.some(m => m.type.name === 'em')).toBe(true)
  })

  it('should parse code blocks', () => {
    const doc = markdownParser.parse('```javascript\nconst x = 1;\n```')
    expect(doc).toBeDefined()
    const codeBlock = doc?.firstChild
    expect(codeBlock?.type.name).toBe('code_block')
    expect(codeBlock?.attrs.language).toBe('javascript')
  })

  it('should parse bullet lists', () => {
    const doc = markdownParser.parse('- Item 1\n- Item 2')
    expect(doc).toBeDefined()
    const list = doc?.firstChild
    expect(list?.type.name).toBe('bullet_list')
  })

  it('should parse ordered lists', () => {
    const doc = markdownParser.parse('1. Item 1\n2. Item 2')
    expect(doc).toBeDefined()
    const list = doc?.firstChild
    expect(list?.type.name).toBe('ordered_list')
  })

  it('should parse blockquotes', () => {
    const doc = markdownParser.parse('> Quote text')
    expect(doc).toBeDefined()
    const quote = doc?.firstChild
    expect(quote?.type.name).toBe('blockquote')
  })

  it('should parse tables', () => {
    const markdown = `| Col1 | Col2 |
|------|------|
| A    | B    |`
    const doc = markdownParser.parse(markdown)
    expect(doc).toBeDefined()
    const table = doc?.firstChild
    expect(table?.type.name).toBe('table')
    // Check table structure: table > table_head > table_row > table_header
    const thead = table?.firstChild
    expect(thead?.type.name).toBe('table_head')
    const headerRow = thead?.firstChild
    expect(headerRow?.type.name).toBe('table_row')
    const headerCell = headerRow?.firstChild
    expect(headerCell?.type.name).toBe('table_header')
    expect(headerCell?.textContent).toBe('Col1')
  })

  it('should parse content after tables', () => {
    const markdown = `# Test

| Col1 | Col2 |
|------|------|
| A    | B    |

## After table

Some text.`
    const doc = markdownParser.parse(markdown)
    expect(doc).toBeDefined()
    expect(doc?.textContent).toContain('After table')
    expect(doc?.textContent).toContain('Some text')
  })

  it('should parse links', () => {
    const doc = markdownParser.parse('[Link text](https://example.com)')
    expect(doc).toBeDefined()
    const paragraph = doc?.firstChild
    const text = paragraph?.firstChild
    const linkMark = text?.marks.find(m => m.type.name === 'link')
    expect(linkMark).toBeDefined()
    expect(linkMark?.attrs.href).toBe('https://example.com')
  })

  it('should parse inline code', () => {
    const doc = markdownParser.parse('Use `code` here')
    expect(doc).toBeDefined()
    const paragraph = doc?.firstChild
    // Find the code text
    let foundCode = false
    paragraph?.forEach(node => {
      if (node.marks.some(m => m.type.name === 'code')) {
        foundCode = true
        expect(node.text).toBe('code')
      }
    })
    expect(foundCode).toBe(true)
  })
})

describe('Markdown Serializer', () => {
  it('should serialize headings', () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.heading.create({ level: 1 }, schema.text('Heading 1')),
      schema.nodes.heading.create({ level: 2 }, schema.text('Heading 2'))
    ])
    const markdown = markdownSerializer.serialize(doc)
    expect(markdown).toContain('# Heading 1')
    expect(markdown).toContain('## Heading 2')
  })

  it('should serialize bold text', () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.paragraph.create(null, [
        schema.text('bold', [schema.marks.strong.create()])
      ])
    ])
    const markdown = markdownSerializer.serialize(doc)
    expect(markdown).toContain('**bold**')
  })

  it('should serialize italic text', () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.paragraph.create(null, [
        schema.text('italic', [schema.marks.em.create()])
      ])
    ])
    const markdown = markdownSerializer.serialize(doc)
    expect(markdown).toContain('*italic*')
  })

  it('should serialize code blocks', () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.code_block.create({ language: 'typescript' }, schema.text('const x = 1'))
    ])
    const markdown = markdownSerializer.serialize(doc)
    expect(markdown).toContain('```typescript')
    expect(markdown).toContain('const x = 1')
    expect(markdown).toContain('```')
  })

  it('should serialize bullet lists', () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.bullet_list.create(null, [
        schema.nodes.list_item.create(null, [
          schema.nodes.paragraph.create(null, schema.text('Item 1'))
        ]),
        schema.nodes.list_item.create(null, [
          schema.nodes.paragraph.create(null, schema.text('Item 2'))
        ])
      ])
    ])
    const markdown = markdownSerializer.serialize(doc)
    expect(markdown).toContain('- Item 1')
    expect(markdown).toContain('- Item 2')
  })

  it('should serialize blockquotes', () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.blockquote.create(null, [
        schema.nodes.paragraph.create(null, schema.text('Quote'))
      ])
    ])
    const markdown = markdownSerializer.serialize(doc)
    expect(markdown).toContain('> Quote')
  })

  it('should serialize image_block as <img> tag', () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.image_block.create({
        src: 'doc/doc-1.jpg',
        alt: 'Photo',
        width: 'full',
        align: 'center'
      })
    ])
    const markdown = markdownSerializer.serialize(doc)
    expect(markdown).toContain('<img src="doc/doc-1.jpg" alt="Photo" />')
    // Full/center defaults should NOT include width/align attributes
    expect(markdown).not.toContain('width=')
    expect(markdown).not.toContain('align=')
  })

  it('should serialize image_block with width and align attributes', () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.image_block.create({
        src: 'doc/doc-2.png',
        alt: 'Diagram',
        width: 'half',
        align: 'left'
      })
    ])
    const markdown = markdownSerializer.serialize(doc)
    expect(markdown).toContain('<img src="doc/doc-2.png" alt="Diagram" width="50%" align="left" />')
  })

  it('should serialize image_block with quarter width and right align', () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.image_block.create({
        src: 'img.webp',
        alt: 'Icon',
        width: 'quarter',
        align: 'right'
      })
    ])
    const markdown = markdownSerializer.serialize(doc)
    expect(markdown).toContain('width="25%"')
    expect(markdown).toContain('align="right"')
  })

  it('should serialize tables', () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.table.create(null, [
        schema.nodes.table_head.create(null, [
          schema.nodes.table_row.create(null, [
            schema.nodes.table_header.create(null, schema.text('Header 1')),
            schema.nodes.table_header.create(null, schema.text('Header 2'))
          ])
        ]),
        schema.nodes.table_body.create(null, [
          schema.nodes.table_row.create(null, [
            schema.nodes.table_cell.create(null, schema.text('Cell 1')),
            schema.nodes.table_cell.create(null, schema.text('Cell 2'))
          ])
        ])
      ])
    ])
    const markdown = markdownSerializer.serialize(doc)
    expect(markdown).toContain('Header 1')
    expect(markdown).toContain('Header 2')
    expect(markdown).toContain('Cell 1')
    expect(markdown).toContain('Cell 2')
    expect(markdown).toContain('|')
    expect(markdown).toContain('---')
  })

  it('should serialize comment marks accurately inside lists and after links with zero offset drift', () => {
    const commentMark = schema.marks.comment.create({ commentId: 'c1' })
    const linkMark = schema.marks.link.create({ href: 'https://example.com' })
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.heading.create({ level: 2 }, schema.text('Conventions')),
      schema.nodes.bullet_list.create(null, [
        schema.nodes.list_item.create(null, [
          schema.nodes.paragraph.create(null, [
            schema.text('Analysis follows the standard', [linkMark]),
            schema.text(' — '),
            schema.text('Every', [commentMark]),
            schema.text(' transcript is analysed.')
          ])
        ])
      ])
    ])

    const threads = new Map<string, CommentThread>([
      ['c1', { id: 'c1', entries: [{ author: 'Tom', text: 'Is this verified?' }] }]
    ])

    const md = serializeMarkdownWithComments(doc, threads)
    expect(md).toContain('[Analysis follows the standard](https://example.com) — <!-- COMMENT: [{"Tom":"Is this verified?"}] -->Every<!-- /COMMENT --> transcript is analysed.')

    const extracted = extractComments(md)
    expect(extracted.comments).toHaveLength(1)
    expect(extracted.cleaned.slice(extracted.comments[0].startOffset, extracted.comments[0].endOffset)).toBe('Every')
    expect(extracted.comments[0].thread.entries).toEqual([{ author: 'Tom', text: 'Is this verified?' }])
  })
})
