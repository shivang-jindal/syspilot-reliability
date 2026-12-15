import { describe, expect, it } from 'vitest'

import { CAPABILITY_IDS, capabilitySpec } from '../src/core/capabilities'
import { createBackup } from '../src/core/backup'
import { fakeProbe } from '../src/core/runtime'
import { runCapability, runCapabilityMatrix } from '../src/core/runner'
import { emptyAppData, type BackupDocument, type CapabilityReport, type EvidenceBundle } from '../src/core/types'
import { fullDisk, healthyDisk, windowsSystem } from './support'

function limitationOf(report: CapabilityReport): { reason?: string; capabilityId?: string } | undefined {
  return (report.metadata as { limitation?: { reason?: string; capabilityId?: string } } | undefined)?.limitation
}

const macSystem = { ...windowsSystem, os: 'macos' as const, platformVersion: 'macOS 15.1' }
const evidence: EvidenceBundle = {
  generatedAt: 1,
  actor: { id: 'actor_x', name: 'Test', role: 'admin' },
  system: null,
  capabilityMatrix: [],
  checks: [],
  limitations: [],
}

function backupOf(): BackupDocument {
  return createBackup({
    data: emptyAppData(),
    source: 'test',
    actor: { id: 'actor_x', workspaceId: 'ws_x', name: 'Test', role: 'admin', createdAt: 0 },
    evidence,
    clock: () => 100,
  })
}

describe('capability runner', () => {
  it('reports runtime facts when the probe exposes system information', async () => {
    const probe = fakeProbe({ kind: 'electron', system: windowsSystem })
    const report = await runCapability('runtime-info', { probe })
    expect(report.result).toBe('pass')
    expect(report.id).toBe('runtime-info')
    expect(report.runtime).toBe('electron')
    expect(report.detail).toContain('windows')
    expect(report.osSupport.windows).toBe('available')
    expect(report.checkedAt).toBeGreaterThan(0)
  })

  it('passes disk capacity when free space is healthy and fails when it is low', async () => {
    const healthy = await runCapability('disk-health', { probe: fakeProbe({ kind: 'electron', system: windowsSystem, disk: healthyDisk }) })
    expect(healthy.result).toBe('pass')
    expect(healthy.detail).toContain('GB free')

    const full = await runCapability('disk-health', { probe: fakeProbe({ kind: 'electron', system: windowsSystem, disk: fullDisk }) })
    expect(full.result).toBe('fail')
    expect(full.detail).toContain('critical')
  })

  it('never upgrades browser storage quota to disk health', async () => {
    const report = await runCapability('disk-health', {
      probe: fakeProbe({
        kind: 'browser',
        system: null,
        disk: null,
        estimate: { quota: 10_000, usage: 1_000 },
        signals: {
          hardwareConcurrency: 4,
          deviceMemoryGb: null,
          onLine: true,
          userAgent: 'test',
          platform: 'Win32',
          language: 'en',
          timezone: 'UTC',
          secureContext: true,
        },
      }),
    })
    expect(report.result).toBe('inconclusive')
    expect(report.detail).toContain('not disk health')
    expect(limitationOf(report)?.reason).toContain('storage quota')
  })

  it('returns unsupported with a limitation when disk capacity is unobservable', async () => {
    const report = await runCapability('disk-health', { probe: fakeProbe({ kind: 'node' }) })
    expect(report.result).toBe('unsupported')
    expect(limitationOf(report)?.reason).toBeTruthy()
  })

  it('always reports update-check as unsupported instead of simulating success', async () => {
    for (const system of [windowsSystem, macSystem, null]) {
      const report = await runCapability('update-check', { probe: fakeProbe({ kind: system ? 'electron' : 'browser', system }) })
      expect(report.result).toBe('unsupported')
      expect(report.osSupport.windows).toBe('none')
      expect(limitationOf(report)?.reason).toContain('signed update feed')
    }
  })

  it('flags VPN-like interfaces but stays inconclusive without them', async () => {
    const withVpn = await runCapability('vpn-status', {
      probe: fakeProbe({ kind: 'electron', system: windowsSystem, interfaces: ['Ethernet', 'WireGuard Tunnel'] }),
    })
    expect(withVpn.result).toBe('pass')
    expect(withVpn.detail).toContain('WireGuard Tunnel')

    const withoutVpn = await runCapability('vpn-status', {
      probe: fakeProbe({ kind: 'electron', system: windowsSystem, interfaces: ['Ethernet', 'Wi-Fi'] }),
    })
    expect(withoutVpn.result).toBe('inconclusive')
    expect(withoutVpn.detail).toContain('does not prove')
    expect(limitationOf(withoutVpn)?.reason).toContain('Interface names only')

    const browser = await runCapability('vpn-status', { probe: fakeProbe({ kind: 'browser', signals: { hardwareConcurrency: 4, deviceMemoryGb: null, onLine: true, userAgent: 'test', platform: 'Win32', language: 'en', timezone: 'UTC', secureContext: true } }) })
    expect(browser.result).toBe('unsupported')
  })

  it('verifies persisted state and backup documents honestly', async () => {
    const probe = fakeProbe({ kind: 'electron', system: windowsSystem })
    const good = await runCapability('backup-verify', { probe, persisted: () => emptyAppData() })
    expect(good.result).toBe('pass')

    const bad = await runCapability('backup-verify', { probe, persisted: () => ({ schemaVersion: 1, workspaces: 'nope' }) })
    expect(bad.result).toBe('fail')

    const empty = await runCapability('backup-verify', { probe, persisted: () => null })
    expect(empty.result).toBe('inconclusive')

    const document = backupOf()
    const valid = await runCapability('backup-verify', { probe, backupDocument: document })
    expect(valid.result).toBe('pass')

    const tampered = { ...document, data: { ...document.data, session: { ...document.data.session, bundleExports: 9 } } }
    const mismatch = await runCapability('backup-verify', { probe, backupDocument: tampered })
    expect(mismatch.result).toBe('fail')
    expect(mismatch.detail).toContain('checksum mismatch')
  })

  it('keeps per-OS support levels on every report', async () => {
    const { os, reports } = await runCapabilityMatrix({ probe: fakeProbe({ kind: 'electron', system: macSystem, disk: healthyDisk }) })
    expect(os).toBe('macos')
    for (const report of reports) {
      expect(report.osSupport.macos).toBeDefined()
      expect(report.osSupport.windows).toBeDefined()
      expect(report.osSupport.linux).toBeDefined()
    }
    const update = reports.find((report) => report.id === 'update-check')
    expect(update?.osSupport.macos).toBe('none')
    const disk = reports.find((report) => report.id === 'disk-health')
    expect(disk?.osSupport.macos).toBe('partial')
  })

  it('reports limited OS facts in a browser without pretending they are complete', async () => {
    const report = await runCapability('runtime-info', {
      probe: fakeProbe({
        kind: 'browser',
        signals: {
          hardwareConcurrency: 8,
          deviceMemoryGb: 8,
          onLine: true,
          userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
          platform: 'Win32',
          language: 'en-US',
          timezone: 'Europe/Berlin',
          secureContext: true,
        },
      }),
    })
    expect(report.result).toBe('pass')
    expect(report.metadata?.os).toBe('windows')
    expect(limitationOf(report)?.reason).toContain('browser runtime')
  })

  it('describes every capability without a shell command', () => {
    for (const id of CAPABILITY_IDS) {
      const spec = capabilitySpec(id)
      expect(spec.safetyLevel).toBe('read-only')
      expect(spec.requiresAdmin).toBe(false)
      expect(spec.command).not.toMatch(/(^|\s)(powershell|cmd|bash|sh|wmic|reg|sudo)(\s|$)/i)
      expect(Object.keys(spec.osSupport).sort()).toEqual(['linux', 'macos', 'unknown', 'windows'])
    }
  })
})
