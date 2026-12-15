/**
 * Local-first domain store.
 *
 * Every mutation goes through `transact`, which clones state, applies the
 * change, appends one append-only audit entry with before/after snapshots,
 * persists and only then commits and notifies subscribers. There is no silent
 * mutation path, and a failed storage write never commits in-memory state.
 */

import { ValidationError } from './errors'
import { newId } from './ids'
import { LocalStoragePersistence, type PersistenceAdapter } from './persistence'
import { systemClock, type Clock } from './time'
import {
  clone,
  emptyAppData,
  type Actor,
  type AppData,
  type ApprovalAction,
  type ApprovalRequest,
  type ApprovalTier,
  type AuditEntry,
  type AuditSource,
  type CapabilityReport,
  type CheckRecord,
  type ItemStatus,
  type MaintenanceItem,
  type Role,
  type RollbackNote,
  type Workspace,
} from './types'
import { validateAppData } from './validation'

interface TransactOptions<T> {
  actorId: string
  workspaceId: string
  action: string
  targetType: string
  targetId: string
  detail: string
  source?: AuditSource
  mutate: (draft: AppData) => T
}

export interface StoreOptions {
  persistence?: PersistenceAdapter
  clock?: Clock
}

export interface RollbackNoteInput {
  itemId: string
  action: ApprovalAction
  previousStatus: ItemStatus
  text: string
  idempotencyKey: string
}

export interface ItemFromCheck {
  item: MaintenanceItem
  created: boolean
}

export class ReliabilityStore {
  private data: AppData
  private readonly listeners = new Set<() => void>()
  readonly persistence: PersistenceAdapter
  private readonly clock: Clock
  /** Set when stored data existed but failed validation; the UI shows it. */
  readonly loadWarning: string | null

  constructor(options: StoreOptions = {}) {
    this.persistence = options.persistence ?? new LocalStoragePersistence()
    this.clock = options.clock ?? systemClock
    const loaded = this.persistence.load()
    if (loaded === null) {
      this.data = emptyAppData()
      this.loadWarning = null
    } else {
      const report = validateAppData(loaded)
      if (report.ok) {
        this.data = clone(loaded as AppData)
        this.loadWarning = null
      } else {
        this.data = emptyAppData()
        this.loadWarning = `Stored data failed validation and was not loaded: ${report.errors.slice(0, 3).join('; ')}`
      }
    }
  }

  getState = (): Readonly<AppData> => this.data

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }

  private snapshot(data: AppData, type: string, id: string): unknown | undefined {
    const table: Record<string, Array<{ id: string }>> = {
      workspace: data.workspaces,
      actor: data.actors,
      item: data.items,
      check: data.checks,
      rollbackNote: data.rollbackNotes,
      approval: data.approvals,
    }
    if (table[type]) return clone(table[type].find((item) => item.id === id))
    if (type === 'settings') return clone(data.settings)
    if (type === 'session') return clone(data.session)
    if (type === 'data') return clone(data)
    return undefined
  }

  private transact<T>(options: TransactOptions<T>): T {
    const draft = clone(this.data)
    const before = this.snapshot(this.data, options.targetType, options.targetId)
    const result = options.mutate(draft)
    const after = this.snapshot(draft, options.targetType, options.targetId)
    const seq = (draft.audit.at(-1)?.seq ?? 0) + 1
    draft.audit.push({
      seq,
      workspaceId: options.workspaceId,
      at: this.clock(),
      actorId: options.actorId,
      action: options.action,
      targetType: options.targetType,
      targetId: options.targetId,
      detail: options.detail,
      before,
      after,
      source: options.source ?? 'local',
    })
    // Persist before committing: if storage fails, live state must not change.
    this.persistence.save(draft)
    this.data = draft
    this.emit()
    return clone(result)
  }

  // ---- workspaces and actors ---------------------------------------------

  createWorkspace(name: string, actorId = 'system'): Workspace {
    const trimmed = name.trim()
    if (!trimmed) throw new ValidationError('Workspace name cannot be empty')
    const workspace: Workspace = { id: newId('ws'), name: trimmed, createdAt: this.clock() }
    return this.transact({
      actorId,
      workspaceId: workspace.id,
      action: 'workspace.created',
      targetType: 'workspace',
      targetId: workspace.id,
      detail: `Created workspace "${trimmed}"`,
      mutate: (draft) => {
        draft.workspaces.push(workspace)
        return workspace
      },
    })
  }

  renameWorkspace(workspaceId: string, name: string, actorId: string): Workspace {
    const trimmed = name.trim()
    if (!trimmed) throw new ValidationError('Workspace name cannot be empty')
    let updated!: Workspace
    this.transact({
      actorId,
      workspaceId,
      action: 'workspace.renamed',
      targetType: 'workspace',
      targetId: workspaceId,
      detail: `Renamed workspace to "${trimmed}"`,
      mutate: (draft) => {
        const workspace = draft.workspaces.find((candidate) => candidate.id === workspaceId)
        if (!workspace) throw new ValidationError(`Workspace ${workspaceId} not found`)
        workspace.name = trimmed
        updated = clone(workspace)
      },
    })
    return updated
  }

  addActor(workspaceId: string, name: string, role: Role, actorId: string): Actor {
    const trimmed = name.trim()
    if (!trimmed) throw new ValidationError('Actor name cannot be empty')
    const actor: Actor = { id: newId('actor'), workspaceId, name: trimmed, role, createdAt: this.clock() }
    return this.transact({
      actorId,
      workspaceId,
      action: 'actor.added',
      targetType: 'actor',
      targetId: actor.id,
      detail: `Added ${role} "${trimmed}"`,
      mutate: (draft) => {
        draft.actors.push(actor)
        return actor
      },
    })
  }

  // ---- checks and maintenance items --------------------------------------

  recordCheck(workspaceId: string, report: CapabilityReport, actorId: string): CheckRecord {
    const record: CheckRecord = {
      id: newId('check'),
      workspaceId,
      capabilityId: report.id,
      result: report.result,
      detail: report.detail,
      metadata: report.metadata ? clone(report.metadata) : undefined,
      at: report.checkedAt,
      runtime: report.runtime,
      source: report.source,
    }
    this.transact({
      actorId,
      workspaceId,
      action: 'check.recorded',
      targetType: 'check',
      targetId: record.id,
      detail: `${report.name}: ${report.result}`,
      source: 'runtime',
      mutate: (draft) => void draft.checks.push(record),
    })
    return record
  }

  /**
   * Turns a failed check into a maintenance item. An active item with the same
   * dedupeKey (open or acknowledged) is refreshed instead of duplicated; once an
   * item is verified, a new failure is a new incident.
   */
  createItemFromFailure(workspaceId: string, report: CapabilityReport, actorId: string): ItemFromCheck {
    const dedupeKey = `capability:${report.id}`
    const existing = this.data.items.find(
      (item) =>
        item.workspaceId === workspaceId &&
        item.dedupeKey === dedupeKey &&
        (item.status === 'open' || item.status === 'acknowledged'),
    )
    const itemId = existing?.id ?? newId('item')
    let created = false
    let result!: MaintenanceItem
    this.transact({
      actorId,
      workspaceId,
      action: existing ? 'item.recurred' : 'item.created',
      targetType: 'item',
      targetId: itemId,
      detail: existing
        ? `Failure recurred for ${report.name}`
        : `Created maintenance item from ${report.name} failure`,
      source: 'runtime',
      mutate: (draft) => {
        const now = this.clock()
        const item = draft.items.find((candidate) => candidate.id === itemId)
        if (item) {
          item.detail = report.detail
          item.updatedAt = now
          result = clone(item)
          return
        }
        const next: MaintenanceItem = {
          id: itemId,
          workspaceId,
          title: `${report.name} check failed`,
          detail: report.detail,
          source: report.source,
          status: 'open',
          capabilityId: report.id,
          dedupeKey,
          createdAt: now,
          updatedAt: now,
        }
        draft.items.push(next)
        created = true
        result = clone(next)
      },
    })
    return { item: result, created }
  }

  setItemStatus(
    workspaceId: string,
    itemId: string,
    status: ItemStatus,
    actorId: string,
    source: AuditSource = 'local',
  ): MaintenanceItem {
    let updated!: MaintenanceItem
    this.transact({
      actorId,
      workspaceId,
      action: `item.${status}`,
      targetType: 'item',
      targetId: itemId,
      detail: `Item marked ${status}`,
      source,
      mutate: (draft) => {
        const item = draft.items.find((candidate) => candidate.id === itemId)
        if (!item) throw new ValidationError(`Item ${itemId} not found`)
        item.status = status
        item.updatedAt = this.clock()
        if (status === 'verified') item.verifiedAt = this.clock()
        if (status === 'acknowledged') item.acknowledgedAt = this.clock()
        updated = clone(item)
      },
    })
    return updated
  }

  // ---- rollback notes -----------------------------------------------------

  createRollbackNote(workspaceId: string, input: RollbackNoteInput, actorId: string): RollbackNote {
    const existing = this.data.rollbackNotes.find(
      (note) => note.workspaceId === workspaceId && note.idempotencyKey === input.idempotencyKey,
    )
    if (existing) return clone(existing)
    const note: RollbackNote = {
      id: newId('rollback'),
      workspaceId,
      itemId: input.itemId,
      action: input.action,
      previousStatus: input.previousStatus,
      text: input.text,
      createdBy: actorId,
      idempotencyKey: input.idempotencyKey,
      applied: false,
      createdAt: this.clock(),
    }
    this.transact({
      actorId,
      workspaceId,
      action: 'rollback-note.created',
      targetType: 'rollbackNote',
      targetId: note.id,
      detail: `Recorded rollback note for item ${input.itemId}`,
      mutate: (draft) => {
        draft.rollbackNotes.push(note)
        return note
      },
    })
    return clone(note)
  }

  markRollbackNoteApplied(workspaceId: string, noteId: string, actorId: string): RollbackNote {
    let updated!: RollbackNote
    this.transact({
      actorId,
      workspaceId,
      action: 'rollback-note.applied',
      targetType: 'rollbackNote',
      targetId: noteId,
      detail: `Rollback note ${noteId} applied`,
      mutate: (draft) => {
        const note = draft.rollbackNotes.find((candidate) => candidate.id === noteId)
        if (!note) throw new ValidationError(`Rollback note ${noteId} not found`)
        note.applied = true
        updated = clone(note)
      },
    })
    return updated
  }

  // ---- approvals ----------------------------------------------------------

  createApproval(
    workspaceId: string,
    action: ApprovalAction,
    targetId: string,
    requestedBy: string,
    actorId: string,
    payload?: Record<string, unknown>,
  ): ApprovalRequest {
    const request: ApprovalRequest = {
      id: newId('appr'),
      workspaceId,
      action,
      targetId,
      requestedBy,
      createdAt: this.clock(),
      status: 'pending',
      approvals: [],
      payload: payload ? clone(payload) : undefined,
    }
    this.transact({
      actorId,
      workspaceId,
      action: 'approval.requested',
      targetType: 'approval',
      targetId: request.id,
      detail: `Approval requested for ${action} on ${targetId}`,
      mutate: (draft) => void draft.approvals.push(request),
    })
    return clone(request)
  }

  resolveApproval(
    workspaceId: string,
    requestId: string,
    approverId: string,
    approve: boolean,
    completed = false,
  ): ApprovalRequest {
    let resolved!: ApprovalRequest
    this.transact({
      actorId: approverId,
      workspaceId,
      action: approve ? 'approval.approved' : 'approval.rejected',
      targetType: 'approval',
      targetId: requestId,
      detail: approve ? `Approved by ${approverId}` : `Rejected by ${approverId}`,
      mutate: (draft) => {
        const request = draft.approvals.find((candidate) => candidate.id === requestId)
        if (!request) throw new ValidationError(`Approval ${requestId} not found`)
        if (approve) {
          if (!request.approvals.includes(approverId)) request.approvals.push(approverId)
          if (completed) {
            request.status = 'approved'
            request.resolvedAt = this.clock()
          }
        } else {
          request.status = 'rejected'
          request.resolvedAt = this.clock()
        }
        resolved = clone(request)
      },
    })
    return resolved
  }

  markApprovalExecuted(workspaceId: string, requestId: string, actorId: string): void {
    this.transact({
      actorId,
      workspaceId,
      action: 'approval.executed',
      targetType: 'approval',
      targetId: requestId,
      detail: `Executed approval ${requestId}`,
      mutate: (draft) => {
        const request = draft.approvals.find((candidate) => candidate.id === requestId)
        if (!request) throw new ValidationError(`Approval ${requestId} not found`)
        request.status = 'executed'
        request.executedAt = this.clock()
      },
    })
  }

  // ---- settings and session ----------------------------------------------

  setPolicyTier(workspaceId: string, action: ApprovalAction, tier: ApprovalTier, actorId: string): void {
    this.transact({
      actorId,
      workspaceId,
      action: 'settings.approval-tier',
      targetType: 'settings',
      targetId: 'settings',
      detail: `${action} now requires ${tier}`,
      mutate: (draft) => void (draft.settings.policy.tiers[action] = tier),
    })
  }

  recordBundleExport(workspaceId: string, actorId: string, format: string): void {
    this.transact({
      actorId,
      workspaceId,
      action: 'evidence.exported',
      targetType: 'session',
      targetId: 'session',
      detail: `Evidence bundle exported as ${format}`,
      mutate: (draft) => {
        draft.session.bundleExports += 1
        draft.session.lastBundleAt = this.clock()
      },
    })
  }

  // ---- evidence helpers ---------------------------------------------------

  auditFor(workspaceId?: string, targetId?: string): AuditEntry[] {
    return this.data.audit
      .filter((entry) => (workspaceId ? entry.workspaceId === workspaceId : true))
      .filter((entry) => (targetId ? entry.targetId === targetId : true))
      .sort((a, b) => a.seq - b.seq)
  }

  // ---- lifecycle ----------------------------------------------------------

  replaceData(data: AppData, actorId: string, source: AuditSource = 'restore'): void {
    const report = validateAppData(data)
    if (!report.ok) throw new ValidationError(`Refused to restore invalid data: ${report.errors.join('; ')}`)
    const next = clone(data)
    this.transact({
      actorId,
      workspaceId: next.workspaces[0]?.id ?? 'unknown',
      action: 'data.restored',
      targetType: 'data',
      targetId: 'data',
      detail: `Restored ${next.items.length} items, ${next.checks.length} checks and ${next.audit.length} audit entries`,
      source,
      mutate: (draft) => Object.assign(draft, next),
    })
  }

  reset(): void {
    this.data = emptyAppData()
    this.persistence.clear()
    this.emit()
  }
}
