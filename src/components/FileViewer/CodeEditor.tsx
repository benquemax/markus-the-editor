/**
 * CodeEditor Component
 *
 * Monaco-based code editor for files that don't have a specialized viewer.
 * Automatically detects language from file extension for syntax highlighting.
 */

import { useEffect, useRef, useCallback, useImperativeHandle, forwardRef } from 'react'
import Editor, { OnMount } from '@monaco-editor/react'
import type { editor } from 'monaco-editor'
import { useDarkMode } from '../../lib/useDarkMode'
import { getLanguageFromPath } from '../../lib/monacoLanguage'

export interface CodeEditorHandle {
  getContent: () => string
}

interface CodeEditorProps {
  content: string
  filePath: string | null
  onChange: (content: string) => void
  onSave?: () => void
}

export const CodeEditor = forwardRef<CodeEditorHandle, CodeEditorProps>(
  function CodeEditor({ content, filePath, onChange, onSave }, ref) {
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null)

  // Expose getContent method to parent
  useImperativeHandle(ref, () => ({
    getContent: () => {
      return editorRef.current ? editorRef.current.getValue() : content
    }
  }), [content])

  // Reactively track dark mode so Monaco switches theme immediately
  const isDarkMode = useDarkMode()
  const language = getLanguageFromPath(filePath)

  const handleEditorDidMount: OnMount = useCallback((editor, monaco) => {
    editorRef.current = editor

    // Add Ctrl+S keybinding for save
    if (onSave) {
      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
        onSave()
      })
    }

    // Focus the editor
    editor.focus()
  }, [onSave])

  const handleChange = useCallback((value: string | undefined) => {
    onChange(value || '')
  }, [onChange])

  // Update content when tab changes or external source pushes new content.
  // Skip if the editor has focus — the user is actively typing and we don't
  // want setValue to reset cursor position (important for split view sync).
  useEffect(() => {
    if (editorRef.current) {
      if (editorRef.current.hasTextFocus()) return
      const currentValue = editorRef.current.getValue()
      if (currentValue !== content) {
        editorRef.current.setValue(content)
      }
    }
  }, [content])

  return (
    <div className="h-full">
      <Editor
        height="100%"
        language={language}
        value={content}
        theme={isDarkMode ? 'vs-dark' : 'light'}
        onChange={handleChange}
        onMount={handleEditorDidMount}
        options={{
          minimap: { enabled: false },
          fontSize: 14,
          lineNumbers: 'on',
          folding: true,
          foldingStrategy: 'auto',
          wordWrap: 'on',
          automaticLayout: true,
          scrollBeyondLastLine: false,
          tabSize: 2,
          insertSpaces: true,
          renderWhitespace: 'selection',
          bracketPairColorization: { enabled: true },
          scrollbar: {
            verticalScrollbarSize: 6,
            horizontalScrollbarSize: 6
          }
        }}
      />
    </div>
  )
})
