/**
 * DeepSeek Harness (DSH) Runtime Resolution & Managed Bundled Runtime Installer
 *
 * Supports three runtime modes selectable in Markus Settings:
 * - `auto`: Uses the user's system `dsh` if installed; otherwise falls back to
 *   Markus's bundled/managed DSH runtime.
 * - `system`: Always uses the system `dsh` CLI (or custom command path).
 * - `bundled`: Uses either DSH packaged inside `resources/dsh` (for offline
 *   bundled releases) or Markus's managed isolated runtime in
 *   `~/.config/markus/dsh-runtime`, installable in one click without root/sudo.
 *
 * Also ensures a Node >= 22 runtime is paired with JS-based `dsh` entrypoints
 * (required by `@deepseek-ai/dsh`, even when Electron's embedded Node is v20).
 */

import { execFileSync, spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { DshRuntimeInfo, DshSourceMode } from './types'

const DSH_ENTRY_REL = path.join('node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
const DSH_PKG_REL = path.join('node_modules', '@deepseek-ai', 'dsh', 'package.json')

/**
 * Isolated user-writable directory where Markus installs its managed DSH runtime
 * on demand so users don't need global root npm access.
 */
export function getManagedDshDir(): string {
  const xdgConfig = process.env.XDG_CONFIG_HOME
  const base = xdgConfig
    ? path.join(xdgConfig, 'markus')
    : process.platform === 'win32'
      ? path.join(process.env.APPDATA || os.homedir(), 'Markus')
      : path.join(os.homedir(), '.config', 'markus')
  return path.join(base, 'dsh-runtime')
}

function readPackageVersion(pkgPath: string): string | null {
  try {
    if (!fs.existsSync(pkgPath)) return null
    const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { version?: string }
    return typeof parsed.version === 'string' ? parsed.version : null
  } catch {
    return null
  }
}

/**
 * Checks for DSH packaged directly inside the Electron app bundle (`resources/dsh`).
 */
export function findPackagedDsh(): { binPath: string; version: string | null } | null {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  const candidates = [
    ...(resourcesPath ? [path.join(resourcesPath, 'dsh')] : []),
    path.join(process.cwd(), 'resources', 'dsh')
  ]
  for (const dir of candidates) {
    const binPath = path.join(dir, DSH_ENTRY_REL)
    if (fs.existsSync(binPath)) {
      return {
        binPath,
        version: readPackageVersion(path.join(dir, DSH_PKG_REL))
      }
    }
  }
  return null
}

/**
 * Checks for DSH installed in Markus's managed runtime directory (`~/.config/markus/dsh-runtime`).
 */
export function findManagedDsh(): { binPath: string; version: string | null } | null {
  const dir = getManagedDshDir()
  const binPath = path.join(dir, DSH_ENTRY_REL)
  if (fs.existsSync(binPath)) {
    return {
      binPath,
      version: readPackageVersion(path.join(dir, DSH_PKG_REL))
    }
  }
  return null
}

/**
 * Finds the bundled DSH runtime (packaged offline bundle first, then managed runtime).
 */
export function findBundledDsh(): {
  binPath: string
  version: string | null
  kind: 'packaged' | 'managed'
} | null {
  const packaged = findPackagedDsh()
  if (packaged) return { ...packaged, kind: 'packaged' }
  const managed = findManagedDsh()
  if (managed) return { ...managed, kind: 'managed' }
  return null
}

/**
 * Finds a system-installed `dsh` executable.
 */
export function findSystemDsh(command = 'dsh'): { binPath: string; version: string | null } | null {
  const parts = command.trim().split(/\s+/).filter(Boolean)
  const rawBin = parts[0] || 'dsh'

  let resolved: string | null = null
  if (path.isAbsolute(rawBin)) {
    if (fs.existsSync(rawBin)) resolved = rawBin
  } else {
    try {
      const whichOut = execFileSync('which', [rawBin], { encoding: 'utf-8' }).trim()
      if (whichOut && fs.existsSync(whichOut)) {
        resolved = whichOut
      }
    } catch {
      // Check common Linux/macOS locations
      const candidates = [
        `/usr/bin/${rawBin}`,
        `/usr/local/bin/${rawBin}`,
        path.join(os.homedir(), '.local', 'bin', rawBin)
      ]
      resolved = candidates.find(p => fs.existsSync(p)) || null
    }
  }

  if (!resolved) return null

  let version: string | null = null
  try {
    const real = fs.realpathSync(resolved)
    const pkgPath = path.resolve(path.dirname(real), '..', 'package.json')
    version = readPackageVersion(pkgPath)
  } catch {
    // Non-fatal
  }

  return { binPath: resolved, version }
}

/**
 * Finds a Node.js >= 22 binary capable of executing `@deepseek-ai/dsh`.
 */
export function findNode22Runtime(): { bin: string | null; version: string } {
  const currentMajor = parseInt(process.versions.node.split('.')[0] || '0', 10)
  // In packaged Electron apps, `process.execPath` is the Electron binary (not plain Node),
  // so only reuse `process.execPath` when NOT running inside Electron.
  const isElectronProcess = Boolean((process.versions as Record<string, string | undefined>).electron)
  if (!isElectronProcess && currentMajor >= 22) {
    return { bin: process.execPath, version: `v${process.versions.node}` }
  }

  const candidates = new Set<string>([
    '/usr/bin/node',
    '/usr/local/bin/node',
    '/opt/homebrew/bin/node'
  ])
  try {
    const whichNode = execFileSync('which', ['node'], { encoding: 'utf-8' }).trim()
    if (whichNode) candidates.add(whichNode)
  } catch {
    // Keep defaults
  }

  for (const nodeBin of candidates) {
    if (!fs.existsSync(nodeBin)) continue
    try {
      const ver = execFileSync(nodeBin, ['-v'], { encoding: 'utf-8' }).trim()
      const major = parseInt(ver.replace(/^v/, '').split('.')[0] || '0', 10)
      if (major >= 22) {
        return { bin: nodeBin, version: ver }
      }
    } catch {
      // Try next candidate
    }
  }

  return { bin: null, version: `v${process.versions.node}` }
}

/**
 * Inspects both System DSH and Bundled/Managed DSH availability for Settings UI.
 */
export function getDshRuntimeInfo(command = 'dsh'): DshRuntimeInfo {
  const system = findSystemDsh(command)
  const bundled = findBundledDsh()
  const nodeInfo = findNode22Runtime()

  return {
    systemAvailable: Boolean(system),
    systemPath: system?.binPath ?? null,
    systemVersion: system?.version ?? null,
    bundledAvailable: Boolean(bundled),
    bundledPath: bundled?.binPath ?? null,
    bundledVersion: bundled?.version ?? null,
    bundledKind: bundled?.kind ?? null,
    nodeVersion: nodeInfo.version,
    nodeCompatible: Boolean(nodeInfo.bin)
  }
}

/**
 * Resolves the exact binary and leading arguments to spawn `dsh --profile acp`,
 * honoring `dshSource` (`auto` | `system` | `bundled`) and Node >= 22 pairing.
 */
export function resolveDshSpawn(
  command: string,
  source: DshSourceMode = 'auto'
): { bin: string; prefixArgs: string[]; resolvedSource: 'system' | 'bundled' } {
  const parts = command.trim().split(/\s+/).filter(Boolean)
  const rawBin = parts[0] || 'dsh'
  const extraArgs = parts.slice(1)

  const wrapWithNode = (scriptPath: string): { bin: string; prefixArgs: string[] } => {
    const nodeInfo = findNode22Runtime()
    if (nodeInfo.bin) {
      return { bin: nodeInfo.bin, prefixArgs: [scriptPath, ...extraArgs] }
    }
    return { bin: scriptPath, prefixArgs: extraArgs }
  }

  if (source === 'bundled') {
    const bundled = findBundledDsh()
    if (!bundled) {
      throw new Error(
        'Bundled DSH runtime is not installed yet. Open Settings → DSH Runtime and click "Install Managed DSH", or switch to System DSH.'
      )
    }
    return { ...wrapWithNode(bundled.binPath), resolvedSource: 'bundled' }
  }

  if (source === 'system') {
    const system = findSystemDsh(command)
    if (system) {
      const currentMajor = parseInt(process.versions.node.split('.')[0] || '0', 10)
      const isElectronProcess = Boolean((process.versions as Record<string, string | undefined>).electron)
      if (isElectronProcess || currentMajor < 22) {
        return { ...wrapWithNode(system.binPath), resolvedSource: 'system' }
      }
      return { bin: system.binPath, prefixArgs: extraArgs, resolvedSource: 'system' }
    }
    return { bin: rawBin, prefixArgs: extraArgs, resolvedSource: 'system' }
  }

  // `auto`: prefer system DSH if present, otherwise seamlessly fall back to bundled/managed DSH
  const system = findSystemDsh(command)
  if (system) {
    const currentMajor = parseInt(process.versions.node.split('.')[0] || '0', 10)
    const isElectronProcess = Boolean((process.versions as Record<string, string | undefined>).electron)
    if (isElectronProcess || currentMajor < 22) {
      return { ...wrapWithNode(system.binPath), resolvedSource: 'system' }
    }
    return { bin: system.binPath, prefixArgs: extraArgs, resolvedSource: 'system' }
  }

  const bundled = findBundledDsh()
  if (bundled) {
    return { ...wrapWithNode(bundled.binPath), resolvedSource: 'bundled' }
  }

  return { bin: rawBin, prefixArgs: extraArgs, resolvedSource: 'system' }
}

/**
 * Installs `@deepseek-ai/dsh` into Markus's private managed runtime folder
 * (`~/.config/markus/dsh-runtime`) so users without a global DSH install can
 * run Markus Collaborator without root permissions.
 */
export async function installManagedDsh(): Promise<{
  success: boolean
  info: DshRuntimeInfo
  error?: string
}> {
  const targetDir = getManagedDshDir()
  try {
    fs.mkdirSync(targetDir, { recursive: true })
    const pkgFile = path.join(targetDir, 'package.json')
    if (!fs.existsSync(pkgFile)) {
      fs.writeFileSync(
        pkgFile,
        JSON.stringify({ name: 'markus-dsh-runtime', private: true }, null, 2),
        'utf-8'
      )
    }

    const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        npmBin,
        ['install', '--prefix', targetDir, '--omit=dev', '--no-audit', '--no-fund', '@deepseek-ai/dsh'],
        { stdio: ['ignore', 'pipe', 'pipe'] }
      )
      let stderr = ''
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf-8')
        if (stderr.length > 4000) stderr = stderr.slice(-4000)
      })
      child.once('error', (err) => reject(err))
      child.once('exit', (code) => {
        if (code === 0) resolve()
        else reject(new Error(stderr.trim() || `npm install exited with code ${code}`))
      })
    })

    const info = getDshRuntimeInfo()
    return { success: info.bundledAvailable, info }
  } catch (err) {
    return {
      success: false,
      info: getDshRuntimeInfo(),
      error: err instanceof Error ? err.message : String(err)
    }
  }
}
