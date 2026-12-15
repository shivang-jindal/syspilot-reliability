/**
 * Domain model for SysPilot Reliability.
 *
 * Local-first maintenance and evidence records. Nothing here assumes a network
 * connection, a privileged shell, or an OS management framework. Every durable
 * record is validated at the storage boundary before it is trusted.
 */

export const SCHEMA_VERSION = 1
export const BACKUP_FORMAT = 'syspilot.reliability.backup'

export type CapabilityId = 'runtime-info' | 'disk-health' | 'backup-verify' | 'update-check' | 'vpn-status'
export type CheckResult = 'pass' | 'fail' | 'unsupported' | 'inconclusive'
export type RuntimeKind = 'browser' | 'electron' | 'node' | 'unknown'
export type OsKind = 'windows' | 'linux' | 'macos' | 'unknown'
export type SupportLevel = 'available' | 'partial' | 'none'

export type Role = 'operator' | 'reviewer' | 'admin'
export type ApprovalAction =
  | 'verify-item'
  | 'acknowledge-item'
  | 'create-rollback-note'
  | 'revert-item'
  | 'export-bundle'
export type ApprovalTier = 'auto' | 'review' | 'dual'
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'executed'
export type AuditSource = 'local' | 'runtime' | 'restore' | 'system'
export type ItemStatus = 'open' | 'verified' | 'acknowledged'

/** Structured description of a read-only probe. Never a shell command. */
export interface CapabilitySpec {
  id: CapabilityId
  name: string
  description: string
  command: string
  requiresAdmin: boolean
  safetyLevel: 'read-only' | 'limited-write' | 'full-control'
  permissions: string[]
  source: string
  osSupport: Record<OsKind, SupportLevel>
  limits?: { maxDurationMs?: number; maxMetadataBytes?: number }
}

/** A capability definition plus the honest result of the last observation. */
export interface CapabilityReport extends CapabilitySpec {
  result: CheckResult
  detail: string
  metadata?: Record<string, unknown>
  checkedAt: number
  runtime: RuntimeKind
}

export interface SystemInfo {
  os: OsKind
  arch: 'x64' | 'arm64' | 'unknown'
  platformVersion: string
  cpuCount: number
  totalMemoryGb: number
  freeMemoryGb: number
  uptimeSeconds: number
}

export interface Workspace {
  id: string
  name: string
  createdAt: number
}

export interface Actor {
  id: string
  workspaceId: string
  name: string
  role: Role
  createdAt: number
}

export interface MaintenanceItem {
  id: string
  workspaceId: string
  title: string
  detail: string
  source: string
  status: ItemStatus
  capabilityId?: CapabilityId
  dedupeKey?: string
  createdAt: number
  updatedAt: number
  verifiedAt?: number
  acknowledgedAt?: number
}

export interface CheckRecord {
  id: string
  workspaceId: string
  capabilityId: CapabilityId
  result: CheckResult
  detail: string
  metadata?: Record<string, unknown>
  at: number
  runtime: RuntimeKind
  source: string
}

export interface RollbackNote {
  id: string
  workspaceId: string
  itemId: string
  action: ApprovalAction
  previousStatus: ItemStatus
  text: string
  createdBy: string
  idempotencyKey: string
  applied: boolean
  createdAt: number
}

export interface ApprovalRequest {
  id: string
  workspaceId: string
  action: ApprovalAction
  targetId: string
  requestedBy: string
  createdAt: number
  status: ApprovalStatus
  approvals: string[]
  /** Payload and tier frozen when the request was made. */
  payload?: Record<string, unknown>
  resolvedAt?: number
  executedAt?: number
}

export interface AuditEntry {
  seq: number
  workspaceId: string
  at: number
  actorId: string
  action: string
  targetType: string
  targetId: string
  detail: string
  before?: unknown
  after?: unknown
  source: AuditSource
}

export interface ApprovalPolicy {
  tiers: Record<ApprovalAction, ApprovalTier>
}

export interface Settings {
  policy: ApprovalPolicy
}

export interface SessionState {
  bundleExports: number
  lastBundleAt?: number
}

export interface AppData {
  schemaVersion: number
  workspaces: Workspace[]
  actors: Actor[]
  items: MaintenanceItem[]
  checks: CheckRecord[]
  rollbackNotes: RollbackNote[]
  approvals: ApprovalRequest[]
  audit: AuditEntry[]
  settings: Settings
  session: SessionState
}

export interface EvidenceBundle {
  generatedAt: number
  actor: { id: string; name: string; role: Role }
  system: SystemInfo | null
  /** The capability matrix as presented to the operator, with last results. */
  capabilityMatrix: CapabilityReport[]
  checks: CheckRecord[]
  limitations: string[]
}

export interface BackupDocument {
  format: typeof BACKUP_FORMAT
  schemaVersion: number
  exportedAt: number
  source: string
  actor: { id: string; name: string; role: Role }
  evidence: EvidenceBundle
  data: AppData
  checksum: string
}

export function clone<T>(value: T): T {
  return structuredClone(value)
}

export function emptyAppData(): AppData {
  return {
    schemaVersion: SCHEMA_VERSION,
    workspaces: [],
    actors: [],
    items: [],
    checks: [],
    rollbackNotes: [],
    approvals: [],
    audit: [],
    settings: {
      policy: {
        tiers: {
          'verify-item': 'review',
          'acknowledge-item': 'review',
          'create-rollback-note': 'dual',
          'revert-item': 'dual',
          'export-bundle': 'auto',
        },
      },
    },
    session: { bundleExports: 0 },
  }
}
