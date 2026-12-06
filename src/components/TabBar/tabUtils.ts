/**
 * Tab Data Model & Factory Helpers
 *
 * Defines the Tab interface and pure factory functions for creating untitled,
 * text, and binary file tabs. Separated from TabBar.tsx so React Fast Refresh
 * works cleanly without non-component exports.
 */

import { FileType, getFileType } from '../../lib/fileTypes'

export interface Tab {
  id: string                    // Unique identifier (use file path or generate for untitled)
  filePath: string | null       // Null for untitled files
  title: string                 // Display name
  content: string               // Current content (for text files)
  binaryData?: string           // Base64 encoded data (for binary files like images/videos)
  savedBinaryData?: string      // Last saved base64 data (tracks dirty state for editable binaries)
  savedContent: string          // Last saved content (to track dirty state)
  isDirty: boolean              // Has unsaved changes
  fileType: FileType            // Type of file (determines which viewer/editor to use)
}

/**
 * Creates a new untitled tab.
 * Untitled tabs are always markdown (the default editor type).
 */
export function createUntitledTab(existingTabs: Tab[]): Tab {
  const untitledNumbers = existingTabs
    .filter(t => t.title.startsWith('Untitled'))
    .map(t => {
      const match = t.title.match(/Untitled\s*(\d*)/)
      return match ? (parseInt(match[1]) || 1) : 1
    })

  const nextNumber = untitledNumbers.length === 0 ? 1 : Math.max(...untitledNumbers) + 1
  const title = nextNumber === 1 ? 'Untitled' : `Untitled ${nextNumber}`

  return {
    id: `untitled-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    filePath: null,
    title,
    content: '',
    savedContent: '',
    isDirty: false,
    fileType: 'markdown'
  }
}

/**
 * Creates a tab for a text file.
 */
export function createFileTab(filePath: string, content: string): Tab {
  const fileName = filePath.split('/').pop() || filePath
  const fileType = getFileType(filePath)

  return {
    id: filePath,
    filePath,
    title: fileName,
    content,
    savedContent: content,
    isDirty: false,
    fileType
  }
}

/**
 * Creates a tab for a binary file (image, video).
 * Binary data is stored as base64.
 */
export function createBinaryFileTab(filePath: string, binaryData: string): Tab {
  const fileName = filePath.split('/').pop() || filePath
  const fileType = getFileType(filePath)

  return {
    id: filePath,
    filePath,
    title: fileName,
    content: '',
    binaryData,
    savedBinaryData: binaryData,
    savedContent: '',
    isDirty: false,
    fileType
  }
}
