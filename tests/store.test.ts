import { beforeEach, describe, expect, it } from 'vitest'

import { LocalStoragePersistence, MemoryPersistence, type PersistenceAdapter } from '../src/core/persistence'
import { ReliabilityStore } from '../src/core/store'
import type { AppData } from '../src/core/types'

class FailingPersistence implements PersistenceAdapter {
  readonly label = 'failing'
  load(): unknown | null {
    return null
  }
  save(): void {
    throw new Error('disk full')
  }
  clear(): void {}
}

describe('store persistence', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('round-trips state through a persistence adapter', () => {
    const persistence = new MemoryPersistence()
    const first = new ReliabilityStore({ persistence })
    const workspace = first.createWorkspace('Shop floor')
    first.addActor(workspace.id, 'Op', 'operator', 'system')

    const second = new ReliabilityStore({ persistence })
    expect(second.loadWarning).toBeNull()
    expect(second.getState().workspaces).toHaveLength(1)
    expect(second.getState().workspaces[0].name).toBe('Shop floor')
    expect(second.getState().actors).toHaveLength(1)
    expect(second.getState().audit.length).toBeGreaterThanOrEqual(2)
  })

  it('round-trips through browser localStorage', () => {
    const first = new ReliabilityStore({ persistence: new LocalStoragePersistence() })
    first.createWorkspace('Browser workspace')
    const second = new ReliabilityStore({ persistence: new LocalStoragePersistence() })
    expect(second.getState().workspaces[0]?.name).toBe('Browser workspace')
  })

  it('refuses invalid stored data and starts empty with a visible warning', () => {
    localStorage.setItem('syspilot.reliability.v1', JSON.stringify({ schemaVersion: 1, workspaces: 'not-an-array' }))
    const store = new ReliabilityStore({ persistence: new LocalStoragePersistence() })
    expect(store.loadWarning).toContain('failed validation')
    expect(store.getState().workspaces).toHaveLength(0)
  })

  it('does not commit in memory when the storage write fails', () => {
    const store = new ReliabilityStore({ persistence: new FailingPersistence() })
    expect(() => store.createWorkspace('Will fail')).toThrow('disk full')
    expect(store.getState().workspaces).toHaveLength(0)
    expect(store.getState().audit).toHaveLength(0)
  })

  it('appends one audit entry per mutation with increasing sequence numbers', () => {
    const store = new ReliabilityStore({ persistence: new MemoryPersistence() })
    const workspace = store.createWorkspace('Audited')
    store.addActor(workspace.id, 'Reviewer', 'reviewer', 'system')
    store.setPolicyTier(workspace.id, 'verify-item', 'dual', 'system')
    const entries = store.getState().audit
    expect(entries).toHaveLength(3)
    expect(entries.map((entry) => entry.seq)).toEqual([1, 2, 3])
    expect(entries.every((entry) => entry.workspaceId === workspace.id)).toBe(true)
    expect(entries[2].before).toMatchObject({ policy: { tiers: { 'verify-item': 'review' } } })
    expect(entries[2].after).toMatchObject({ policy: { tiers: { 'verify-item': 'dual' } } })
  })

  it('clears persisted data on reset', () => {
    const persistence = new MemoryPersistence()
    const store = new ReliabilityStore({ persistence })
    store.createWorkspace('Temporary')
    store.reset()
    expect(store.getState().workspaces).toHaveLength(0)
    expect(persistence.load()).toBeNull()
  })

  it('returns snapshots, not live references', () => {
    const store = new ReliabilityStore({ persistence: new MemoryPersistence() })
    const workspace = store.createWorkspace('Original')
    workspace.name = 'Mutated outside'
    expect(store.getState().workspaces[0].name).toBe('Original')
  })

  it('refuses to restore malformed data', () => {
    const store = new ReliabilityStore({ persistence: new MemoryPersistence() })
    expect(() => store.replaceData({ schemaVersion: 1 } as unknown as AppData, 'system')).toThrow('Refused to restore')
    expect(store.getState().workspaces).toHaveLength(0)
  })
})
