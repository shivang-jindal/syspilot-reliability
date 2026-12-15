/**
 * Workflow orchestration.
 *
 * The service is the only place that combines store mutations with the
 * capability runner, approval policy and evidence export. UI code calls this
 * API instead of mutating the store directly.
 */

import {
  approvalsNeeded,
  canApprove,
  canRequest,
  isSatisfied,
  latestApproval,
  tierFor,
  tierForRequest,
} from './approval'
import { backupToJson, createBackup, parseBackupJson, planRestore, type RestorePlan } from './backup'
import { CAPABILITY_IDS, capabilitySpec, supportFor } from './capabilities'
import { ApprovalRequiredError, NotFoundError, PermissionError, ValidationError } from './errors'
import { buildEvidenceBundle, renderEvidenceJson, renderEvidenceMarkdown } from './evidence'
import { idempotencyKey, newId } from './ids'
import { createRuntimeProbe, type RuntimeProbe } from './runtime'
import { osFromPlatform, runCapability } from './runner'
import { ReliabilityStore } from './store'
import { systemClock, type Clock } from './time'
import {
  type Actor,
  type ApprovalAction,
  type ApprovalRequest,
  type ApprovalTier,
  type CapabilityId,
  type CapabilityReport,
  type CheckRecord,
  type EvidenceBundle,
  type ItemStatus,
  type MaintenanceItem,
  type OsKind,
  type Role,
  type RollbackNote,
  type RuntimeKind,
  type SystemInfo,
  type Workspace,
} from './types'

export interface ServiceOptions {
  store?: ReliabilityStore
  probe?: RuntimeProbe
  clock?: Clock
}

export interface BootstrapNames {
  workspace: string
  operator: string
  reviewer: string
  reviewer2: string
  admin: string
}

export interface BootstrapResult {
  workspaceId: string
  operatorId: string
  reviewerId: string
  reviewer2Id: string
  adminId: string
}

export interface RunChecksResult {
  os: OsKind
  runtime: RuntimeKind
  reports: CapabilityReport[]
  checks: CheckRecord[]
  created: MaintenanceItem[]
  updated: MaintenanceItem[]
}

export interface DownloadPayload {
  filename: string
  text: string
  mime: string
}

export interface ActionOutcome {
  status: 'executed' | 'approval-required'
  detail: string
  tier: ApprovalTier
  request?: ApprovalRequest
  download?: DownloadPayload
}

export interface ExecutionOutcome {
  ok: boolean
  detail: string
  download?: DownloadPayload
}

export interface EvidenceExport {
  bundle: EvidenceBundle
  text: string
  filename: string
  mime: string
}

export const DEFAULT_BOOTSTRAP: BootstrapNames = {
  workspace: 'My devices',
  operator: 'Operator',
  reviewer: 'Reviewer',
  reviewer2: 'Second reviewer',
  admin: 'Administrator',
}

const FORMAT_EXTENSION = { json: 'json', markdown: 'md' } as const
export type EvidenceFormat = keyof typeof FORMAT_EXTENSION

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class ReliabilityService {
  readonly store: ReliabilityStore
  readonly probe: RuntimeProbe
  readonly clock: Clock
  private lastSystem: SystemInfo | null = null

  constructor(options: ServiceOptions = {}) {
    this.store = options.store ?? new ReliabilityStore()
    this.probe = options.probe ?? createRuntimeProbe()
    this.clock = options.clock ?? systemClock
  }

  // ---- context ------------------------------------------------------------

  workspace(): Workspace | null {
    return this.store.getState().workspaces[0] ?? null
  }

  workspaceId(): string {
    const workspace = this.workspace()
    if (!workspace) throw new NotFoundError('Create a workspace first')
    return workspace.id
  }

  actors(): Actor[] {
    const workspace = this.workspace()
    if (!workspace) return []
    return this.store.getState().actors.filter((actor) => actor.workspaceId === workspace.id)
  }

  actor(id: string): Actor {
    const actor = this.store.getState().actors.find((candidate) => candidate.id === id)
    if (!actor) throw new NotFoundError(`Actor ${id} not found`)
    return actor
  }

  item(id: string): MaintenanceItem {
    const item = this.store.getState().items.find((candidate) => candidate.id === id)
    if (!item) throw new NotFoundError(`Item ${id} not found`)
    return item
  }

  approval(id: string): ApprovalRequest {
    const request = this.store.getState().approvals.find((candidate) => candidate.id === id)
    if (!request) throw new NotFoundError(`Approval ${id} not found`)
    return request
  }

  osHint(): OsKind {
    if (this.lastSystem) return this.lastSystem.os
    const signals = this.probe.browserSignals()
    return osFromPlatform(signals?.platform ?? signals?.userAgent ?? null)
  }

  supportLevel(id: CapabilityId): ReturnType<typeof supportFor> {
    return supportFor(id, this.osHint())
  }

  lastCheck(capabilityId: CapabilityId): CheckRecord | undefined {
    const workspace = this.workspace()
    if (!workspace) return undefined
    return this.store
      .getState()
      .checks.filter((check) => check.workspaceId === workspace.id && check.capabilityId === capabilityId)
      .sort((a, b) => b.at - a.at)[0]
  }

  pendingApprovals(): ApprovalRequest[] {
    const workspace = this.workspace()
    if (!workspace) return []
    return this.store.getState().approvals.filter(
      (request) =>
        request.workspaceId === workspace.id &&
        (request.status === 'pending' || (request.status === 'approved' && !request.executedAt)),
    )
  }

  // ---- setup --------------------------------------------------------------

  ensureWorkspace(names: Partial<BootstrapNames> = {}): BootstrapResult {
    if (this.workspace()) {
      const state = this.store.getState()
      const workspace = state.workspaces[0]
      const byRole = (role: Role, index = 0) =>
        state.actors.filter((actor) => actor.workspaceId === workspace.id && actor.role === role)[index]
      const first = byRole('operator') ?? state.actors.find((actor) => actor.workspaceId === workspace.id)
      const reviewers = state.actors.filter((actor) => actor.workspaceId === workspace.id && actor.role === 'reviewer')
      const admin = byRole('admin') ?? first
      if (!first || !admin) throw new ValidationError('Workspace exists without actors')
      return {
        workspaceId: workspace.id,
        operatorId: first.id,
        reviewerId: reviewers[0]?.id ?? admin.id,
        reviewer2Id: reviewers[1]?.id ?? admin.id,
        adminId: admin.id,
      }
    }
    return this.bootstrap({ ...DEFAULT_BOOTSTRAP, ...names })
  }

  bootstrap(names: BootstrapNames): BootstrapResult {
    const workspace = this.store.createWorkspace(names.workspace)
    const operator = this.store.addActor(workspace.id, names.operator, 'operator', 'system')
    const reviewer = this.store.addActor(workspace.id, names.reviewer, 'reviewer', 'system')
    const reviewer2 = this.store.addActor(workspace.id, names.reviewer2, 'reviewer', 'system')
    const admin = this.store.addActor(workspace.id, names.admin, 'admin', 'system')
    return {
      workspaceId: workspace.id,
      operatorId: operator.id,
      reviewerId: reviewer.id,
      reviewer2Id: reviewer2.id,
      adminId: admin.id,
    }
  }

  addActor(name: string, role: Role, actorId: string): Actor {
    const workspaceId = this.workspaceId()
    const actor = this.actor(actorId)
    if (actor.role !== 'admin') throw new PermissionError('Only an admin can add actors')
    return this.store.addActor(workspaceId, name, role, actorId)
  }

  renameWorkspace(name: string, actorId: string): Workspace {
    const workspaceId = this.workspaceId()
    if (this.actor(actorId).role !== 'admin') throw new PermissionError('Only an admin can rename the workspace')
    return this.store.renameWorkspace(workspaceId, name, actorId)
  }

  // ---- capability checks --------------------------------------------------

  async runChecks(actorId: string, ids: CapabilityId[] = CAPABILITY_IDS): Promise<RunChecksResult> {
    const workspaceId = this.workspaceId()
    this.actor(actorId)
    this.lastSystem = await this.probe.system()
    const persisted = () => this.store.persistence.load()
    const reports: CapabilityReport[] = []
    for (const id of ids) {
      reports.push(await runCapability(id, { probe: this.probe, clock: this.clock, persisted }))
    }
    const checks: CheckRecord[] = []
    const created: MaintenanceItem[] = []
    const updated: MaintenanceItem[] = []
    for (const report of reports) {
      checks.push(this.store.recordCheck(workspaceId, report, actorId))
      if (report.result === 'fail') {
        const result = this.store.createItemFromFailure(workspaceId, report, actorId)
        if (result.created) created.push(result.item)
        else updated.push(result.item)
      }
    }
    return {
      os: this.lastSystem?.os ?? this.osHint(),
      runtime: this.probe.kind,
      reports,
      checks,
      created,
      updated,
    }
  }

  async runCheck(id: CapabilityId, actorId: string): Promise<RunChecksResult> {
    return this.runChecks(actorId, [id])
  }

  // ---- evidence -----------------------------------------------------------

  private reportFor(id: CapabilityId): CapabilityReport {
    const spec = capabilitySpec(id)
    const check = this.lastCheck(id)
    const os = this.osHint()
    if (check) {
      return {
        ...spec,
        result: check.result,
        detail: check.detail,
        metadata: check.metadata,
        checkedAt: check.at,
        runtime: check.runtime,
      }
    }
    return {
      ...spec,
      result: 'inconclusive',
      detail: 'Not run in this workspace yet.',
      metadata: { os, supportLevel: supportFor(id, os) },
      checkedAt: 0,
      runtime: this.probe.kind,
    }
  }

  capabilityMatrix(): CapabilityReport[] {
    return CAPABILITY_IDS.map((id) => this.reportFor(id))
  }

  buildEvidence(actorId: string, format: EvidenceFormat = 'json'): EvidenceExport {
    const actor = this.actor(actorId)
    const workspaceId = this.workspaceId()
    const bundle = buildEvidenceBundle({
      actor,
      system: this.lastSystem,
      capabilityMatrix: this.capabilityMatrix(),
      checks: this.store
        .getState()
        .checks.filter((check) => check.workspaceId === workspaceId)
        .sort((a, b) => a.at - b.at),
      generatedAt: this.clock(),
    })
    const extension = FORMAT_EXTENSION[format]
    const stamp = new Date(bundle.generatedAt).toISOString().replace(/[:.]/g, '-')
    return {
      bundle,
      text: format === 'markdown' ? renderEvidenceMarkdown(bundle) : renderEvidenceJson(bundle),
      filename: `syspilot-evidence-${stamp}.${extension}`,
      mime: format === 'markdown' ? 'text/markdown' : 'application/json',
    }
  }

  exportEvidence(actorId: string, format: EvidenceFormat = 'json'): ActionOutcome {
    const actor = this.actor(actorId)
    if (!canRequest(actor.role, 'export-bundle')) {
      throw new PermissionError(`${actor.role} cannot export evidence`)
    }
    return this.performOrRequest('export-bundle', 'evidence', actorId, { format }, () => {
      const exportData = this.buildEvidence(actorId, format)
      this.store.recordBundleExport(this.workspaceId(), actorId, format)
      return { detail: `Evidence bundle exported as ${format}`, download: exportData }
    })
  }

  exportBackup(actorId: string): { text: string; filename: string } {
    const actor = this.actor(actorId)
    if (!canRequest(actor.role, 'export-bundle')) throw new PermissionError(`${actor.role} cannot export data`)
    const evidence = this.buildEvidence(actorId, 'json').bundle
    const document = createBackup({
      data: this.store.getState(),
      source: this.workspaceId(),
      actor,
      evidence,
      clock: this.clock,
    })
    const stamp = new Date(document.exportedAt).toISOString().replace(/[:.]/g, '-')
    return { text: backupToJson(document), filename: `syspilot-backup-${stamp}.json` }
  }

  restoreFromJson(text: string, actorId: string, apply: boolean): RestorePlan {
    const actor = this.actor(actorId)
    if (actor.role !== 'admin') throw new PermissionError('Only an admin can restore a backup')
    const plan = planRestore(this.store.getState(), parseBackupJson(text))
    if (apply && plan.ok && plan.replaces) {
      this.store.replaceData(plan.replaces, actorId)
    }
    return plan
  }

  // ---- approvals ----------------------------------------------------------

  private requestApproval(
    action: ApprovalAction,
    targetId: string,
    requestedBy: string,
    payload: Record<string, unknown>,
  ): ApprovalRequest {
    const workspaceId = this.workspaceId()
    const tier = tierFor(this.store.getState().settings.policy, action)
    const existing = this.store.getState().approvals.find(
      (candidate) =>
        candidate.workspaceId === workspaceId &&
        candidate.action === action &&
        candidate.targetId === targetId &&
        candidate.status === 'pending',
    )
    if (existing) return existing
    return this.store.createApproval(workspaceId, action, targetId, requestedBy, requestedBy, {
      ...payload,
      policyTier: tier,
    })
  }

  private performOrRequest(
    action: ApprovalAction,
    targetId: string,
    actorId: string,
    payload: Record<string, unknown>,
    perform: () => { detail: string; download?: DownloadPayload },
  ): ActionOutcome {
    const actor = this.actor(actorId)
    if (!canRequest(actor.role, action)) throw new PermissionError(`${actor.role} cannot request ${action}`)
    const tier = tierFor(this.store.getState().settings.policy, action)
    if (tier === 'auto') {
      const result = perform()
      return { status: 'executed', detail: result.detail, tier, download: result.download }
    }
    const request = this.requestApproval(action, targetId, actorId, payload)
    return {
      status: 'approval-required',
      detail: `Approval required (${tier}). Request ${request.id} is waiting.`,
      tier,
      request,
    }
  }

  requestItemAction(action: 'verify-item' | 'acknowledge-item', itemId: string, actorId: string): ActionOutcome {
    const item = this.item(itemId)
    const status: ItemStatus = action === 'verify-item' ? 'verified' : 'acknowledged'
    return this.performOrRequest(
      action,
      itemId,
      actorId,
      { itemId, previousStatus: item.status },
      () => {
        const updated = this.store.setItemStatus(item.workspaceId, itemId, status, actorId)
        return { detail: `"${updated.title}" marked ${status}` }
      },
    )
  }

  addRollbackNote(itemId: string, text: string, actorId: string): ActionOutcome {
    const item = this.item(itemId)
    const trimmed = text.trim()
    if (!trimmed) throw new ValidationError('Rollback note text cannot be empty')
    const key = idempotencyKey('rollback', itemId, newId('op'))
    return this.performOrRequest(
      'create-rollback-note',
      itemId,
      actorId,
      { itemId, text: trimmed, previousStatus: item.status, noteKey: key },
      () => {
        const note = this.store.createRollbackNote(
          item.workspaceId,
          { itemId, action: 'create-rollback-note', previousStatus: item.status, text: trimmed, idempotencyKey: key },
          actorId,
        )
        return { detail: `Rollback note recorded for "${item.title}" (${note.id})` }
      },
    )
  }

  revertItem(noteId: string, actorId: string): ActionOutcome {
    const note = this.store.getState().rollbackNotes.find((candidate) => candidate.id === noteId)
    if (!note) throw new NotFoundError(`Rollback note ${noteId} not found`)
    if (note.applied) throw new ValidationError('This rollback note has already been applied')
    const item = this.item(note.itemId)
    return this.performOrRequest(
      'revert-item',
      noteId,
      actorId,
      { noteId, itemId: note.itemId, previousStatus: note.previousStatus },
      () => {
        this.store.setItemStatus(note.workspaceId, note.itemId, note.previousStatus, actorId)
        this.store.markRollbackNoteApplied(note.workspaceId, noteId, actorId)
        return { detail: `"${item.title}" returned to ${note.previousStatus}` }
      },
    )
  }

  approve(requestId: string, approverId: string): { request: ApprovalRequest; satisfied: boolean } {
    const approver = this.actor(approverId)
    if (!canApprove(approver)) throw new PermissionError(`${approver.role} cannot approve actions`)
    const request = this.approval(requestId)
    if (request.status !== 'pending') throw new ValidationError('This approval is already resolved')
    if (request.requestedBy === approverId) throw new PermissionError('You cannot approve your own request')
    if (request.approvals.includes(approverId)) throw new ValidationError('You already approved this request')
    const needed = approvalsNeeded(tierForRequest(request, this.store.getState().settings.policy))
    const completed = new Set([...request.approvals, approverId]).size >= needed
    const resolved = this.store.resolveApproval(request.workspaceId, requestId, approverId, true, completed)
    return { request: resolved, satisfied: isSatisfied(resolved, this.store.getState().settings.policy) }
  }

  reject(requestId: string, approverId: string): ApprovalRequest {
    const approver = this.actor(approverId)
    if (!canApprove(approver)) throw new PermissionError(`${approver.role} cannot reject actions`)
    const request = this.approval(requestId)
    if (request.status !== 'pending') throw new ValidationError('This approval is already resolved')
    return this.store.resolveApproval(request.workspaceId, requestId, approverId, false)
  }

  executeApproval(requestId: string, actorId: string): ExecutionOutcome {
    const actor = this.actor(actorId)
    if (!canApprove(actor)) throw new PermissionError(`${actor.role} cannot execute approved actions`)
    const request = this.approval(requestId)
    if (request.status === 'executed') throw new ValidationError('This approval has already been executed')
    if (request.status === 'rejected') throw new ValidationError('This approval was rejected')
    if (!isSatisfied(request, this.store.getState().settings.policy)) {
      throw new ApprovalRequiredError(request.id)
    }
    const payload = request.payload ?? {}
    let detail = ''
    let download: DownloadPayload | undefined
    switch (request.action) {
      case 'verify-item':
      case 'acknowledge-item': {
        const status: ItemStatus = request.action === 'verify-item' ? 'verified' : 'acknowledged'
        const item = this.store.setItemStatus(request.workspaceId, request.targetId, status, actorId)
        detail = `"${item.title}" marked ${status}`
        break
      }
      case 'create-rollback-note': {
        const text = typeof payload.text === 'string' ? payload.text : ''
        const previousStatus = payload.previousStatus as ItemStatus | undefined
        const noteKey = typeof payload.noteKey === 'string' ? payload.noteKey : idempotencyKey('rollback', request.targetId)
        if (!text || !previousStatus) throw new ValidationError('Approved rollback note is incomplete')
        const note = this.store.createRollbackNote(
          request.workspaceId,
          { itemId: request.targetId, action: 'create-rollback-note', previousStatus, text, idempotencyKey: noteKey },
          actorId,
        )
        detail = `Rollback note recorded (${note.id})`
        break
      }
      case 'revert-item': {
        const noteId = typeof payload.noteId === 'string' ? payload.noteId : request.targetId
        const note = this.store.getState().rollbackNotes.find((candidate) => candidate.id === noteId)
        if (!note) throw new NotFoundError(`Rollback note ${noteId} not found`)
        this.store.setItemStatus(note.workspaceId, note.itemId, note.previousStatus, actorId)
        this.store.markRollbackNoteApplied(note.workspaceId, noteId, actorId)
        detail = `Item returned to ${note.previousStatus}`
        break
      }
      case 'export-bundle': {
        const format: EvidenceFormat = payload.format === 'markdown' ? 'markdown' : 'json'
        const exportData = this.buildEvidence(actorId, format)
        this.store.recordBundleExport(request.workspaceId, actorId, format)
        detail = `Evidence bundle exported as ${format}`
        download = exportData
        break
      }
    }
    this.store.markApprovalExecuted(request.workspaceId, request.id, actorId)
    return { ok: true, detail, download }
  }

  // ---- settings -----------------------------------------------------------

  setPolicyTier(action: ApprovalAction, tier: ApprovalTier, actorId: string): void {
    const workspaceId = this.workspaceId()
    if (this.actor(actorId).role !== 'admin') throw new PermissionError('Only an admin can change the approval policy')
    this.store.setPolicyTier(workspaceId, action, tier, actorId)
  }

  latestApprovalFor(action: ApprovalAction, targetId: string): ApprovalRequest | undefined {
    return latestApproval(this.store.getState().approvals, action, targetId)
  }

  rollbackNotes(): RollbackNote[] {
    const workspace = this.workspace()
    if (!workspace) return []
    return this.store.getState().rollbackNotes.filter((note) => note.workspaceId === workspace.id)
  }

  describeError(error: unknown): string {
    return messageOf(error)
  }
}
