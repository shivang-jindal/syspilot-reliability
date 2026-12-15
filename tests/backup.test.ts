import { describe, expect, it } from 'vitest'

import { backupToJson, createBackup, parseBackupJson, planRestore } from '../src/core/backup'
import { PermissionError } from '../src/core/errors'
import { emptyAppData, type BackupDocument } from '../src/core/types'
import { defaultProbe, fullDisk, makeService } from './support'

async function seededService() {
  const context = makeService({ probe: defaultProbe({ disk: fullDisk }) })
  const run = await context.service.runChecks(context.operatorId)
  const item = run.created[0]
  if (!item) throw new Error('expected a failing check to create an item')
  return { ...context, item }
}

describe('backup and restore validation', () => {
  it('creates a checksummed backup that plans cleanly against current data', async () => {
    const context = await seededService()
    const evidence = context.service.buildEvidence(context.adminId, 'json').bundle
    const document = createBackup({
      data: context.service.store.getState(),
      source: context.workspaceId,
      actor: context.service.actor(context.adminId),
      evidence,
      clock: () => 500,
    })
    expect(document.format).toBe('syspilot.reliability.backup')
    expect(document.exportedAt).toBe(500)

    const plan = planRestore(context.service.store.getState(), document)
    expect(plan.ok).toBe(true)
    expect(plan.checksumValid).toBe(true)
    expect(plan.replaces).toBeDefined()
    expect(plan.summary.find((row) => row.domain === 'items')).toMatchObject({ before: 1, after: 1 })
  })

  it('rejects a backup whose data was edited after export', async () => {
    const context = await seededService()
    const text = context.service.exportBackup(context.adminId).text
    const document = parseBackupJson(text) as BackupDocument
    document.data.items[0].status = 'verified'
    const plan = planRestore(context.service.store.getState(), document)
    expect(plan.ok).toBe(false)
    expect(plan.checksumValid).toBe(false)
    expect(plan.replaces).toBeUndefined()
    expect(plan.errors.join(' ')).toContain('checksum mismatch')
  })

  it('rejects malformed documents and unsupported schema versions', async () => {
    const context = await seededService()
    const current = context.service.store.getState()
    expect(planRestore(current, null).ok).toBe(false)
    expect(planRestore(current, { format: 'nope' }).ok).toBe(false)

    const document = createBackup({
      data: emptyAppData(),
      source: 'test',
      actor: context.service.actor(context.adminId),
      evidence: context.service.buildEvidence(context.adminId, 'json').bundle,
      clock: () => 1,
    })
    const wrongVersion = { ...document, schemaVersion: 999 }
    const plan = planRestore(current, wrongVersion)
    expect(plan.ok).toBe(false)
    expect(plan.errors.join(' ')).toContain('schemaVersion')
  })

  it('parses only valid JSON', () => {
    expect(parseBackupJson('{not json')).toBeNull()
    expect(parseBackupJson('{"a":1}')).toEqual({ a: 1 })
  })

  it('applies a valid restore and records it in the audit trail', async () => {
    const context = await seededService()
    const text = context.service.exportBackup(context.adminId).text
    context.service.store.setItemStatus(context.workspaceId, context.item.id, 'verified', context.adminId)

    const preview = context.service.restoreFromJson(text, context.adminId, false)
    expect(preview.ok).toBe(true)

    const applied = context.service.restoreFromJson(text, context.adminId, true)
    expect(applied.ok).toBe(true)
    expect(context.service.item(context.item.id).status).toBe('open')
    const audit = context.service.store.getState().audit
    expect(audit.at(-1)?.action).toBe('data.restored')
    expect(audit.at(-1)?.source).toBe('restore')
  })

  it('never lets a corrupted backup replace live data', async () => {
    const context = await seededService()
    const text = context.service.exportBackup(context.adminId).text
    const document = parseBackupJson(text) as BackupDocument
    document.data.items[0].status = 'verified'
    context.service.store.setItemStatus(context.workspaceId, context.item.id, 'acknowledged', context.adminId)

    const plan = context.service.restoreFromJson(JSON.stringify(document), context.adminId, true)
    expect(plan.ok).toBe(false)
    expect(context.service.item(context.item.id).status).toBe('acknowledged')
  })

  it('requires an admin to restore', async () => {
    const context = await seededService()
    const text = context.service.exportBackup(context.adminId).text
    expect(() => context.service.restoreFromJson(text, context.operatorId, false)).toThrow(PermissionError)
    expect(() => context.service.restoreFromJson(text, context.reviewerId, true)).toThrow(PermissionError)
  })

  it('serialises a backup as indented JSON', async () => {
    const context = await seededService()
    const text = context.service.exportBackup(context.adminId).text
    expect(text).toContain('\n  "format"')
    expect(() => JSON.parse(text)).not.toThrow()
    const document = JSON.parse(text) as BackupDocument
    expect(backupToJson(document)).toBe(text)
  })
})
