import { describe, expect, it } from 'vitest'

import { tierForRequest } from '../src/core/approval'
import { PermissionError, ValidationError } from '../src/core/errors'
import { defaultProbe, fullDisk, makeService } from './support'

async function failingItem(context: ReturnType<typeof makeService>) {
  const result = await context.service.runChecks(context.operatorId)
  const item = result.created[0]
  if (!item) throw new Error('expected a failing check to create an item')
  return item
}

describe('approval tiers', () => {
  it('holds a review-tier action until one approver approves, then executes it', async () => {
    const context = makeService({ probe: defaultProbe({ disk: fullDisk }) })
    const item = await failingItem(context)

    const outcome = context.service.requestItemAction('verify-item', item.id, context.operatorId)
    expect(outcome.status).toBe('approval-required')
    expect(outcome.tier).toBe('review')
    expect(outcome.request?.requestedBy).toBe(context.operatorId)
    expect(context.service.item(item.id).status).toBe('open')

    expect(() => context.service.approve(outcome.request!.id, context.operatorId)).toThrow(PermissionError)

    const approved = context.service.approve(outcome.request!.id, context.reviewerId)
    expect(approved.satisfied).toBe(true)

    const executed = context.service.executeApproval(outcome.request!.id, context.reviewerId)
    expect(executed.ok).toBe(true)
    expect(context.service.item(item.id).status).toBe('verified')
  })

  it('blocks self-approval even for an admin', async () => {
    const context = makeService({ probe: defaultProbe({ disk: fullDisk }) })
    const item = await failingItem(context)
    const outcome = context.service.requestItemAction('verify-item', item.id, context.adminId)
    expect(outcome.status).toBe('approval-required')
    expect(() => context.service.approve(outcome.request!.id, context.adminId)).toThrow('cannot approve your own request')
  })

  it('requires two distinct approvers for a dual-tier action', async () => {
    const context = makeService({ probe: defaultProbe({ disk: fullDisk }) })
    const item = await failingItem(context)

    const outcome = context.service.addRollbackNote(item.id, 'Restore the previous service value.', context.adminId)
    expect(outcome.status).toBe('approval-required')
    expect(outcome.tier).toBe('dual')
    const requestId = outcome.request!.id

    const first = context.service.approve(requestId, context.reviewerId)
    expect(first.satisfied).toBe(false)
    expect(() => context.service.approve(requestId, context.reviewerId)).toThrow(ValidationError)
    expect(() => context.service.executeApproval(requestId, context.reviewerId)).toThrow('Approval is required')

    const second = context.service.approve(requestId, context.reviewer2Id)
    expect(second.satisfied).toBe(true)
    const executed = context.service.executeApproval(requestId, context.reviewer2Id)
    expect(executed.ok).toBe(true)
    expect(context.service.rollbackNotes()).toHaveLength(1)
    expect(context.service.rollbackNotes()[0].text).toContain('previous service value')
  })

  it('freezes the tier at request time so a later policy change cannot weaken it', async () => {
    const context = makeService({ probe: defaultProbe({ disk: fullDisk }) })
    const item = await failingItem(context)

    context.service.setPolicyTier('verify-item', 'review', context.adminId)
    const outcome = context.service.requestItemAction('verify-item', item.id, context.operatorId)
    expect(outcome.tier).toBe('review')

    context.service.setPolicyTier('verify-item', 'dual', context.adminId)
    const policy = context.service.store.getState().settings.policy
    expect(tierForRequest(outcome.request!, policy)).toBe('review')

    const approved = context.service.approve(outcome.request!.id, context.reviewerId)
    expect(approved.satisfied).toBe(true)
  })

  it('only lets an admin change the policy', () => {
    const context = makeService()
    expect(() => context.service.setPolicyTier('verify-item', 'auto', context.operatorId)).toThrow(PermissionError)
    expect(() => context.service.setPolicyTier('verify-item', 'auto', context.reviewerId)).toThrow(PermissionError)
    context.service.setPolicyTier('verify-item', 'auto', context.adminId)
    expect(context.service.store.getState().settings.policy.tiers['verify-item']).toBe('auto')
  })

  it('never executes a rejected request', async () => {
    const context = makeService({ probe: defaultProbe({ disk: fullDisk }) })
    const item = await failingItem(context)
    const outcome = context.service.requestItemAction('verify-item', item.id, context.operatorId)
    context.service.reject(outcome.request!.id, context.reviewerId)
    expect(() => context.service.executeApproval(outcome.request!.id, context.reviewerId)).toThrow('rejected')
    expect(context.service.item(item.id).status).toBe('open')
  })

  it('runs an auto-tier action immediately', async () => {
    const context = makeService({ probe: defaultProbe({ disk: fullDisk }) })
    const item = await failingItem(context)
    context.service.setPolicyTier('acknowledge-item', 'auto', context.adminId)
    const outcome = context.service.requestItemAction('acknowledge-item', item.id, context.operatorId)
    expect(outcome.status).toBe('executed')
    expect(outcome.request).toBeUndefined()
    expect(context.service.item(item.id).status).toBe('acknowledged')
  })
})
