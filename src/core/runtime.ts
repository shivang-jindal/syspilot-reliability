/**
 * Runtime boundary for read-only observations.
 *
 * The capability runner never touches a shell. It asks this probe for facts the
 * runtime genuinely exposes (browser APIs, or narrow Electron IPC). Tests can
 * inject a fake probe; production detects the browser/Electron environment
 * lazily so this module is safe to import in Node.
 */

import type { RuntimeKind, SystemInfo } from './types'

export interface BrowserSignals {
  hardwareConcurrency: number | null
  deviceMemoryGb: number | null
  onLine: boolean | null
  userAgent: string | null
  platform: string | null
  language: string | null
  timezone: string | null
  secureContext: boolean | null
}

export interface DiskUsage {
  path: string
  total: number
  free: number
  available: number
}

export interface StorageEstimate {
  quota: number
  usage: number
}

export interface RuntimeProbe {
  readonly kind: RuntimeKind
  system(): Promise<SystemInfo | null>
  diskUsage(): Promise<DiskUsage | null>
  networkInterfaces(): Promise<string[] | null>
  browserSignals(): BrowserSignals | null
  storageEstimate(): Promise<StorageEstimate | null>
}

/** Probe backed by real browser globals and, when present, the desktop bridge. */
export function createRuntimeProbe(): RuntimeProbe {
  const w = typeof window === 'undefined' ? undefined : window
  const nav = typeof navigator === 'undefined' ? undefined : navigator
  const bridge = w?.spDesktop
  const kind: RuntimeKind = bridge?.isDesktop === true ? 'electron' : w && nav ? 'browser' : 'unknown'

  return {
    kind,
    async system() {
      if (!bridge || bridge.isDesktop !== true) return null
      try {
        return (await bridge.systemInfo()) ?? null
      } catch {
        return null
      }
    },
    async diskUsage() {
      if (!bridge || bridge.isDesktop !== true) return null
      try {
        return (await bridge.diskUsage()) ?? null
      } catch {
        return null
      }
    },
    async networkInterfaces() {
      if (!bridge || bridge.isDesktop !== true) return null
      try {
        const names = await bridge.networkInterfaces()
        return Array.isArray(names) ? names : null
      } catch {
        return null
      }
    },
    browserSignals() {
      if (!nav) return null
      const withMemory = nav as Navigator & { deviceMemory?: number }
      let timezone: string | null = null
      try {
        timezone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? null
      } catch {
        timezone = null
      }
      return {
        hardwareConcurrency: typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : null,
        deviceMemoryGb: typeof withMemory.deviceMemory === 'number' ? withMemory.deviceMemory : null,
        onLine: typeof nav.onLine === 'boolean' ? nav.onLine : null,
        userAgent: typeof nav.userAgent === 'string' ? nav.userAgent : null,
        platform: typeof nav.platform === 'string' ? nav.platform : null,
        language: typeof nav.language === 'string' ? nav.language : null,
        timezone,
        secureContext: typeof w?.isSecureContext === 'boolean' ? w.isSecureContext : null,
      }
    },
    async storageEstimate() {
      const storage = nav?.storage
      if (!storage || typeof storage.estimate !== 'function') return null
      try {
        const estimate = await storage.estimate()
        return {
          quota: typeof estimate.quota === 'number' ? estimate.quota : 0,
          usage: typeof estimate.usage === 'number' ? estimate.usage : 0,
        }
      } catch {
        return null
      }
    },
  }
}

/** Probe used in tests: every value is supplied explicitly, nothing is inferred. */
export function fakeProbe(options: {
  kind?: RuntimeKind
  system?: SystemInfo | null
  disk?: DiskUsage | null
  interfaces?: string[] | null
  signals?: BrowserSignals | null
  estimate?: StorageEstimate | null
} = {}): RuntimeProbe {
  return {
    kind: options.kind ?? 'node',
    async system() {
      return options.system ?? null
    },
    async diskUsage() {
      return options.disk ?? null
    },
    async networkInterfaces() {
      return options.interfaces ?? null
    },
    browserSignals() {
      return options.signals ?? null
    },
    async storageEstimate() {
      return options.estimate ?? null
    },
  }
}
