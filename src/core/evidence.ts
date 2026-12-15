/**
 * Evidence bundle construction and rendering.
 *
 * The bundle is the honest record of what the app observed: the capability
 * matrix as presented, the recorded checks and every structured limitation.
 */

import type { Actor, CapabilityReport, CheckRecord, EvidenceBundle, OsKind, SystemInfo } from './types'

export interface EvidenceInput {
  actor: Actor
  system: SystemInfo | null
  capabilityMatrix: CapabilityReport[]
  checks: CheckRecord[]
  generatedAt: number
}

interface ReportMetadata {
  os?: OsKind
  supportLevel?: string
  limitation?: { reason?: string }
}

export function collectLimitations(reports: CapabilityReport[]): string[] {
  const seen = new Set<string>()
  const limitations: string[] = []
  const push = (text: string) => {
    if (seen.has(text)) return
    seen.add(text)
    limitations.push(text)
  }
  for (const report of reports) {
    const metadata = report.metadata as ReportMetadata | undefined
    const reason = metadata?.limitation?.reason
    if (reason) push(`${report.name}: ${reason}`)
    if (report.result === 'unsupported' || report.result === 'inconclusive') {
      push(`${report.name} (${report.result}): ${report.detail}`)
    }
  }
  return limitations
}

export function buildEvidenceBundle(input: EvidenceInput): EvidenceBundle {
  return {
    generatedAt: input.generatedAt,
    actor: { id: input.actor.id, name: input.actor.name, role: input.actor.role },
    system: input.system,
    capabilityMatrix: input.capabilityMatrix,
    checks: input.checks,
    limitations: collectLimitations(input.capabilityMatrix),
  }
}

function formatTime(timestamp: number): string {
  if (timestamp === 0) return 'never'
  return new Date(timestamp).toISOString()
}

function supportForReport(report: CapabilityReport, os: OsKind): string {
  return report.osSupport[os] ?? 'none'
}

export function renderEvidenceMarkdown(bundle: EvidenceBundle): string {
  const os = bundle.system?.os ?? 'unknown'
  const lines: string[] = []
  lines.push('# SysPilot Reliability evidence bundle')
  lines.push('')
  lines.push(`Generated: ${formatTime(bundle.generatedAt)}`)
  lines.push(`Actor: ${bundle.actor.name} (${bundle.actor.role})`)
  if (bundle.system) {
    lines.push(
      `System: ${bundle.system.os} ${bundle.system.arch}, ${bundle.system.cpuCount} CPU(s), ${bundle.system.totalMemoryGb} GB RAM, ${bundle.system.platformVersion}`,
    )
  } else {
    lines.push('System: not observed (no desktop bridge in this runtime)')
  }
  lines.push('')
  lines.push('## Capability matrix')
  lines.push('')
  lines.push('| Capability | Result | Support on this OS | Detail |')
  lines.push('| --- | --- | --- | --- |')
  for (const report of bundle.capabilityMatrix) {
    lines.push(
      `| ${report.name} | ${report.result} | ${supportForReport(report, os)} | ${report.detail.replace(/\|/g, '\\|')} |`,
    )
  }
  lines.push('')
  lines.push('## Recorded checks')
  lines.push('')
  if (bundle.checks.length === 0) {
    lines.push('No checks have been recorded in this workspace.')
  } else {
    lines.push('| At | Capability | Result | Runtime | Detail |')
    lines.push('| --- | --- | --- | --- | --- |')
    for (const check of bundle.checks) {
      lines.push(
        `| ${formatTime(check.at)} | ${check.capabilityId} | ${check.result} | ${check.runtime} | ${check.detail.replace(/\|/g, '\\|')} |`,
      )
    }
  }
  lines.push('')
  lines.push('## Limitations')
  lines.push('')
  if (bundle.limitations.length === 0) {
    lines.push('No structured limitations were reported for this run.')
  } else {
    for (const limitation of bundle.limitations) lines.push(`- ${limitation}`)
  }
  lines.push('')
  lines.push('_Read-only observations. No shell command was executed and no system setting was changed._')
  return lines.join('\n')
}

export function renderEvidenceJson(bundle: EvidenceBundle): string {
  return JSON.stringify(bundle, null, 2)
}
