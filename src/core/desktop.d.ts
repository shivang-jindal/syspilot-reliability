/**
 * Type definitions for the Electron preload API (`spDesktop`).
 * This is the narrow, typed surface exposed to the renderer. It contains no
 * shell, no arbitrary file paths and no Node module access.
 */

interface SpSystemInfo {
  os: 'windows' | 'linux' | 'macos' | 'unknown'
  arch: 'x64' | 'arm64' | 'unknown'
  platformVersion: string
  cpuCount: number
  totalMemoryGb: number
  freeMemoryGb: number
  uptimeSeconds: number
}

interface SpDiskUsage {
  path: string
  total: number
  free: number
  available: number
}

interface SpDesktopAPI {
  isDesktop: boolean
  loadSync: () => unknown
  saveSync: (data: unknown) => void
  clearSync: () => void
  /** Read-only OS facts via node:os. Never invokes a shell. */
  systemInfo: () => Promise<SpSystemInfo>
  /** Read-only filesystem capacity of the app data folder via fs.statfsSync. */
  diskUsage: () => Promise<SpDiskUsage>
  /** Interface names only, via os.networkInterfaces(). */
  networkInterfaces: () => Promise<string[]>
}

declare global {
  interface Window {
    spDesktop?: SpDesktopAPI
  }
}

export type { SpDesktopAPI, SpDiskUsage, SpSystemInfo }
