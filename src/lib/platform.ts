/**
 * Platform Detection and Bridge Bootstrap
 *
 * Detects whether Markus is running inside Electron (with the preload IPC bridge)
 * or in a standard web browser. When running in a browser, installs the web
 * compatibility bridge onto `window.electron` so all renderer code works
 * identically across web development and packaged desktop builds.
 */

import { installWebBridge } from './webBridge'

let detectedElectron: boolean | null = null

/**
 * Initializes the platform bridge before React mounts.
 * Must be called once at application startup in `src/main.tsx`.
 */
export function ensurePlatformBridge(): void {
  if (typeof window === 'undefined') return

  if (detectedElectron === null) {
    detectedElectron = Boolean(window.electron)
  }

  if (!window.electron) {
    installWebBridge()
  }
}

/**
 * Returns true when running inside the Electron desktop shell,
 * false when running in a standard web browser.
 */
export function isElectronApp(): boolean {
  if (detectedElectron !== null) return detectedElectron
  if (typeof window === 'undefined') return false
  return Boolean(window.electron) && !(window as Window & { __markusWebBridge?: boolean }).__markusWebBridge
}
