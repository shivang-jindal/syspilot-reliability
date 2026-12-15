/**
 * Validated export/restore with a non-destructive plan.
 *
 * A malformed or checksum-mismatched document is rejected before anything is
 * replaced. `planRestore` always reports a diff; the caller decides to apply.
 */

import { checksum } from './ids'
import { systemClock, type Clock } from './time'
import {
  BACKUP_FORMAT,
  clone,
  SCHEMA_VERSION,
  type Actor,
  type AppData,
  type BackupDocument,
  type EvidenceBundle,
} from './types'
import { validateBackupDocument, type ValidationReport } from './validation'

export interface RestorePlan {
  ok: boolean
  errors: string[]
  checksumValid: boolean
  validation: ValidationReport
  summary: Array<{ domain: string; before: number; after: number }>
  replaces?: AppData
}

export interface BackupInput {
  data: AppData
  source: string
  actor: Actor
  evidence: EvidenceBundle
  clock?: Clock
}

const DOMAINS: Array<{ key: keyof AppData; label: string }> = [
  { key: 'workspaces', label: 'workspaces' },
  { key: 'actors', label: 'actors' },
  { key: 'items', label: 'items' },
  { key: 'checks', label: 'checks' },
  { key: 'rollbackNotes', label: 'rollbackNotes' },
  { key: 'approvals', label: 'approvals' },
  { key: 'audit', label: 'audit' },
]

export function createBackup(input: BackupInput): BackupDocument {
  const clock = input.clock ?? systemClock
  const data = clone(input.data)
  return {
    format: BACKUP_FORMAT,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: clock(),
    source: input.source,
    actor: { id: input.actor.id, name: input.actor.name, role: input.actor.role },
    evidence: clone(input.evidence),
    data,
    checksum: checksum(data),
  }
}

export function planRestore(current: AppData, document: unknown): RestorePlan {
  const validation = validateBackupDocument(document)
  const errors: string[] = [...validation.errors]
  const doc = document as BackupDocument | null
  const checksumValid = Boolean(doc && validation.ok && checksum(doc.data) === doc.checksum)

  if (!validation.ok) errors.push('Restore blocked: the document failed shape validation')
  if (validation.ok && !checksumValid) {
    errors.push('Restore blocked: checksum mismatch (the backup is corrupted or was edited)')
  }

  const summary = DOMAINS.map((domain) => ({
    domain: domain.label,
    before: Array.isArray(current[domain.key]) ? (current[domain.key] as unknown[]).length : 0,
    after: validation.ok && doc && Array.isArray(doc.data[domain.key]) ? (doc.data[domain.key] as unknown[]).length : 0,
  }))

  const ok = errors.length === 0
  return {
    ok,
    errors,
    checksumValid,
    validation,
    summary,
    replaces: ok && doc ? clone(doc.data) : undefined,
  }
}

export function backupToJson(document: BackupDocument): string {
  return JSON.stringify(document, null, 2)
}

export function parseBackupJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
