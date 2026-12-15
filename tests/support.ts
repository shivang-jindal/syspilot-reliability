import { MemoryPersistence } from '../src/core/persistence'
import { fakeProbe, type RuntimeProbe } from '../src/core/runtime'
import { ReliabilityService, type BootstrapResult } from '../src/core/service'
import { ReliabilityStore } from '../src/core/store'
import type { SystemInfo } from '../src/core/types'

export const windowsSystem: SystemInfo = {
  os: 'windows',
  arch: 'x64',
  platformVersion: 'Windows 11 10.0.22631',
  cpuCount: 8,
  totalMemoryGb: 16,
  freeMemoryGb: 8,
  uptimeSeconds: 3600,
}

export const healthyDisk = { path: 'C:\\Users\\test\\AppData', total: 500 * 1024 ** 3, free: 250 * 1024 ** 3, available: 240 * 1024 ** 3 }
export const fullDisk = { path: 'C:\\Users\\test\\AppData', total: 500 * 1024 ** 3, free: 5 * 1024 ** 3, available: 4 * 1024 ** 3 }

export function defaultProbe(overrides: NonNullable<Parameters<typeof fakeProbe>[0]> = {}): RuntimeProbe {
  return fakeProbe({
    kind: 'electron',
    system: windowsSystem,
    disk: healthyDisk,
    interfaces: ['Ethernet', 'Wi-Fi'],
    ...overrides,
  })
}

export interface TestContext extends BootstrapResult {
  service: ReliabilityService
  persistence: MemoryPersistence
}

export function makeService(
  options: { probe?: RuntimeProbe; persistence?: MemoryPersistence; clock?: () => number } = {},
): TestContext {
  const persistence = options.persistence ?? new MemoryPersistence()
  const service = new ReliabilityService({
    store: new ReliabilityStore({ persistence, clock: options.clock }),
    probe: options.probe ?? defaultProbe(),
    clock: options.clock,
  })
  const bootstrap = service.ensureWorkspace()
  return { service, persistence, ...bootstrap }
}
