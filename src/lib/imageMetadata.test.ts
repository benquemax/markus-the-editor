/**
 * Unit tests for Image Metadata Extraction & Lossless Editing (`imageMetadata.ts`).
 *
 * Covers byte size formatting, aspect ratio & megapixel math, PNG IHDR + tEXt +
 * UTF-8 iTXt round-trip editing, JPEG XMP APP1 lossless editing, and SVG
 * title/desc/metadata round-trip editing.
 */

import { describe, it, expect } from 'vitest'
import {
  computeAspectRatio,
  extractImageMetadata,
  formatByteSize,
  formatMegapixels,
  writeImageMetadata
} from './imageMetadata'

function buildMinimalPng(width: number, height: number, textKey?: string, textValue?: string): string {
  const chunks: Uint8Array[] = []
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  chunks.push(signature)

  const makeChunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length)
    const view = new DataView(out.buffer)
    view.setUint32(0, data.length, false)
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
    out.set(data, 8)
    return out
  }

  const ihdr = new Uint8Array(13)
  const ihdrView = new DataView(ihdr.buffer)
  ihdrView.setUint32(0, width, false)
  ihdrView.setUint32(4, height, false)
  ihdr[8] = 8
  ihdr[9] = 6
  chunks.push(makeChunk('IHDR', ihdr))

  if (textKey && textValue) {
    const keyBytes = Array.from(textKey).map(c => c.charCodeAt(0))
    const valBytes = Array.from(textValue).map(c => c.charCodeAt(0))
    chunks.push(makeChunk('tEXt', new Uint8Array([...keyBytes, 0, ...valBytes])))
  }

  chunks.push(makeChunk('IEND', new Uint8Array(0)))

  const total = chunks.reduce((sum, c) => sum + c.length, 0)
  const merged = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    merged.set(c, offset)
    offset += c.length
  }
  return Buffer.from(merged).toString('base64')
}

function buildMinimalJpeg(width: number, height: number): string {
  // SOI + SOF0 (8-bit, 3 components) + EOI
  const sof = new Uint8Array([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x11, 0x00,
    0xff, 0xd9
  ])
  return Buffer.from(sof).toString('base64')
}

describe('imageMetadata', () => {
  it('formats byte sizes cleanly across B, KB, and MB', () => {
    expect(formatByteSize(512)).toBe('512 B')
    expect(formatByteSize(1536)).toBe('1.50 KB')
    expect(formatByteSize(2 * 1024 * 1024)).toBe('2.00 MB')
  })

  it('computes simplified aspect ratios and megapixels', () => {
    expect(computeAspectRatio(1920, 1080)).toBe('16:9')
    expect(computeAspectRatio(800, 600)).toBe('4:3')
    expect(computeAspectRatio(512, 512)).toBe('1:1')
    expect(formatMegapixels(1920, 1080)).toBe('2.07 MP')
    expect(formatMegapixels(64, 64)).toContain('px')
  })

  it('extracts and losslessly edits PNG metadata including UTF-8 iTXt values', () => {
    const base64 = buildMinimalPng(1280, 720, 'Software', 'Markus Studio')
    const initial = extractImageMetadata({
      filePath: '/workspace/banner.png',
      mimeType: 'image/png',
      base64Data: base64
    })

    expect(initial.editable).toBe(true)
    expect(initial.width).toBe(1280)
    expect(initial.height).toBe(720)
    expect(initial.editableFields).toContainEqual({ label: 'Software', value: 'Markus Studio' })

    // Write ASCII + Finnish UTF-8 values back losslessly
    const updatedBase64 = writeImageMetadata({
      mimeType: 'image/png',
      base64Data: base64,
      fields: [
        { label: 'Title', value: 'Kesäkuva' },
        { label: 'Author', value: 'Matti Meikäläinen' },
        { label: 'Copyright', value: '2026 Markus' }
      ]
    })

    const reparsed = extractImageMetadata({
      filePath: '/workspace/banner.png',
      mimeType: 'image/png',
      base64Data: updatedBase64
    })

    expect(reparsed.width).toBe(1280)
    expect(reparsed.height).toBe(720)
    expect(reparsed.editableFields).toEqual([
      { label: 'Title', value: 'Kesäkuva' },
      { label: 'Author', value: 'Matti Meikäläinen' },
      { label: 'Copyright', value: '2026 Markus' }
    ])
  })

  it('losslessly writes and reads JPEG XMP metadata while preserving dimensions', () => {
    const base64 = buildMinimalJpeg(1600, 1200)
    const updatedBase64 = writeImageMetadata({
      mimeType: 'image/jpeg',
      base64Data: base64,
      fields: [
        { label: 'Title', value: 'Helsinki Skyline' },
        { label: 'Author', value: 'Tom' },
        { label: 'Keywords', value: 'finland, architecture' },
        { label: 'Location', value: 'Töölö' }
      ]
    })

    const reparsed = extractImageMetadata({
      filePath: '/workspace/photo.jpg',
      mimeType: 'image/jpeg',
      base64Data: updatedBase64
    })

    expect(reparsed.editable).toBe(true)
    expect(reparsed.width).toBe(1600)
    expect(reparsed.height).toBe(1200)
    expect(reparsed.editableFields).toContainEqual({ label: 'Title', value: 'Helsinki Skyline' })
    expect(reparsed.editableFields).toContainEqual({ label: 'Author', value: 'Tom' })
    expect(reparsed.editableFields).toContainEqual({ label: 'Keywords', value: 'finland, architecture' })
    expect(reparsed.editableFields).toContainEqual({ label: 'Location', value: 'Töölö' })
  })

  it('losslessly edits SVG title, description, and custom metadata properties', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><title>Demo</title><rect width="100" height="100"/><circle cx="50" cy="50" r="20"/></svg>'
    const base64 = Buffer.from(svg, 'utf-8').toString('base64')

    const updatedBase64 = writeImageMetadata({
      mimeType: 'image/svg+xml',
      base64Data: base64,
      fields: [
        { label: 'Title', value: 'Arkkitehtuuri' },
        { label: 'Description', value: 'Järjestelmäkaavio' },
        { label: 'Author', value: 'Markus' }
      ]
    })

    const reparsed = extractImageMetadata({
      filePath: '/workspace/demo.svg',
      mimeType: 'image/svg+xml',
      base64Data: updatedBase64
    })

    expect(reparsed.width).toBe(640)
    expect(reparsed.height).toBe(360)
    expect(reparsed.details).toContainEqual({ label: 'Vector Elements', value: '2' })
    expect(reparsed.editableFields).toEqual([
      { label: 'Title', value: 'Arkkitehtuuri' },
      { label: 'Description', value: 'Järjestelmäkaavio' },
      { label: 'Author', value: 'Markus' }
    ])
  })
})
