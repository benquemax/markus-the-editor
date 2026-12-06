import { defineConfig, Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import electron from 'vite-plugin-electron'
import path from 'path'
import { dshDevMiddlewarePlugin } from './electron/dsh/viteMiddleware'

/**
 * Injects an environment-appropriate Content-Security-Policy meta tag.
 * - In dev (`serve`): allows React Fast Refresh's inline preamble and Vite HMR websockets.
 * - In production (`build`): enforces strict script-src without 'unsafe-inline' for Electron.
 */
function cspPlugin(isServe: boolean): Plugin {
  const csp = isServe
    ? "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: file: https: http:; media-src 'self' data: blob: file:; font-src 'self' data:; frame-src 'self' blob: data:; worker-src 'self' blob:; connect-src 'self' ws: wss: http://localhost:* https://localhost:* https:;"
    : "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: file: https: http:; media-src 'self' data: blob: file:; font-src 'self' data:; frame-src 'self' blob: data:; worker-src 'self' blob:; connect-src 'self' https:;"

  return {
    name: 'markus-csp',
    transformIndexHtml(html) {
      return html.replace(
        '<title>Markus</title>',
        `<meta http-equiv="Content-Security-Policy" content="${csp}">\n    <title>Markus</title>`
      )
    }
  }
}

export default defineConfig(({ command }) => {
  const isWebOnly = process.env.VITE_WEB_ONLY === 'true'
  const isServe = command === 'serve'

  return {
    // Relative asset paths ensure both Electron file:// loading and subpath static hosting work
    base: './',
    plugins: [
      react(),
      cspPlugin(isServe),
      ...(isServe ? [dshDevMiddlewarePlugin()] : []),
      ...(!isWebOnly
        ? [
            electron([
              {
                entry: 'electron/main.ts',
                // Don't auto-start electron — concurrently manages it in dev:full
                onstart() { /* noop */ },
                vite: {
                  build: {
                    outDir: 'dist-electron',
                    rollupOptions: {
                      // Using rollupOptions.input instead of lib mode to avoid a double-emit
                      // bug: lib mode + entryFileNames causes Rollup to write main.js twice in
                      // one pass, leaving trailing bytes from the larger first write that produce
                      // a SyntaxError when Electron loads the file.
                      input: 'electron/main.ts',
                      external: ['electron', 'electron-store', 'chokidar', 'simple-git', 'express', 'ws', 'node-pty', 'mammoth', 'word-extractor', 'turndown', 'turndown-plugin-gfm', 'html-to-docx', 'pdfjs-dist/legacy/build/pdf.mjs', 'defuddle', 'defuddle/node', 'canvas'],
                      output: {
                        format: 'cjs',
                        entryFileNames: 'main.js'
                      }
                    }
                  }
                }
              },
              {
                entry: 'electron/preload.ts',
                // Don't auto-start electron — concurrently manages it in dev:full
                onstart() { /* noop */ },
                vite: {
                  build: {
                    outDir: 'dist-electron',
                    rollupOptions: {
                      // Same fix as main: input instead of lib mode to avoid double-emit.
                      input: 'electron/preload.ts',
                      external: ['electron'],
                      output: {
                        format: 'cjs',
                        entryFileNames: 'preload.js'
                      }
                    }
                  }
                }
              }
            ])
          ]
        : [])
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src')
      }
    },
    // Non-default port to avoid conflicts with other Vite projects
    server: {
      port: 5183
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true
    }
  }
})
