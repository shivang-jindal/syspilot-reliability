import { describe, expect, it } from 'vitest'

import { defaultProbe, fullDisk, makeService } from './support'
import { capabilitySpec } from '../src/core/capabilities'

describe('maintenance item de-duplication', () => {
  it('refreshes one active item for repeated failures and starts a new incident after verification', async () => {
    const context = makeService({ probe: defaultProbe({ disk: fullDisk }) })
    const workspaceId = context.workspaceId

    const first = await context.service.runChecks(context.operatorId)
    expect(first.created).toHaveLength(1)
    expect(first.created[0].dedupeKey).toBe('capability:disk-health')
    expect(first.created[0].capabilityId).toBe('disk-health')
    expect(context.service.store.getState().items).toHaveLength(1)

    const second = await context.service.runChecks(context.operatorId)
    expect(second.created).toHaveLength(0)
    expect(second.updated).toHaveLength(1)
    expect(context.service.store.getState().items).toHaveLength(1)

    const itemId = first.created[0].id
    context.service.store.setItemStatus(workspaceId, itemId, 'acknowledged', context.adminId)
    const third = await context.service.runChecks(context.operatorId)
    expect(third.updated).toHaveLength(1)
    expect(context.service.store.getState().items).toHaveLength(1)

    context.service.store.setItemStatus(workspaceId, itemId, 'verified', context.adminId)
    const fourth = await context.service.runChecks(context.operatorId)
    expect(fourth.created).toHaveLength(1)
    expect(fourth.created[0].id).not.toBe(itemId)
    expect(context.service.store.getState().items).toHaveLength(2)
  })

  it('creates no items when every check passes or is honestly unsupported', async () => {
    const context = makeService()
    const result = await context.service.runChecks(context.operatorId)
    expect(result.created).toHaveLength(0)
    expect(result.updated).toHaveLength(0)
    expect(context.service.store.getState().items).toHaveLength(0)
    expect(result.reports.map((report) => report.result)).toContain('unsupported')
    expect(result.reports.map((report) => report.result)).toContain('pass')
  })

  it('records every run as check records with capability and source', async () => {
    const context = makeService()
    await context.service.runChecks(context.operatorId)
    await context.service.runChecks(context.operatorId)
    const checks = context.service.store.getState().checks
    expect(checks).toHaveLength(10)
    expect(checks.every((check) => check.source === capabilitySpec(check.capabilityId).source)).toBe(true)
    expect(new Set(checks.map((check) => check.capabilityId)).size).toBe(5)
  })
})
