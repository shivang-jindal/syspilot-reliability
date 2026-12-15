/**
 * The read-only capability matrix for SysPilot Reliability.
 *
 * The domain types (CapabilityId, CapabilitySpec, SystemInfo, ...) live in
 * ./types as the single source of truth. This module only describes the
 * capabilities the app can honestly attempt and the support level each one has
 * on each operating system. A capability is a structured probe description,
 * never a shell command.
 */

import type { CapabilityId, CapabilitySpec, OsKind, SupportLevel } from './types'

export type { CapabilityId, CapabilitySpec } from './types'

/** A structured explanation of what a capability could not do in this runtime. */
export interface Limitation {
  capabilityId: CapabilityId
  os: OsKind
  support: SupportLevel
  reason: string
}

export const CAPABILITY_IDS: CapabilityId[] = [
  'runtime-info',
  'disk-health',
  'backup-verify',
  'update-check',
  'vpn-status',
]

function support(level: SupportLevel): Record<OsKind, SupportLevel> {
  return { windows: level, linux: level, macos: level, unknown: 'none' }
}

export const CAPABILITY_SPECS: CapabilitySpec[] = [
  {
    id: 'runtime-info',
    name: 'Runtime information',
    description: 'Reports the runtime kind, operating system facts, CPU count, memory and uptime when the runtime exposes them.',
    command: 'probe:system-info',
    requiresAdmin: false,
    safetyLevel: 'read-only',
    permissions: ['node:os (desktop bridge)', 'navigator (browser signals)'],
    source: 'runtime probe',
    osSupport: { windows: 'available', linux: 'available', macos: 'available', unknown: 'partial' },
    limits: { maxDurationMs: 5000, maxMetadataBytes: 4096 },
  },
  {
    id: 'disk-health',
    name: 'Disk capacity',
    description: 'Reads free space of the application data volume in the desktop build. Browser storage quota is not disk health and is reported as such.',
    command: 'probe:disk-usage',
    requiresAdmin: false,
    safetyLevel: 'read-only',
    permissions: ['fs.statfsSync (desktop main process)', 'navigator.storage.estimate (browser)'],
    source: 'runtime probe',
    osSupport: { windows: 'partial', linux: 'partial', macos: 'partial', unknown: 'none' },
    limits: { maxDurationMs: 5000, maxMetadataBytes: 4096 },
  },
  {
    id: 'backup-verify',
    name: 'Backup verification',
    description: 'Validates the persisted application state (or a supplied backup document) against the schema and its corruption checksum.',
    command: 'verify:persisted-state',
    requiresAdmin: false,
    safetyLevel: 'read-only',
    permissions: ['persistence adapter (read-only)'],
    source: 'runtime probe + persistence',
    osSupport: { windows: 'available', linux: 'available', macos: 'available', unknown: 'available' },
    limits: { maxDurationMs: 10000, maxMetadataBytes: 16384 },
  },
  {
    id: 'update-check',
    name: 'Update check',
    description: 'Checks for a signed application update. This build has no update channel or signed metadata, so nothing is checked.',
    command: 'probe:update-metadata',
    requiresAdmin: false,
    safetyLevel: 'read-only',
    permissions: ['signed update metadata (not configured)'],
    source: 'runtime probe',
    osSupport: support('none'),
    limits: { maxDurationMs: 5000, maxMetadataBytes: 4096 },
  },
  {
    id: 'vpn-status',
    name: 'VPN interface status',
    description: 'Lists network interface names in the desktop build and flags VPN-like names. Interface names cannot prove whether a VPN is active.',
    command: 'probe:network-interfaces',
    requiresAdmin: false,
    safetyLevel: 'read-only',
    permissions: ['node:os networkInterfaces (desktop bridge)'],
    source: 'runtime probe',
    osSupport: { windows: 'partial', linux: 'partial', macos: 'partial', unknown: 'none' },
    limits: { maxDurationMs: 5000, maxMetadataBytes: 8192 },
  },
]

const SPEC_BY_ID = new Map(CAPABILITY_SPECS.map((spec) => [spec.id, spec]))

export function capabilitySpec(id: CapabilityId): CapabilitySpec {
  const spec = SPEC_BY_ID.get(id)
  if (!spec) throw new Error(`Unknown capability ${id}`)
  return spec
}

export function supportFor(id: CapabilityId, os: OsKind): SupportLevel {
  return capabilitySpec(id).osSupport[os] ?? 'none'
}
