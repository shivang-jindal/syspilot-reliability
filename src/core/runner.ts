/**
 * Read-only capability runner.
 *
 * Every result is derived from what the RuntimeProbe genuinely exposes. There
 * is no shell, no simulated success and no guessed OS behaviour: a capability
 * that cannot be observed returns `unsupported` or `inconclusive` with a
 * structured limitation explaining exactly what is missing.
 */

import { CAPABILITY_IDS, capabilitySpec, supportFor, type Limitation } from './capabilities'
import type { RuntimeProbe } from './runtime'
import { systemClock, type Clock } from './time'
import { validateAppData, validateBackupDocument } from './validation'
import { checksum } from './ids'
import type {
  BackupDocument,
  CapabilityId,
  CapabilityReport,
  CheckResult,
  OsKind,
  SupportLevel,
  SystemInfo,
} from './types'

export interface CapabilityRunInput {
  probe: RuntimeProbe
  clock?: Clock
  /** Raw persisted state for backup-verify. */
  persisted?: () => unknown | null
  /** A backup document to verify instead of the persisted state. */
  backupDocument?: unknown
}

export interface CapabilityMatrixResult {
  os: OsKind
  runtime: CapabilityReport['runtime']
  reports: CapabilityReport[]
}

const VPN_NAME_PATTERNS: RegExp[] = [
  /(^|[\s_-])vpn/i,
  /wireguard/i,
  /openvpn/i,
  /tailscale/i,
  /zerotier/i,
  /nordlynx/i,
  /proton/i,
  /warp/i,
  /^tun\d+/i,
  /^tap\d+/i,
  /^utun\d+/i,
  /^ppp\d+/i,
  /^wg\d+/i,
  /^ipsec/i,
]

export function osFromPlatform(platform: string | null | undefined): OsKind {
  const value = (platform ?? '').toLowerCase()
  if (value.startsWith('win')) return 'windows'
  if (value.includes('mac') || value.includes('darwin') || value.includes('iphone') || value.includes('ipad')) return 'macos'
  if (value.includes('linux') || value.includes('android')) return 'linux'
  return 'unknown'
}

export function limitationFor(
  capabilityId: CapabilityId,
  os: OsKind,
  support: SupportLevel,
  reason: string,
): Limitation {
  return { capabilityId, os, support, reason }
}

interface ReportInput {
  id: CapabilityId
  probe: RuntimeProbe
  os: OsKind
  clock: Clock
  result: CheckResult
  detail: string
  metadata?: Record<string, unknown>
  limitation?: Limitation
}

function makeReport(input: ReportInput): CapabilityReport {
  const spec = capabilitySpec(input.id)
  const support = supportFor(input.id, input.os)
  const metadata: Record<string, unknown> = {
    ...input.metadata,
    os: input.os,
    supportLevel: support,
  }
  if (input.limitation) metadata.limitation = input.limitation
  return {
    ...spec,
    result: input.result,
    detail: input.detail,
    metadata,
    checkedAt: input.clock(),
    runtime: input.probe.kind,
  }
}

function resolveOs(probe: RuntimeProbe, system: SystemInfo | null): OsKind {
  if (system) return system.os
  const signals = probe.browserSignals()
  return osFromPlatform(signals?.platform ?? signals?.userAgent ?? null)
}

async function runRuntimeInfo(probe: RuntimeProbe, os: OsKind, clock: Clock): Promise<CapabilityReport> {
  const system = await probe.system()
  const signals = probe.browserSignals()
  if (system) {
    return makeReport({
      id: 'runtime-info',
      probe,
      os,
      clock,
      result: 'pass',
      detail: `${system.os} ${system.arch}, ${system.cpuCount} CPU(s), ${system.totalMemoryGb} GB RAM (${system.freeMemoryGb} GB free), uptime ${Math.round(system.uptimeSeconds)}s - ${system.platformVersion}`,
      metadata: { system },
    })
  }
  if (signals) {
    const limitation = limitationFor(
      'runtime-info',
      os,
      supportFor('runtime-info', os),
      'The browser runtime exposes navigator signals only; OS version, memory and uptime require the desktop bridge.',
    )
    return makeReport({
      id: 'runtime-info',
      probe,
      os,
      clock,
      result: 'pass',
      detail: `Runtime ${probe.kind}; ${signals.hardwareConcurrency ?? 'unknown'} logical CPU(s), platform "${signals.platform ?? 'unknown'}", timezone ${signals.timezone ?? 'unknown'}. OS facts are limited in a browser.`,
      metadata: { signals },
      limitation,
    })
  }
  return makeReport({
    id: 'runtime-info',
    probe,
    os,
    clock,
    result: 'inconclusive',
    detail: 'The runtime exposed no system facts and no browser signals.',
    limitation: limitationFor('runtime-info', os, supportFor('runtime-info', os), 'No runtime facts were available.'),
  })
}

async function runDiskHealth(probe: RuntimeProbe, os: OsKind, clock: Clock): Promise<CapabilityReport> {
  const disk = await probe.diskUsage()
  if (disk && disk.total > 0) {
    const freeRatio = disk.free / disk.total
    const gib = (bytes: number) => Math.round((bytes / 1024 ** 3) * 10) / 10
    const result: CheckResult = freeRatio < 0.15 ? 'fail' : 'pass'
    const severity = freeRatio < 0.05 ? 'critical' : freeRatio < 0.15 ? 'low' : 'healthy'
    const limitation = limitationFor(
      'disk-health',
      os,
      supportFor('disk-health', os),
      'Only capacity of the application data volume is read; disk SMART health, errors and other volumes are not inspected.',
    )
    return makeReport({
      id: 'disk-health',
      probe,
      os,
      clock,
      result,
      detail: `${gib(disk.free)} GB free of ${gib(disk.total)} GB (${Math.round(freeRatio * 100)}%, ${severity}) at ${disk.path}`,
      metadata: {
        totalBytes: disk.total,
        freeBytes: disk.free,
        availableBytes: disk.available,
        freeRatio,
      },
      limitation,
    })
  }

  const estimate = await probe.storageEstimate()
  if (estimate) {
    return makeReport({
      id: 'disk-health',
      probe,
      os,
      clock,
      result: 'inconclusive',
      detail: `Browser storage quota: ${Math.round(estimate.usage / 1024 ** 2)} MB used of ${Math.round(estimate.quota / 1024 ** 2)} MB. This is not disk health.`,
      metadata: { storageEstimate: estimate },
      limitation: limitationFor(
        'disk-health',
        os,
        supportFor('disk-health', os),
        'The browser exposes storage quota only; free space of the system volume cannot be observed here.',
      ),
    })
  }

  return makeReport({
    id: 'disk-health',
    probe,
    os,
    clock,
    result: 'unsupported',
    detail: 'Disk capacity is not observable in this runtime.',
    limitation: limitationFor(
      'disk-health',
      os,
      supportFor('disk-health', os),
      'No desktop disk bridge and no browser storage estimate were available.',
    ),
  })
}

async function runBackupVerify(input: CapabilityRunInput, os: OsKind, clock: Clock): Promise<CapabilityReport> {
  const { probe } = input
  if (input.backupDocument !== undefined) {
    const report = validateBackupDocument(input.backupDocument)
    if (!report.ok) {
      return makeReport({
        id: 'backup-verify',
        probe,
        os,
        clock,
        result: 'fail',
        detail: `Backup document is invalid: ${report.errors.slice(0, 3).join('; ')}`,
        metadata: { errors: report.errors },
      })
    }
    const document = input.backupDocument as BackupDocument
    const actual = checksum(document.data)
    if (actual !== document.checksum) {
      return makeReport({
        id: 'backup-verify',
        probe,
        os,
        clock,
        result: 'fail',
        detail: `Backup checksum mismatch (stored ${document.checksum}, computed ${actual}). The document is corrupted or was edited.`,
        metadata: { storedChecksum: document.checksum, computedChecksum: actual },
      })
    }
    return makeReport({
      id: 'backup-verify',
      probe,
      os,
      clock,
      result: 'pass',
      detail: `Backup document is schema-valid and its checksum matches (${document.data.workspaces.length} workspace(s), ${document.data.items.length} item(s)).`,
      metadata: { checksum: actual, exportedAt: document.exportedAt },
    })
  }

  if (input.persisted) {
    const raw = input.persisted()
    if (raw === null || raw === undefined) {
      return makeReport({
        id: 'backup-verify',
        probe,
        os,
        clock,
        result: 'inconclusive',
        detail: 'No persisted state exists yet, so there is nothing to verify.',
        limitation: limitationFor('backup-verify', os, supportFor('backup-verify', os), 'The persistence adapter returned no data.'),
      })
    }
    const report = validateAppData(raw)
    if (!report.ok) {
      return makeReport({
        id: 'backup-verify',
        probe,
        os,
        clock,
        result: 'fail',
        detail: `Persisted state failed validation: ${report.errors.slice(0, 3).join('; ')}`,
        metadata: { errors: report.errors },
      })
    }
    const data = raw as { workspaces: unknown[]; items: unknown[]; checks: unknown[]; audit: unknown[] }
    return makeReport({
      id: 'backup-verify',
      probe,
      os,
      clock,
      result: 'pass',
      detail: `Persisted state is schema-valid (${data.workspaces.length} workspace(s), ${data.items.length} item(s), ${data.checks.length} check(s), ${data.audit.length} audit entries).`,
      metadata: { entries: { workspaces: data.workspaces.length, items: data.items.length, checks: data.checks.length, audit: data.audit.length } },
    })
  }

  return makeReport({
    id: 'backup-verify',
    probe,
    os,
    clock,
    result: 'inconclusive',
    detail: 'No persisted state or backup document was supplied to verify.',
    limitation: limitationFor('backup-verify', os, supportFor('backup-verify', os), 'Nothing was available to verify.'),
  })
}

function runUpdateCheck(probe: RuntimeProbe, os: OsKind, clock: Clock): CapabilityReport {
  return makeReport({
    id: 'update-check',
    probe,
    os,
    clock,
    result: 'unsupported',
    detail: 'No update channel or signed update metadata is configured in this build.',
    limitation: limitationFor(
      'update-check',
      os,
      supportFor('update-check', os),
      'An update check requires a signed update feed; this build has none, so nothing was checked or installed.',
    ),
  })
}

async function runVpnStatus(probe: RuntimeProbe, os: OsKind, clock: Clock): Promise<CapabilityReport> {
  const names = await probe.networkInterfaces()
  if (names === null) {
    return makeReport({
      id: 'vpn-status',
      probe,
      os,
      clock,
      result: 'unsupported',
      detail: 'Network interface names are only exposed by the desktop bridge in this build.',
      limitation: limitationFor(
        'vpn-status',
        os,
        supportFor('vpn-status', os),
        'A browser cannot list system network interfaces, so VPN state cannot be observed.',
      ),
    })
  }

  const matched = names.filter((name) => VPN_NAME_PATTERNS.some((pattern) => pattern.test(name)))
  const limitation = limitationFor(
    'vpn-status',
    os,
    supportFor('vpn-status', os),
    'Interface names only: this cannot prove a VPN is active or inactive (split tunnel, virtual adapters and system services are invisible).',
  )
  if (matched.length > 0) {
    return makeReport({
      id: 'vpn-status',
      probe,
      os,
      clock,
      result: 'pass',
      detail: `VPN-like interface(s) present: ${matched.join(', ')} (of ${names.length} interface(s)).`,
      metadata: { interfaces: names, matched },
      limitation,
    })
  }
  return makeReport({
    id: 'vpn-status',
    probe,
    os,
    clock,
    result: 'inconclusive',
    detail: `No VPN-like interface names among ${names.length} interface(s): ${names.join(', ') || 'none'}. This does not prove no VPN is active.`,
    metadata: { interfaces: names, matched: [] },
    limitation,
  })
}

export async function runCapability(id: CapabilityId, input: CapabilityRunInput): Promise<CapabilityReport> {
  const clock = input.clock ?? systemClock
  const system = await input.probe.system()
  const os = resolveOs(input.probe, system)
  const support = supportFor(id, os)

  if (support === 'none' && id !== 'update-check') {
    const spec = capabilitySpec(id)
    return makeReport({
      id,
      probe: input.probe,
      os,
      clock,
      result: 'unsupported',
      detail: `${spec.name} is not supported on ${os} in this runtime.`,
      limitation: limitationFor(id, os, support, `The ${os} runtime exposes no safe read-only source for this capability.`),
    })
  }

  switch (id) {
    case 'runtime-info':
      return runRuntimeInfo(input.probe, os, clock)
    case 'disk-health':
      return runDiskHealth(input.probe, os, clock)
    case 'backup-verify':
      return runBackupVerify(input, os, clock)
    case 'update-check':
      return runUpdateCheck(input.probe, os, clock)
    case 'vpn-status':
      return runVpnStatus(input.probe, os, clock)
  }
}

export async function runCapabilityMatrix(input: CapabilityRunInput): Promise<CapabilityMatrixResult> {
  const clock = input.clock ?? systemClock
  const system = await input.probe.system()
  const os = resolveOs(input.probe, system)
  const reports: CapabilityReport[] = []
  for (const id of CAPABILITY_IDS) {
    reports.push(await runCapability(id, { ...input, clock }))
  }
  return { os, runtime: input.probe.kind, reports }
}
