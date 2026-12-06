/**
 * Monaco Editor Configuration
 *
 * Configures Monaco to load from local node_modules instead of CDN and wires
 * Vite's bundled web workers (`?worker`) for editor, JSON, and HTML so
 * language services work cleanly in both Vite dev mode and production
 * Electron/Web builds under strict CSP without bundling the heavy TS compiler
 * worker.
 */

/// <reference types="vite/client" />

import { loader } from '@monaco-editor/react'
import * as monaco from 'monaco-editor'
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker'
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker'
import htmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker'

if (typeof self !== 'undefined') {
  const globalScope = self as typeof globalThis & {
    MonacoEnvironment?: {
      getWorker: (moduleId: string, label: string) => Worker
    }
  }
  globalScope.MonacoEnvironment = {
    getWorker(_moduleId: string, label: string) {
      if (label === 'json') return new jsonWorker()
      if (label === 'html' || label === 'handlebars' || label === 'razor') return new htmlWorker()
      return new editorWorker()
    }
  }
}

// Configure the loader to use the local Monaco package
loader.config({ monaco })

export { monaco }
