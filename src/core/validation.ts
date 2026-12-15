/**
 * Runtime validation at the storage boundary.
 *
 * Anything loaded from disk/localStorage or imported from a backup file is
 * untrusted. Validation is structural and checks the invariants the rest of the
 * app relies on (enums, finite timestamps, monotonic audit sequence).
 */

import {
  BACKUP_FORMAT,
  SCHEMA_VERSION,
  type AppData,
  type BackupDocument,
} from './types'

export interface ValidationReport {
  ok: boolean
  errors: string[]
}

const ROLES = ['operator', 'reviewer', 'admin'] as const
const ITEM_STATUSES = ['open', 'verified', 'acknowledged'] as const
const CHECK_RESULTS = ['pass', 'fail', 'unsupported', 'inconclusive'] as const
const RUNTIME_KINDS = ['browser', 'electron', 'node', 'unknown'] as const
const CAPABILITY_IDS = ['runtime-info', 'disk-health', 'backup-verify', 'update-check', 'vpn-status'] as const
const APPROVAL_ACTIONS = [
  'verify-item',
  'acknowledge-item',
  'create-rollback-note',
  'revert-item',
  'export-bundle',
] as const
const APPROVAL_TIERS = ['auto', 'review', 'dual'] as const
const APPROVAL_STATUSES = ['pending', 'approved', 'rejected', 'executed'] as const
const AUDIT_SOURCES = ['local', 'runtime', 'restore', 'system'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isString(value: unknown): value is string {
  return typeof value === 'string'
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isOptionalNumber(value: unknown): boolean {
  return value === undefined || isFiniteNumber(value)
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || isString(value)
}

function field(report: ValidationReport, record: Record<string, unknown>, key: string, path: string): unknown {
  if (!(key in record)) report.errors.push(`${path}.${key} is missing`)
  return record[key]
}

function stringField(
  report: ValidationReport,
  record: Record<string, unknown>,
  key: string,
  path: string,
  options: { allowEmpty?: boolean; optional?: boolean } = {},
): string {
  if (options.optional && !(key in record)) return ''
  const value = field(report, record, key, path)
  if (!isString(value)) {
    report.errors.push(`${path}.${key} must be a string`)
    return ''
  }
  if (!options.allowEmpty && value.length === 0) report.errors.push(`${path}.${key} cannot be empty`)
  return value
}

function numberField(
  report: ValidationReport,
  record: Record<string, unknown>,
  key: string,
  path: string,
  options: { optional?: boolean; min?: number } = {},
): number {
  if (options.optional && !(key in record)) return 0
  const value = field(report, record, key, path)
  if (!isFiniteNumber(value)) {
    report.errors.push(`${path}.${key} must be a finite number`)
    return 0
  }
  if (options.min !== undefined && value < options.min) report.errors.push(`${path}.${key} must be >= ${options.min}`)
  return value
}

function booleanField(report: ValidationReport, record: Record<string, unknown>, key: string, path: string): boolean {
  const value = field(report, record, key, path)
  if (typeof value !== 'boolean') report.errors.push(`${path}.${key} must be a boolean`)
  return value === true
}

function enumField<T extends string>(
  report: ValidationReport,
  record: Record<string, unknown>,
  key: string,
  path: string,
  allowed: readonly T[],
): T | null {
  const value = stringField(report, record, key, path)
  if (value === '') return null
  if (!(allowed as readonly string[]).includes(value)) {
    report.errors.push(`${path}.${key} "${value}" is not one of ${allowed.join(', ')}`)
    return null
  }
  return value as T
}

function listField(
  report: ValidationReport,
  record: Record<string, unknown>,
  key: string,
  path: string,
  validate: (item: unknown, itemPath: string, report: ValidationReport) => void,
): unknown[] {
  const value = field(report, record, key, path)
  if (!Array.isArray(value)) {
    report.errors.push(`${path}.${key} must be an array`)
    return []
  }
  value.forEach((item, index) => validate(item, `${path}.${key}[${index}]`, report))
  return value
}

function validateRecord(
  value: unknown,
  path: string,
  report: ValidationReport,
  checks: (record: Record<string, unknown>, path: string, report: ValidationReport) => void,
): void {
  if (!isRecord(value)) {
    report.errors.push(`${path} must be an object`)
    return
  }
  checks(value, path, report)
}

function validateStringArray(report: ValidationReport, record: Record<string, unknown>, key: string, path: string): void {
  const value = field(report, record, key, path)
  if (!Array.isArray(value)) {
    report.errors.push(`${path}.${key} must be an array`)
    return
  }
  value.forEach((item, index) => {
    if (!isString(item) || item.length === 0) report.errors.push(`${path}.${key}[${index}] must be a non-empty string`)
  })
}

export function validateAppData(value: unknown): ValidationReport {
  const report: ValidationReport = { ok: false, errors: [] }

  if (!isRecord(value)) {
    report.errors.push('data must be an object')
    return report
  }

  const version = numberField(report, value, 'schemaVersion', 'data')
  if (version !== SCHEMA_VERSION) report.errors.push(`schemaVersion ${version} is not supported (expected ${SCHEMA_VERSION})`)

  listField(report, value, 'workspaces', 'data', (item, path, r) =>
    validateRecord(item, path, r, (rec, p, rr) => {
      stringField(rr, rec, 'id', p)
      stringField(rr, rec, 'name', p)
      numberField(rr, rec, 'createdAt', p, { min: 0 })
    }),
  )

  listField(report, value, 'actors', 'data', (item, path, r) =>
    validateRecord(item, path, r, (rec, p, rr) => {
      stringField(rr, rec, 'id', p)
      stringField(rr, rec, 'workspaceId', p)
      stringField(rr, rec, 'name', p)
      enumField(rr, rec, 'role', p, ROLES)
      numberField(rr, rec, 'createdAt', p, { min: 0 })
    }),
  )

  listField(report, value, 'items', 'data', (item, path, r) =>
    validateRecord(item, path, r, (rec, p, rr) => {
      stringField(rr, rec, 'id', p)
      stringField(rr, rec, 'workspaceId', p)
      stringField(rr, rec, 'title', p)
      stringField(rr, rec, 'detail', p, { allowEmpty: true })
      stringField(rr, rec, 'source', p)
      enumField(rr, rec, 'status', p, ITEM_STATUSES)
      if ('capabilityId' in rec) enumField(rr, rec, 'capabilityId', p, CAPABILITY_IDS)
      if (!isOptionalString(rec.dedupeKey)) rr.errors.push(`${p}.dedupeKey must be a string when present`)
      numberField(rr, rec, 'createdAt', p, { min: 0 })
      numberField(rr, rec, 'updatedAt', p, { min: 0 })
      if (!isOptionalNumber(rec.verifiedAt)) rr.errors.push(`${p}.verifiedAt must be a number when present`)
      if (!isOptionalNumber(rec.acknowledgedAt)) rr.errors.push(`${p}.acknowledgedAt must be a number when present`)
    }),
  )

  listField(report, value, 'checks', 'data', (item, path, r) =>
    validateRecord(item, path, r, (rec, p, rr) => {
      stringField(rr, rec, 'id', p)
      stringField(rr, rec, 'workspaceId', p)
      enumField(rr, rec, 'capabilityId', p, CAPABILITY_IDS)
      enumField(rr, rec, 'result', p, CHECK_RESULTS)
      stringField(rr, rec, 'detail', p, { allowEmpty: true })
      numberField(rr, rec, 'at', p, { min: 0 })
      enumField(rr, rec, 'runtime', p, RUNTIME_KINDS)
      stringField(rr, rec, 'source', p)
    }),
  )

  listField(report, value, 'rollbackNotes', 'data', (item, path, r) =>
    validateRecord(item, path, r, (rec, p, rr) => {
      stringField(rr, rec, 'id', p)
      stringField(rr, rec, 'workspaceId', p)
      stringField(rr, rec, 'itemId', p)
      enumField(rr, rec, 'action', p, APPROVAL_ACTIONS)
      enumField(rr, rec, 'previousStatus', p, ITEM_STATUSES)
      stringField(rr, rec, 'text', p)
      stringField(rr, rec, 'createdBy', p)
      stringField(rr, rec, 'idempotencyKey', p)
      booleanField(rr, rec, 'applied', p)
      numberField(rr, rec, 'createdAt', p, { min: 0 })
    }),
  )

  listField(report, value, 'approvals', 'data', (item, path, r) =>
    validateRecord(item, path, r, (rec, p, rr) => {
      stringField(rr, rec, 'id', p)
      stringField(rr, rec, 'workspaceId', p)
      enumField(rr, rec, 'action', p, APPROVAL_ACTIONS)
      stringField(rr, rec, 'targetId', p)
      stringField(rr, rec, 'requestedBy', p)
      numberField(rr, rec, 'createdAt', p, { min: 0 })
      enumField(rr, rec, 'status', p, APPROVAL_STATUSES)
      validateStringArray(rr, rec, 'approvals', p)
      if ('payload' in rec && rec.payload !== undefined && !isRecord(rec.payload)) {
        rr.errors.push(`${p}.payload must be an object when present`)
      }
      if (!isOptionalNumber(rec.resolvedAt)) rr.errors.push(`${p}.resolvedAt must be a number when present`)
      if (!isOptionalNumber(rec.executedAt)) rr.errors.push(`${p}.executedAt must be a number when present`)
    }),
  )

  listField(report, value, 'audit', 'data', (item, path, r) =>
    validateRecord(item, path, r, (rec, p, rr) => {
      const seq = numberField(rr, rec, 'seq', p, { min: 1 })
      if (seq !== Math.floor(seq)) rr.errors.push(`${p}.seq must be an integer`)
      stringField(rr, rec, 'workspaceId', p)
      numberField(rr, rec, 'at', p, { min: 0 })
      stringField(rr, rec, 'actorId', p)
      stringField(rr, rec, 'action', p)
      stringField(rr, rec, 'targetType', p)
      stringField(rr, rec, 'targetId', p)
      stringField(rr, rec, 'detail', p, { allowEmpty: true })
      enumField(rr, rec, 'source', p, AUDIT_SOURCES)
    }),
  )

  const audit = Array.isArray(value.audit) ? (value.audit as Array<Record<string, unknown>>) : []
  for (let index = 1; index < audit.length; index += 1) {
    const previous = audit[index - 1]?.seq
    const current = audit[index]?.seq
    if (typeof previous === 'number' && typeof current === 'number' && current <= previous) {
      report.errors.push(`data.audit[${index}].seq must be greater than the previous entry (append-only trail)`)
    }
  }

  validateRecord(value.settings, 'data.settings', report, (rec, p, rr) => {
    validateRecord(rec.policy, `${p}.policy`, rr, (policy, pp, pr) => {
      validateRecord(policy.tiers, `${pp}.tiers`, pr, (tiers, tp, tr) => {
        for (const action of APPROVAL_ACTIONS) {
          const tier = stringField(tr, tiers, action, tp)
          if (!(APPROVAL_TIERS as readonly string[]).includes(tier)) {
            tr.errors.push(`${tp}.${action} is not a valid tier`)
          }
        }
      })
    })
  })

  validateRecord(value.session, 'data.session', report, (rec, p, rr) => {
    numberField(rr, rec, 'bundleExports', p, { min: 0 })
    if (!isOptionalNumber(rec.lastBundleAt)) rr.errors.push(`${p}.lastBundleAt must be a number when present`)
  })

  report.ok = report.errors.length === 0
  return report
}

export function validateBackupDocument(value: unknown): ValidationReport {
  const report: ValidationReport = { ok: false, errors: [] }
  if (!isRecord(value)) {
    report.errors.push('backup must be an object')
    return report
  }
  if (value.format !== BACKUP_FORMAT) report.errors.push(`backup format must be "${BACKUP_FORMAT}"`)
  const version = numberField(report, value, 'schemaVersion', 'backup')
  if (version !== SCHEMA_VERSION) report.errors.push(`backup schemaVersion ${version} is not supported`)
  numberField(report, value, 'exportedAt', 'backup', { min: 0 })
  stringField(report, value, 'source', 'backup')
  stringField(report, value, 'checksum', 'backup')

  validateRecord(value.actor, 'backup.actor', report, (rec, p, rr) => {
    stringField(rr, rec, 'id', p)
    stringField(rr, rec, 'name', p)
    enumField(rr, rec, 'role', p, ROLES)
  })

  if (!isRecord(value.evidence)) {
    report.errors.push('backup.evidence must be an object')
  } else {
    numberField(report, value.evidence as Record<string, unknown>, 'generatedAt', 'backup.evidence', { min: 0 })
    if (!Array.isArray((value.evidence as Record<string, unknown>).capabilityMatrix)) {
      report.errors.push('backup.evidence.capabilityMatrix must be an array')
    }
    if (!Array.isArray((value.evidence as Record<string, unknown>).limitations)) {
      report.errors.push('backup.evidence.limitations must be an array')
    }
  }

  const dataReport = validateAppData(value.data)
  for (const error of dataReport.errors) report.errors.push(`data: ${error}`)

  report.ok = report.errors.length === 0
  return report
}

export function asAppData(value: unknown): AppData {
  const report = validateAppData(value)
  if (!report.ok) throw new Error(`Invalid application data: ${report.errors.join('; ')}`)
  return value as AppData
}

export function asBackupDocument(value: unknown): BackupDocument {
  const report = validateBackupDocument(value)
  if (!report.ok) throw new Error(`Invalid backup: ${report.errors.join('; ')}`)
  return value as BackupDocument
}
