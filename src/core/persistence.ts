/**
 * Persistence adapters.
 *
 * The same store runs in a plain browser (localStorage) and in the Electron
 * shell (a JSON file in the OS user-data folder, through the narrow preload
 * bridge). Loaded values are untrusted: the store validates them before use.
 */

import type { AppData } from './types'

export interface PersistenceAdapter {
  /** Human-readable location for the UI. */
  readonly label: string
  load(): unknown | null
  save(data: AppData): void
  clear(): void
}

/** Test double. Values are cloned so callers cannot mutate the stored copy. */
export class MemoryPersistence implements PersistenceAdapter {
  readonly label = 'in-memory'
  private value: unknown | null = null

  load(): unknown | null {
    return this.value === null ? null : structuredClone(this.value)
  }

  save(data: AppData): void {
    this.value = structuredClone(data)
  }

  clear(): void {
    this.value = null
  }
}

/** Browser persistence. Guarded so the core can be imported in tests/Node. */
export class LocalStoragePersistence implements PersistenceAdapter {
  readonly label = 'browser localStorage'

  constructor(private readonly key = 'syspilot.reliability.v1') {}

  private get storage(): Storage | null {
    return typeof localStorage === 'undefined' ? null : localStorage
  }

  load(): unknown | null {
    const storage = this.storage
    if (!storage) return null
    try {
      const raw = storage.getItem(this.key)
      return raw ? JSON.parse(raw) : null
    } catch (error) {
      console.warn('[syspilot:storage] stored data was unreadable; starting empty (the next save overwrites it)', error)
      return null
    }
  }

  save(data: AppData): void {
    const storage = this.storage
    if (!storage) return
    storage.setItem(this.key, JSON.stringify(data))
  }

  clear(): void {
    this.storage?.removeItem(this.key)
  }
}

/** File-backed persistence supplied by the Electron preload bridge. */
export class DesktopPersistence implements PersistenceAdapter {
  readonly label = 'desktop data file'

  private get bridge(): Window['spDesktop'] {
    return typeof window === 'undefined' ? undefined : window.spDesktop
  }

  load(): unknown | null {
    try {
      return this.bridge?.loadSync() ?? null
    } catch {
      return null
    }
  }

  save(data: AppData): void {
    this.bridge?.saveSync(data)
  }

  clear(): void {
    this.bridge?.clearSync()
  }
}

export function isDesktopAvailable(): boolean {
  return typeof window !== 'undefined' && window.spDesktop?.isDesktop === true
}

export function createPersistence(): PersistenceAdapter {
  return isDesktopAvailable() ? new DesktopPersistence() : new LocalStoragePersistence()
}
