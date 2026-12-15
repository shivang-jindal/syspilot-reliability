/**
 * React binding for the local-first core.
 *
 * The store stays the single source of truth; React subscribes through
 * useSyncExternalStore. The Electron shell provides file-backed persistence,
 * a plain browser falls back to localStorage.
 */

import { createContext, createElement, useContext, useSyncExternalStore, type ReactNode } from 'react'

import { createPersistence } from '../core/persistence'
import { createRuntimeProbe } from '../core/runtime'
import { ReliabilityService } from '../core/service'
import { ReliabilityStore } from '../core/store'
import type { AppData } from '../core/types'

export function createAppService(): ReliabilityService {
  return new ReliabilityService({
    store: new ReliabilityStore({ persistence: createPersistence() }),
    probe: createRuntimeProbe(),
  })
}

export const appService = createAppService()

const ServiceContext = createContext<ReliabilityService>(appService)

export function ServiceProvider({ service, children }: { service: ReliabilityService; children: ReactNode }) {
  return createElement(ServiceContext.Provider, { value: service }, children)
}

export function useService(): ReliabilityService {
  return useContext(ServiceContext)
}

export function useAppData(): AppData {
  const service = useService()
  return useSyncExternalStore(service.store.subscribe, service.store.getState, service.store.getState)
}
