/**
 * Least-privilege approval policy.
 *
 * A request is created by a permitted role. Approvers must hold an approver
 * role and must be a different person from the requester. "dual" requires two
 * distinct approvers. The tier is frozen onto the request when it is created,
 * so a later settings change cannot weaken an in-flight control.
 */

import type { Actor, ApprovalAction, ApprovalPolicy, ApprovalRequest, ApprovalTier, Role } from './types'

export const APPROVER_ROLES: Role[] = ['reviewer', 'admin']

export const REQUEST_PERMISSIONS: Record<Role, ApprovalAction[]> = {
  operator: ['verify-item', 'acknowledge-item', 'export-bundle'],
  reviewer: ['verify-item', 'acknowledge-item', 'create-rollback-note', 'export-bundle'],
  admin: ['verify-item', 'acknowledge-item', 'create-rollback-note', 'revert-item', 'export-bundle'],
}

export function canRequest(role: Role, action: ApprovalAction): boolean {
  return REQUEST_PERMISSIONS[role].includes(action)
}

export function canApprove(actor: Actor): boolean {
  return APPROVER_ROLES.includes(actor.role)
}

export function tierFor(policy: ApprovalPolicy, action: ApprovalAction): ApprovalTier {
  return policy.tiers[action] ?? 'review'
}

export function approvalsNeeded(tier: ApprovalTier): number {
  return tier === 'dual' ? 2 : tier === 'review' ? 1 : 0
}

/** The tier captured when the request was made, not the current policy. */
export function tierForRequest(request: ApprovalRequest, policy: ApprovalPolicy): ApprovalTier {
  const captured = request.payload?.policyTier
  if (captured === 'auto' || captured === 'review' || captured === 'dual') return captured
  return tierFor(policy, request.action)
}

export function isSatisfied(request: ApprovalRequest, policy: ApprovalPolicy): boolean {
  if (request.status === 'rejected') return false
  const needed = approvalsNeeded(tierForRequest(request, policy))
  if (needed === 0) return true
  if (request.status === 'approved' || request.status === 'executed') return true
  return new Set(request.approvals).size >= needed
}

export function latestApproval(
  approvals: ApprovalRequest[],
  action: ApprovalAction,
  targetId: string,
): ApprovalRequest | undefined {
  return approvals
    .filter((request) => request.action === action && request.targetId === targetId)
    .sort((a, b) => b.createdAt - a.createdAt)[0]
}
