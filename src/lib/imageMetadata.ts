/**
 * Image Metadata Extraction & Lossless Editing Utilities
 *
 * Pure TypeScript parser and writer for image metadata. Runs identically in
 * both Electron desktop builds and standard web browsers with zero native or
 * third-party dependencies.
 *
 * Read support:
 * - PNG (`IHDR`, `pHYs`, `tEXt`, uncompressed UTF-8 `iTXt`)
 * - JPEG (`SOF`, `APP1` EXIF camera tags, `APP1` XMP metadata packet)
 * - GIF (`GIF87a`/`GIF89a` header), WebP (`VP8`/`VP8L`/`VP8X`), SVG (`<title>`, `<desc>`, `<metadata>`)
 *
 * Lossless edit support (preserves all pixel/image data & camera EXIF untouched):
 * - PNG: writes `tEXt` (ASCII) / `iTXt` (UTF-8) chunks with valid IEEE CRC-32 checksums before `IEND`
 * - JPEG: splices/replaces a standard `APP1` XMP RDF/XML packet right after SOI without modifying EXIF or scan data
 * - SVG: updates `<title>`, `<desc>`, and `<metadata data-markus="true">` cleanly
 */

export interface ImageMetadataEntry {
  label: string
  value: string
}

export interface ParsedImageMetadata {
  fileName: string
  filePath: string
  format: string
  mimeType: string
  byteSize: number
  formattedSize: string
  width?: number
  height?: number
  aspectRatio?: string
  megapixels?: string
  details: ImageMetadataEntry[]
  /** Read-only camera / container EXIF tags (e.g. Camera Make, ISO, Aperture) */
  embedded: ImageMetadataEntry[]
  /** Editable embedded metadata properties that round-trip cleanly into the image file */
  editableFields: ImageMetadataEntry[]
  /** True when the image format supports lossless embedded metadata writing */
  editable: boolean
}

const XMP_HEADER = 'http://ns.adobe.com/xap/1.0/\0'

/**
 * Returns true if Markus can losslessly write embedded metadata back into this MIME type.
 */
export function canEditImageMetadata(mimeType: string): boolean {
  return mimeType === 'image/png' || mimeType === 'image/jpeg' || mimeType === 'image/svg+xml'
}

/**
 * Decodes a base64 string into a Uint8Array safely in both browser and Node/Vitest.
 */
export function decodeBase64Bytes(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, '')
  if (!clean) return new Uint8Array(0)

  if (typeof atob === 'function') {
    const binary = atob(clean)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    return bytes
  }

  const buf = Buffer.from(clean, 'base64')
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
}

/**
 * Encodes a Uint8Array into a base64 string safely in both browser and Node/Vitest.
 */
export function encodeBase64Bytes(bytes: Uint8Array): string {
  if (bytes.length === 0) return ''

  if (typeof btoa === 'function') {
    // Chunk conversion to avoid call-stack overflow on large images
    let binary = ''
    const chunkSize = 0x8000
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const slice = bytes.subarray(i, i + chunkSize)
      binary += String.fromCharCode(...slice)
    }
    return btoa(binary)
  }

  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
}

/**
 * Formats a byte count into a readable string (B, KB, MB, GB).
 */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let val = bytes / 1024
  let unitIdx = 0
  while (val >= 1024 && unitIdx < units.length - 1) {
    val /= 1024
    unitIdx++
  }
  return `${val.toFixed(val >= 100 ? 0 : val >= 10 ? 1 : 2)} ${units[unitIdx]}`
}

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a))
  let y = Math.abs(Math.round(b))
  while (y !== 0) {
    const t = y
    y = x % y
    x = t
  }
  return x || 1
}

/**
 * Computes a human-friendly aspect ratio such as "16:9" or "1.78:1".
 */
export function computeAspectRatio(width: number, height: number): string {
  if (width <= 0 || height <= 0) return '—'
  const divisor = gcd(width, height)
  const w = Math.round(width / divisor)
  const h = Math.round(height / divisor)
  if (w <= 32 && h <= 32) {
    return `${w}:${h}`
  }
  const decimal = (width / height).toFixed(2)
  return `${decimal}:1`
}

/**
 * Formats megapixels for an image's natural dimensions.
 */
export function formatMegapixels(width: number, height: number): string {
  if (width <= 0 || height <= 0) return '—'
  const mp = (width * height) / 1_000_000
  if (mp < 0.01) return `${(width * height).toLocaleString()} px`
  return `${mp.toFixed(2)} MP`
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = ''
  const end = Math.min(bytes.length, offset + length)
  for (let i = offset; i < end; i++) {
    const c = bytes[i]
    if (c === 0) break
    out += String.fromCharCode(c)
  }
  return out.trim()
}

function readU16(bytes: Uint8Array, offset: number, littleEndian: boolean): number {
  if (offset + 2 > bytes.length) return 0
  return littleEndian
    ? bytes[offset] | (bytes[offset + 1] << 8)
    : (bytes[offset] << 8) | bytes[offset + 1]
}

function readU32(bytes: Uint8Array, offset: number, littleEndian: boolean): number {
  if (offset + 4 > bytes.length) return 0
  if (littleEndian) {
    return (
      bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)
    ) >>> 0
  }
  return (
    (bytes[offset] << 24) |
    (bytes[offset + 1] << 16) |
    (bytes[offset + 2] << 8) |
    bytes[offset + 3]
  ) >>> 0
}

function writeU32BE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff
  target[offset + 1] = (value >>> 16) & 0xff
  target[offset + 2] = (value >>> 8) & 0xff
  target[offset + 3] = value & 0xff
}

// Lazy-initialized IEEE 802.3 CRC-32 lookup table for PNG chunk integrity
let crcTable: Uint32Array | null = null
function computeCrc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256)
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
      }
      crcTable[n] = c >>> 0
    }
  }
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0)
  const merged = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    merged.set(part, offset)
    offset += part.length
  }
  return merged
}

function buildPngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length)
  writeU32BE(chunk, 0, data.length)
  for (let i = 0; i < 4; i++) {
    chunk[4 + i] = type.charCodeAt(i)
  }
  chunk.set(data, 8)
  const crc = computeCrc32(chunk.subarray(4, 8 + data.length))
  writeU32BE(chunk, 8 + data.length, crc)
  return chunk
}

const PNG_COLOR_TYPES: Record<number, string> = {
  0: 'Grayscale',
  2: 'RGB',
  3: 'Indexed Palette',
  4: 'Grayscale + Alpha',
  6: 'RGBA (Truecolor + Alpha)'
}

function parsePngMetadata(bytes: Uint8Array): {
  width?: number
  height?: number
  details: ImageMetadataEntry[]
  embedded: ImageMetadataEntry[]
  editableFields: ImageMetadataEntry[]
} {
  const details: ImageMetadataEntry[] = []
  const editableFields: ImageMetadataEntry[] = []
  let width: number | undefined
  let height: number | undefined

  if (bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) {
    return { details, embedded: [], editableFields }
  }

  const decoder = new TextDecoder('utf-8')
  let offset = 8
  while (offset + 8 <= bytes.length) {
    const length = readU32(bytes, offset, false)
    const type = readAscii(bytes, offset + 4, 4)
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    if (dataEnd > bytes.length) break

    if (type === 'IHDR' && length >= 13) {
      width = readU32(bytes, dataStart, false)
      height = readU32(bytes, dataStart + 4, false)
      const bitDepth = bytes[dataStart + 8]
      const colorType = bytes[dataStart + 9]
      const interlace = bytes[dataStart + 12]

      details.push({ label: 'Color Space', value: PNG_COLOR_TYPES[colorType] || `Type ${colorType}` })
      details.push({ label: 'Bit Depth', value: `${bitDepth}-bit` })
      if (interlace === 1) {
        details.push({ label: 'Interlacing', value: 'Adam7 interlaced' })
      }
    } else if (type === 'pHYs' && length === 9) {
      const ppuX = readU32(bytes, dataStart, false)
      const ppuY = readU32(bytes, dataStart + 4, false)
      const unit = bytes[dataStart + 8]
      if (unit === 1 && ppuX > 0 && ppuY > 0) {
        const dpiX = Math.round(ppuX * 0.0254)
        const dpiY = Math.round(ppuY * 0.0254)
        details.push({ label: 'Resolution', value: dpiX === dpiY ? `${dpiX} DPI` : `${dpiX} × ${dpiY} DPI` })
      }
    } else if (type === 'tEXt' && length > 1 && editableFields.length < 32) {
      let nulIdx = -1
      for (let i = dataStart; i < dataEnd; i++) {
        if (bytes[i] === 0) {
          nulIdx = i
          break
        }
      }
      if (nulIdx > dataStart && nulIdx < dataEnd) {
        const key = readAscii(bytes, dataStart, nulIdx - dataStart)
        const val = readAscii(bytes, nulIdx + 1, dataEnd - nulIdx - 1)
        if (key) {
          editableFields.push({ label: key, value: val })
        }
      }
    } else if (type === 'iTXt' && length > 5 && editableFields.length < 32) {
      // iTXt layout: keyword\0 compressionFlag(1) compressionMethod(1) langTag\0 translatedKeyword\0 text(UTF-8)
      let nul1 = -1
      for (let i = dataStart; i < dataEnd; i++) {
        if (bytes[i] === 0) {
          nul1 = i
          break
        }
      }
      if (nul1 > dataStart && nul1 + 3 < dataEnd) {
        const key = readAscii(bytes, dataStart, nul1 - dataStart)
        const compressionFlag = bytes[nul1 + 1]
        if (compressionFlag === 0) {
          let cursor = nul1 + 3
          // skip language tag\0
          while (cursor < dataEnd && bytes[cursor] !== 0) cursor++
          cursor++
          // skip translated keyword\0
          while (cursor < dataEnd && bytes[cursor] !== 0) cursor++
          cursor++
          if (cursor <= dataEnd && key) {
            const val = decoder.decode(bytes.subarray(cursor, dataEnd)).trim()
            editableFields.push({ label: key, value: val })
          }
        }
      }
    } else if (type === 'IEND') {
      break
    }

    offset = dataEnd + 4
  }

  return { width, height, details, embedded: [], editableFields }
}

function isPrintableAscii(str: string): boolean {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i)
    if (code < 0x20 || code > 0x7e) return false
  }
  return true
}

function writePngMetadata(bytes: Uint8Array, fields: ImageMetadataEntry[]): Uint8Array {
  if (bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) {
    return bytes
  }

  const encoder = new TextEncoder()
  const preservedChunks: Uint8Array[] = [bytes.subarray(0, 8)]
  let iendChunk: Uint8Array | null = null

  let offset = 8
  while (offset + 8 <= bytes.length) {
    const length = readU32(bytes, offset, false)
    const type = readAscii(bytes, offset + 4, 4)
    const chunkEnd = offset + 12 + length
    if (chunkEnd > bytes.length) break

    const rawChunk = bytes.subarray(offset, chunkEnd)
    if (type === 'IEND') {
      iendChunk = rawChunk
      break
    }
    // Strip existing tEXt / uncompressed iTXt chunks; keep compressed iTXt and all image chunks untouched
    if (type === 'tEXt') {
      offset = chunkEnd
      continue
    }
    if (type === 'iTXt') {
      let nul1 = -1
      for (let i = offset + 8; i < offset + 8 + length; i++) {
        if (bytes[i] === 0) {
          nul1 = i
          break
        }
      }
      if (nul1 !== -1 && nul1 + 1 < offset + 8 + length && bytes[nul1 + 1] === 0) {
        offset = chunkEnd
        continue
      }
    }

    preservedChunks.push(rawChunk)
    offset = chunkEnd
  }

  // Encode updated metadata fields right before IEND
  for (const field of fields) {
    const rawKey = field.label.replace(/[\0\r\n]/g, '').trim().slice(0, 79)
    const val = field.value
    if (!rawKey) continue

    // PNG keywords must be 1-79 Latin-1 characters
    const safeKey = rawKey.replace(/[^\x20-\x7e]/g, '_')
    const keyBytes = encoder.encode(safeKey)

    if (isPrintableAscii(val)) {
      const valBytes = encoder.encode(val)
      const data = new Uint8Array(keyBytes.length + 1 + valBytes.length)
      data.set(keyBytes, 0)
      data[keyBytes.length] = 0
      data.set(valBytes, keyBytes.length + 1)
      preservedChunks.push(buildPngChunk('tEXt', data))
    } else {
      // Uncompressed UTF-8 iTXt preserves accented/Unicode characters losslessly
      const valBytes = encoder.encode(val)
      const data = new Uint8Array(keyBytes.length + 5 + valBytes.length)
      data.set(keyBytes, 0)
      data[keyBytes.length] = 0 // keyword terminator
      data[keyBytes.length + 1] = 0 // compression flag = uncompressed
      data[keyBytes.length + 2] = 0 // compression method
      data[keyBytes.length + 3] = 0 // empty language tag terminator
      data[keyBytes.length + 4] = 0 // empty translated keyword terminator
      data.set(valBytes, keyBytes.length + 5)
      preservedChunks.push(buildPngChunk('iTXt', data))
    }
  }

  preservedChunks.push(iendChunk ?? buildPngChunk('IEND', new Uint8Array(0)))
  return concatBytes(preservedChunks)
}

const EXIF_ORIENTATIONS: Record<number, string> = {
  1: 'Normal (1)',
  2: 'Flipped horizontal (2)',
  3: 'Rotated 180° (3)',
  4: 'Flipped vertical (4)',
  5: 'Transposed (5)',
  6: 'Rotated 90° CW (6)',
  7: 'Transversed (7)',
  8: 'Rotated 90° CCW (8)'
}

function readExifString(
  bytes: Uint8Array,
  tiffStart: number,
  entryOffset: number,
  count: number,
  littleEndian: boolean
): string {
  if (count <= 0) return ''
  const dataOffset = count <= 4
    ? entryOffset + 8
    : tiffStart + readU32(bytes, entryOffset + 8, littleEndian)
  if (dataOffset < 0 || dataOffset >= bytes.length) return ''
  return readAscii(bytes, dataOffset, Math.min(count, 200))
}

function readExifRational(
  bytes: Uint8Array,
  tiffStart: number,
  entryOffset: number,
  littleEndian: boolean
): [number, number] | null {
  const dataOffset = tiffStart + readU32(bytes, entryOffset + 8, littleEndian)
  if (dataOffset < 0 || dataOffset + 8 > bytes.length) return null
  const num = readU32(bytes, dataOffset, littleEndian)
  const den = readU32(bytes, dataOffset + 4, littleEndian)
  if (den === 0) return null
  return [num, den]
}

function parseExifBlock(bytes: Uint8Array, tiffStart: number, embedded: ImageMetadataEntry[]): void {
  if (tiffStart + 8 > bytes.length) return
  const byteOrder = readAscii(bytes, tiffStart, 2)
  const littleEndian = byteOrder === 'II'
  if (!littleEndian && byteOrder !== 'MM') return

  const magic = readU16(bytes, tiffStart + 2, littleEndian)
  if (magic !== 42) return

  const firstIfdOffset = readU32(bytes, tiffStart + 4, littleEndian)
  const ifd0Start = tiffStart + firstIfdOffset
  if (ifd0Start + 2 > bytes.length) return

  let exifIfdOffset: number | null = null

  const parseIfd = (ifdStart: number, isExifSub: boolean) => {
    if (ifdStart + 2 > bytes.length) return
    const count = readU16(bytes, ifdStart, littleEndian)
    for (let i = 0; i < count; i++) {
      const entryOffset = ifdStart + 2 + i * 12
      if (entryOffset + 12 > bytes.length) break
      const tag = readU16(bytes, entryOffset, littleEndian)
      const valCount = readU32(bytes, entryOffset + 4, littleEndian)

      if (!isExifSub) {
        if (tag === 0x010f) {
          const val = readExifString(bytes, tiffStart, entryOffset, valCount, littleEndian)
          if (val) embedded.push({ label: 'Camera Make', value: val })
        } else if (tag === 0x0110) {
          const val = readExifString(bytes, tiffStart, entryOffset, valCount, littleEndian)
          if (val) embedded.push({ label: 'Camera Model', value: val })
        } else if (tag === 0x0112) {
          const orient = readU16(bytes, entryOffset + 8, littleEndian)
          if (EXIF_ORIENTATIONS[orient]) {
            embedded.push({ label: 'Orientation', value: EXIF_ORIENTATIONS[orient] })
          }
        } else if (tag === 0x0131) {
          const val = readExifString(bytes, tiffStart, entryOffset, valCount, littleEndian)
          if (val) embedded.push({ label: 'Software', value: val })
        } else if (tag === 0x0132) {
          const val = readExifString(bytes, tiffStart, entryOffset, valCount, littleEndian)
          if (val) embedded.push({ label: 'Modified', value: val })
        } else if (tag === 0x8769) {
          exifIfdOffset = readU32(bytes, entryOffset + 8, littleEndian)
        }
      } else {
        if (tag === 0x9003) {
          const val = readExifString(bytes, tiffStart, entryOffset, valCount, littleEndian)
          if (val) embedded.push({ label: 'Date Taken', value: val })
        } else if (tag === 0x829a) {
          const rat = readExifRational(bytes, tiffStart, entryOffset, littleEndian)
          if (rat) {
            const [n, d] = rat
            const val = n < d ? `1/${Math.round(d / Math.max(1, n))}s` : `${(n / d).toFixed(2)}s`
            embedded.push({ label: 'Exposure', value: val })
          }
        } else if (tag === 0x829d) {
          const rat = readExifRational(bytes, tiffStart, entryOffset, littleEndian)
          if (rat) {
            embedded.push({ label: 'Aperture', value: `f/${(rat[0] / rat[1]).toFixed(1)}` })
          }
        } else if (tag === 0x8827) {
          const iso = readU16(bytes, entryOffset + 8, littleEndian)
          if (iso > 0) embedded.push({ label: 'ISO', value: String(iso) })
        } else if (tag === 0x920a) {
          const rat = readExifRational(bytes, tiffStart, entryOffset, littleEndian)
          if (rat) {
            embedded.push({ label: 'Focal Length', value: `${Math.round(rat[0] / rat[1])} mm` })
          }
        }
      }
    }
  }

  parseIfd(ifd0Start, false)
  if (exifIfdOffset !== null) {
    parseIfd(tiffStart + exifIfdOffset, true)
  }
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function unescapeXml(str: string): string {
  return str
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&')
}

function parseXmpXml(xml: string, editableFields: ImageMetadataEntry[]): void {
  // Standard Dublin Core tags
  const dcTags: Array<{ tag: string; label: string }> = [
    { tag: 'dc:title', label: 'Title' },
    { tag: 'dc:description', label: 'Description' },
    { tag: 'dc:creator', label: 'Author' },
    { tag: 'dc:rights', label: 'Copyright' },
    { tag: 'dc:subject', label: 'Keywords' }
  ]

  for (const { tag, label } of dcTags) {
    const blockMatch = xml.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i'))
    if (!blockMatch) continue
    const liMatches = Array.from(blockMatch[1].matchAll(/<rdf:li\b[^>]*>([\s\S]*?)<\/rdf:li>/gi))
    const val = liMatches.length > 0
      ? liMatches.map(m => unescapeXml(m[1].trim())).filter(Boolean).join(', ')
      : unescapeXml(blockMatch[1].replace(/<[^>]+>/g, '').trim())
    if (val) {
      editableFields.push({ label, value: val })
    }
  }

  // Custom Markus properties inside XMP
  const customRe = /<markus:prop\s+name="([^"]+)"\s+value="([^"]*)"\s*\/>/gi
  let match: RegExpExecArray | null
  while ((match = customRe.exec(xml)) !== null) {
    const label = unescapeXml(match[1])
    const value = unescapeXml(match[2])
    if (label) {
      editableFields.push({ label, value })
    }
  }
}

function buildXmpXml(fields: ImageMetadataEntry[]): string {
  const dcLines: string[] = []
  const customLines: string[] = []

  for (const field of fields) {
    const key = field.label.trim()
    const val = field.value
    if (!key) continue
    const lower = key.toLowerCase()
    if (lower === 'title') {
      dcLines.push(`      <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${escapeXml(val)}</rdf:li></rdf:Alt></dc:title>`)
    } else if (lower === 'description') {
      dcLines.push(`      <dc:description><rdf:Alt><rdf:li xml:lang="x-default">${escapeXml(val)}</rdf:li></rdf:Alt></dc:description>`)
    } else if (lower === 'author' || lower === 'creator') {
      dcLines.push(`      <dc:creator><rdf:Seq><rdf:li>${escapeXml(val)}</rdf:li></rdf:Seq></dc:creator>`)
    } else if (lower === 'copyright' || lower === 'rights') {
      dcLines.push(`      <dc:rights><rdf:Alt><rdf:li xml:lang="x-default">${escapeXml(val)}</rdf:li></rdf:Alt></dc:rights>`)
    } else if (lower === 'keywords' || lower === 'subject') {
      const items = val.split(',').map(s => s.trim()).filter(Boolean)
      const liXml = items.map(item => `<rdf:li>${escapeXml(item)}</rdf:li>`).join('')
      dcLines.push(`      <dc:subject><rdf:Bag>${liXml}</rdf:Bag></dc:subject>`)
    } else {
      customLines.push(`      <markus:prop name="${escapeXml(key)}" value="${escapeXml(val)}" />`)
    }
  }

  return [
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">',
    '  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    '    <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:markus="https://markus-editor.local/ns/1.0/">',
    ...dcLines,
    ...customLines,
    '    </rdf:Description>',
    '  </rdf:RDF>',
    '</x:xmpmeta>'
  ].join('\n')
}

function isXmpSegment(bytes: Uint8Array, dataStart: number, dataLen: number): boolean {
  if (dataLen < XMP_HEADER.length) return false
  for (let i = 0; i < XMP_HEADER.length; i++) {
    if (bytes[dataStart + i] !== XMP_HEADER.charCodeAt(i)) return false
  }
  return true
}

function parseJpegMetadata(bytes: Uint8Array): {
  width?: number
  height?: number
  details: ImageMetadataEntry[]
  embedded: ImageMetadataEntry[]
  editableFields: ImageMetadataEntry[]
} {
  const details: ImageMetadataEntry[] = []
  const embedded: ImageMetadataEntry[] = []
  const editableFields: ImageMetadataEntry[] = []
  let width: number | undefined
  let height: number | undefined

  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return { details, embedded, editableFields }
  }

  const decoder = new TextDecoder('utf-8')
  let offset = 2
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) break
    const marker = bytes[offset + 1]
    if (marker === 0xd9 || marker === 0xda) break

    const segLength = readU16(bytes, offset + 2, false)
    if (segLength < 2 || offset + 2 + segLength > bytes.length) break

    if ((marker === 0xc0 || marker === 0xc1 || marker === 0xc2) && segLength >= 8) {
      const precision = bytes[offset + 4]
      height = readU16(bytes, offset + 5, false)
      width = readU16(bytes, offset + 7, false)
      const components = bytes[offset + 9]
      const colorSpace =
        components === 1 ? 'Grayscale' :
        components === 3 ? 'YCbCr (RGB)' :
        components === 4 ? 'CMYK' : `${components} channels`
      details.push({ label: 'Color Space', value: colorSpace })
      details.push({ label: 'Bit Depth', value: `${precision}-bit` })
      if (marker === 0xc2) {
        details.push({ label: 'Encoding', value: 'Progressive JPEG' })
      }
    } else if (marker === 0xe1 && segLength >= 14) {
      const dataStart = offset + 4
      const dataLen = segLength - 2
      if (readAscii(bytes, dataStart, 4) === 'Exif') {
        parseExifBlock(bytes, offset + 10, embedded)
      } else if (isXmpSegment(bytes, dataStart, dataLen)) {
        const xml = decoder.decode(bytes.subarray(dataStart + XMP_HEADER.length, dataStart + dataLen))
        parseXmpXml(xml, editableFields)
      }
    }

    offset += 2 + segLength
  }

  return { width, height, details, embedded, editableFields }
}

function writeJpegMetadata(bytes: Uint8Array, fields: ImageMetadataEntry[]): Uint8Array {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return bytes
  }

  const parts: Uint8Array[] = [bytes.subarray(0, 2)] // SOI marker

  // Build new APP1 XMP segment if there is at least one non-empty field
  const nonEmptyFields = fields.filter(f => f.label.trim().length > 0)
  if (nonEmptyFields.length > 0) {
    const encoder = new TextEncoder()
    const payload = encoder.encode(XMP_HEADER + buildXmpXml(nonEmptyFields))
    const segLen = payload.length + 2
    if (segLen <= 0xffff) {
      const seg = new Uint8Array(4 + payload.length)
      seg[0] = 0xff
      seg[1] = 0xe1
      seg[2] = (segLen >>> 8) & 0xff
      seg[3] = segLen & 0xff
      seg.set(payload, 4)
      parts.push(seg)
    }
  }

  // Copy all original segments intact except any previous XMP APP1 packet
  let offset = 2
  while (offset + 2 <= bytes.length) {
    if (bytes[offset] !== 0xff) {
      parts.push(bytes.subarray(offset))
      break
    }
    const marker = bytes[offset + 1]
    // SOS (start of compressed scan) or EOI: copy the entire remainder verbatim
    if (marker === 0xda || marker === 0xd9) {
      parts.push(bytes.subarray(offset))
      break
    }
    if (offset + 4 > bytes.length) {
      parts.push(bytes.subarray(offset))
      break
    }
    const segLength = readU16(bytes, offset + 2, false)
    const segEnd = offset + 2 + segLength
    if (segLength < 2 || segEnd > bytes.length) {
      parts.push(bytes.subarray(offset))
      break
    }

    const isOldXmp = marker === 0xe1 && isXmpSegment(bytes, offset + 4, segLength - 2)
    if (!isOldXmp) {
      parts.push(bytes.subarray(offset, segEnd))
    }
    offset = segEnd
  }

  return concatBytes(parts)
}

function parseGifMetadata(bytes: Uint8Array): {
  width?: number
  height?: number
  details: ImageMetadataEntry[]
  embedded: ImageMetadataEntry[]
  editableFields: ImageMetadataEntry[]
} {
  const details: ImageMetadataEntry[] = []
  if (bytes.length < 13) return { details, embedded: [], editableFields: [] }
  const sig = readAscii(bytes, 0, 6)
  if (sig !== 'GIF87a' && sig !== 'GIF89a') return { details, embedded: [], editableFields: [] }

  const width = readU16(bytes, 6, true)
  const height = readU16(bytes, 8, true)
  const packed = bytes[10]
  const colorRes = ((packed >> 4) & 0x07) + 1
  details.push({ label: 'GIF Version', value: sig })
  details.push({ label: 'Color Depth', value: `${colorRes}-bit per channel` })
  return { width, height, details, embedded: [], editableFields: [] }
}

function parseWebpMetadata(bytes: Uint8Array): {
  width?: number
  height?: number
  details: ImageMetadataEntry[]
  embedded: ImageMetadataEntry[]
  editableFields: ImageMetadataEntry[]
} {
  const details: ImageMetadataEntry[] = []
  if (bytes.length < 20) return { details, embedded: [], editableFields: [] }
  if (readAscii(bytes, 0, 4) !== 'RIFF' || readAscii(bytes, 8, 4) !== 'WEBP') {
    return { details, embedded: [], editableFields: [] }
  }

  const chunk = readAscii(bytes, 12, 4)
  if (chunk === 'VP8 ') {
    details.push({ label: 'Compression', value: 'Lossy (VP8)' })
  } else if (chunk === 'VP8L') {
    details.push({ label: 'Compression', value: 'Lossless (VP8L)' })
  } else if (chunk === 'VP8X' && bytes.length >= 30) {
    const flags = bytes[20]
    const hasAlpha = Boolean(flags & 0x10)
    const isAnimated = Boolean(flags & 0x02)
    details.push({ label: 'Compression', value: 'Extended WebP (VP8X)' })
    if (hasAlpha) details.push({ label: 'Transparency', value: 'Alpha channel' })
    if (isAnimated) details.push({ label: 'Animation', value: 'Animated' })
  }

  return { details, embedded: [], editableFields: [] }
}

function parseSvgMetadata(bytes: Uint8Array): {
  width?: number
  height?: number
  details: ImageMetadataEntry[]
  embedded: ImageMetadataEntry[]
  editableFields: ImageMetadataEntry[]
} {
  const details: ImageMetadataEntry[] = []
  const editableFields: ImageMetadataEntry[] = []
  let text = ''
  try {
    text = new TextDecoder('utf-8').decode(bytes)
  } catch {
    return { details, embedded: [], editableFields }
  }

  const svgTag = text.match(/<svg\b[^>]*>/i)?.[0] || ''
  const viewBox = svgTag.match(/\bviewBox=["']([^"']+)["']/i)?.[1]
  const widthAttr = svgTag.match(/\bwidth=["']([^"']+)["']/i)?.[1]
  const heightAttr = svgTag.match(/\bheight=["']([^"']+)["']/i)?.[1]
  const titleMatch = text.match(/<title>([\s\S]*?)<\/title>/i)?.[1]?.trim()
  const descMatch = text.match(/<desc>([\s\S]*?)<\/desc>/i)?.[1]?.trim()

  details.push({ label: 'Vector Format', value: 'Scalable Vector Graphics (XML)' })
  if (viewBox) {
    details.push({ label: 'ViewBox', value: viewBox })
  }
  const elements = (text.match(/<(path|rect|circle|ellipse|line|polygon|polyline|text|g)\b/gi) || []).length
  if (elements > 0) {
    details.push({ label: 'Vector Elements', value: String(elements) })
  }

  if (titleMatch) {
    editableFields.push({ label: 'Title', value: unescapeXml(titleMatch) })
  }
  if (descMatch) {
    editableFields.push({ label: 'Description', value: unescapeXml(descMatch) })
  }

  // Parse Markus <metadata data-markus="true"><meta name="..." content="..."/></metadata>
  const metaBlock = text.match(/<metadata\b[^>]*data-markus=["']true["'][^>]*>([\s\S]*?)<\/metadata>/i)?.[1]
  if (metaBlock) {
    const metaRe = /<meta\s+name="([^"]+)"\s+content="([^"]*)"\s*\/>/gi
    let match: RegExpExecArray | null
    while ((match = metaRe.exec(metaBlock)) !== null) {
      editableFields.push({
        label: unescapeXml(match[1]),
        value: unescapeXml(match[2])
      })
    }
  }

  const parsePx = (v?: string): number | undefined => {
    if (!v) return undefined
    const n = parseFloat(v)
    return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined
  }

  let width = parsePx(widthAttr)
  let height = parsePx(heightAttr)
  if ((!width || !height) && viewBox) {
    const parts = viewBox.trim().split(/[\s,]+/).map(Number)
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      width = width ?? Math.round(parts[2])
      height = height ?? Math.round(parts[3])
    }
  }

  return { width, height, details, embedded: [], editableFields }
}

function writeSvgMetadata(bytes: Uint8Array, fields: ImageMetadataEntry[]): Uint8Array {
  let text = ''
  try {
    text = new TextDecoder('utf-8').decode(bytes)
  } catch {
    return bytes
  }

  const openMatch = text.match(/<svg\b[^>]*>/i)
  if (!openMatch || openMatch.index === undefined) {
    return bytes
  }

  // Remove existing top-level <title>, <desc>, and Markus <metadata> tags
  let cleaned = text
    .replace(/\n?\s*<title>[\s\S]*?<\/title>/i, '')
    .replace(/\n?\s*<desc>[\s\S]*?<\/desc>/i, '')
    .replace(/\n?\s*<metadata\b[^>]*data-markus=["']true["'][^>]*>[\s\S]*?<\/metadata>/i, '')

  const newOpenMatch = cleaned.match(/<svg\b[^>]*>/i)
  if (!newOpenMatch || newOpenMatch.index === undefined) {
    return bytes
  }

  let titleVal: string | null = null
  let descVal: string | null = null
  const customMeta: ImageMetadataEntry[] = []

  for (const field of fields) {
    const key = field.label.trim()
    if (!key) continue
    const lower = key.toLowerCase()
    if (lower === 'title' && titleVal === null) {
      titleVal = field.value
    } else if (lower === 'description' && descVal === null) {
      descVal = field.value
    } else {
      customMeta.push({ label: key, value: field.value })
    }
  }

  const inserted: string[] = []
  if (titleVal !== null && titleVal !== '') {
    inserted.push(`  <title>${escapeXml(titleVal)}</title>`)
  }
  if (descVal !== null && descVal !== '') {
    inserted.push(`  <desc>${escapeXml(descVal)}</desc>`)
  }
  if (customMeta.length > 0) {
    const inner = customMeta
      .map(m => `    <meta name="${escapeXml(m.label)}" content="${escapeXml(m.value)}" />`)
      .join('\n')
    inserted.push(`  <metadata data-markus="true">\n${inner}\n  </metadata>`)
  }

  if (inserted.length > 0) {
    const insertAt = newOpenMatch.index + newOpenMatch[0].length
    cleaned = cleaned.slice(0, insertAt) + '\n' + inserted.join('\n') + cleaned.slice(insertAt)
  }

  return new TextEncoder().encode(cleaned)
}

/**
 * Writes updated metadata fields losslessly back into a base64-encoded image
 * (PNG, JPEG, or SVG) and returns the new base64 string.
 */
export function writeImageMetadata(params: {
  mimeType: string
  base64Data: string
  fields: ImageMetadataEntry[]
}): string {
  const { mimeType, base64Data, fields } = params
  if (!canEditImageMetadata(mimeType)) {
    return base64Data
  }

  const bytes = decodeBase64Bytes(base64Data)
  let updated: Uint8Array = bytes

  if (mimeType === 'image/png') {
    updated = writePngMetadata(bytes, fields)
  } else if (mimeType === 'image/jpeg') {
    updated = writeJpegMetadata(bytes, fields)
  } else if (mimeType === 'image/svg+xml') {
    updated = writeSvgMetadata(bytes, fields)
  }

  return encodeBase64Bytes(updated)
}

/**
 * Extracts complete image metadata combining file path, MIME type, raw binary
 * headers/EXIF/XMP/tEXt tags, and optional rendered DOM natural dimensions.
 */
export function extractImageMetadata(params: {
  filePath: string
  mimeType: string
  base64Data: string
  naturalWidth?: number
  naturalHeight?: number
}): ParsedImageMetadata {
  const { filePath, mimeType, base64Data, naturalWidth, naturalHeight } = params
  const fileName = filePath.split('/').pop() || filePath || 'Image'
  const ext = fileName.includes('.') ? fileName.split('.').pop()!.toUpperCase() : 'IMAGE'
  const bytes = decodeBase64Bytes(base64Data)

  let parsed: {
    width?: number
    height?: number
    details: ImageMetadataEntry[]
    embedded: ImageMetadataEntry[]
    editableFields: ImageMetadataEntry[]
  } = { details: [], embedded: [], editableFields: [] }

  if (mimeType === 'image/png') {
    parsed = parsePngMetadata(bytes)
  } else if (mimeType === 'image/jpeg') {
    parsed = parseJpegMetadata(bytes)
  } else if (mimeType === 'image/gif') {
    parsed = parseGifMetadata(bytes)
  } else if (mimeType === 'image/webp') {
    parsed = parseWebpMetadata(bytes)
  } else if (mimeType === 'image/svg+xml') {
    parsed = parseSvgMetadata(bytes)
  }

  const width = naturalWidth && naturalWidth > 0 ? naturalWidth : parsed.width
  const height = naturalHeight && naturalHeight > 0 ? naturalHeight : parsed.height

  return {
    fileName,
    filePath,
    format: ext,
    mimeType,
    byteSize: bytes.length,
    formattedSize: formatByteSize(bytes.length),
    width,
    height,
    aspectRatio: width && height ? computeAspectRatio(width, height) : undefined,
    megapixels: width && height ? formatMegapixels(width, height) : undefined,
    details: parsed.details,
    embedded: parsed.embedded,
    editableFields: parsed.editableFields,
    editable: canEditImageMetadata(mimeType)
  }
}
