import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import {
  approvalsNeeded,
  canApprove,
  canRequest,
  isSatisfied,
  tierForRequest,
} from '../core/approval'
import { CAPABILITY_IDS, capabilitySpec } from '../core/capabilities'
import type { ActionOutcome, DownloadPayload, EvidenceFormat, RunChecksResult } from '../core/service'
import { ReliabilityService } from '../core/service'
import type {
  Actor,
  AppData,
  ApprovalAction,
  ApprovalRequest,
  ApprovalTier,
  CapabilityId,
  CapabilityReport,
  CheckRecord,
  MaintenanceItem,
  Role,
  RollbackNote,
} from '../core/types'
import { appService, ServiceProvider, useAppData, useService } from '../state/useReliability'

export interface AppProps {
  service?: ReliabilityService
}

export function App({ service }: AppProps = {}) {
  return (
    <ServiceProvider service={service ?? appService}>
      <Shell />
    </ServiceProvider>
  )
}

type Tab = 'overview' | 'checks' | 'findings' | 'approvals' | 'rollback' | 'audit' | 'evidence' | 'settings'
type NoticeKind = 'info' | 'success' | 'error'

interface Notice {
  kind: NoticeKind
  text: string
}

type Notify = (kind: NoticeKind, text: string) => void

const TABS: Array<{ id: Tab; label: string; icon: string }> = [
  { id: 'overview', label: 'Overview', icon: '◆' },
  { id: 'checks', label: 'Checks', icon: '✓' },
  { id: 'findings', label: 'Findings', icon: '!' },
  { id: 'approvals', label: 'Approvals', icon: '⇄' },
  { id: 'rollback', label: 'Rollback notes', icon: '↺' },
  { id: 'audit', label: 'Audit history', icon: '≡' },
  { id: 'evidence', label: 'Evidence', icon: '⤓' },
  { id: 'settings', label: 'Settings', icon: '⚙' },
]

const ACTIONS: ApprovalAction[] = [
  'verify-item',
  'acknowledge-item',
  'create-rollback-note',
  'revert-item',
  'export-bundle',
]

function formatTime(timestamp?: number): string {
  if (!timestamp) return 'never'
  return new Date(timestamp).toLocaleString()
}

function actionLabel(action: ApprovalAction): string {
  return action.replace(/-/g, ' ')
}

function capabilityName(id?: CapabilityId): string {
  return id ? capabilitySpec(id).name : 'General'
}

function limitationReason(report: CapabilityReport | CheckRecord): string | null {
  const metadata = report.metadata as { limitation?: { reason?: string } } | undefined
  return metadata?.limitation?.reason ?? null
}

function summarizeRun(result: RunChecksResult): string {
  const counts = { pass: 0, fail: 0, unsupported: 0, inconclusive: 0 }
  for (const report of result.reports) counts[report.result] += 1
  const items = result.created.length + result.updated.length
  return `Ran ${result.reports.length} check(s) on ${result.os}: ${counts.pass} pass, ${counts.fail} fail, ${counts.unsupported} unsupported, ${counts.inconclusive} inconclusive. ${result.created.length} new finding(s), ${result.updated.length} refreshed${items ? '.' : ''}`
}

function outcomeNotice(outcome: ActionOutcome): Notice {
  return {
    kind: outcome.status === 'approval-required' ? 'info' : 'success',
    text: outcome.detail,
  }
}

function triggerDownload(payload: DownloadPayload): boolean {
  if (typeof URL.createObjectURL !== 'function') return false
  const blob = new Blob([payload.text], { type: payload.mime })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = payload.filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  // Let the download start before the blob URL is released.
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  return true
}

// ---- shell -----------------------------------------------------------------

function Shell() {
  const service = useService()
  const data = useAppData()
  const [tab, setTab] = useState<Tab>('overview')
  const [actorId, setActorId] = useState('')
  const [notice, setNotice] = useState<Notice | null>(null)
  const [bootError, setBootError] = useState<string | null>(null)
  const [bootAttempt, setBootAttempt] = useState(0)

  const workspace = data.workspaces[0] ?? null
  const actors = workspace ? data.actors.filter((actor) => actor.workspaceId === workspace.id) : []
  const activeActor = actors.find((actor) => actor.id === actorId) ?? actors[0] ?? null
  const pending = service.pendingApprovals().length

  useEffect(() => {
    if (workspace) return
    try {
      service.ensureWorkspace()
      setBootError(null)
    } catch (error) {
      setBootError(service.describeError(error))
    }
  }, [workspace, service, bootAttempt])

  const notify: Notify = (kind, text) => setNotice({ kind, text })

  if (!workspace) {
    return (
      <div className="boot">
        <div className="boot-card">
          <h1>SysPilot Reliability</h1>
          {bootError ? (
            <>
              <p>The local workspace could not be prepared.</p>
              <p className="boot-error">{bootError}</p>
              <button
                type="button"
                className="button"
                onClick={() => {
                  setBootError(null)
                  setBootAttempt((attempt) => attempt + 1)
                }}
              >
                Retry
              </button>
            </>
          ) : (
            <p>Preparing the local workspace...</p>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">SP</span>
          <div>
            <h1>SysPilot Reliability</h1>
            <p>Local-first maintenance and evidence</p>
          </div>
        </div>
        <div className="topbar-controls">
          <span className={`chip runtime-${service.probe.kind}`}>{service.probe.kind} runtime</span>
          <label className="inline-field">
            <span>Acting as</span>
            <select
              aria-label="Acting as"
              value={activeActor?.id ?? ''}
              onChange={(event) => setActorId(event.target.value)}
            >
              {actors.map((actor) => (
                <option key={actor.id} value={actor.id}>
                  {actor.name} ({actor.role})
                </option>
              ))}
            </select>
          </label>
          <span className={`chip ${pending > 0 ? 'chip-warn' : 'chip-ok'}`}>{pending} pending approval(s)</span>
        </div>
      </header>

      <div className="layout">
        <nav className="sidebar" aria-label="Sections">
          <div className="workspace-chip">
            <span className="workspace-label">Workspace</span>
            <strong>{workspace.name}</strong>
            <span className="workspace-meta">{actors.length} actors</span>
          </div>
          {TABS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className={`nav-item ${tab === entry.id ? 'active' : ''}`}
              aria-current={tab === entry.id ? 'page' : undefined}
              onClick={() => setTab(entry.id)}
            >
              <span className="nav-icon" aria-hidden="true">
                {entry.icon}
              </span>
              {entry.label}
              {entry.id === 'approvals' && pending > 0 ? <span className="nav-count">{pending}</span> : null}
            </button>
          ))}
          <div className="sidebar-foot">
            <p>Read-only probes. No shell. Every result is labelled with its capability, timestamp and source.</p>
          </div>
        </nav>

        <main className="main">
          {notice ? (
            <div className={`notice notice-${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
              <span>{notice.text}</span>
              <button type="button" className="notice-close" onClick={() => setNotice(null)} aria-label="Dismiss notice">
                ×
              </button>
            </div>
          ) : null}
          {tab === 'overview' ? (
            <OverviewTab service={service} data={data} actor={activeActor} notify={notify} onNavigate={setTab} />
          ) : null}
          {tab === 'checks' ? <ChecksTab service={service} actor={activeActor} notify={notify} /> : null}
          {tab === 'findings' ? <FindingsTab service={service} actor={activeActor} notify={notify} /> : null}
          {tab === 'approvals' ? <ApprovalsTab service={service} data={data} actor={activeActor} notify={notify} /> : null}
          {tab === 'rollback' ? <RollbackTab service={service} actor={activeActor} notify={notify} /> : null}
          {tab === 'audit' ? <AuditTab service={service} /> : null}
          {tab === 'evidence' ? <EvidenceTab service={service} actor={activeActor} notify={notify} /> : null}
          {tab === 'settings' ? <SettingsTab service={service} actor={activeActor} notify={notify} /> : null}
          <footer className="footer">
            SysPilot Reliability 0.1.0 · local-first · capabilities are reported honestly per operating system
          </footer>
        </main>
      </div>
    </div>
  )
}

// ---- shared bits -----------------------------------------------------------

function SupportBadge({ level }: { level: string }) {
  return <span className={`badge support-${level}`}>{level}</span>
}

function ResultBadge({ result }: { result: string }) {
  return <span className={`badge result-${result}`}>{result}</span>
}

function StatusBadge({ status }: { status: string }) {
  return <span className={`badge status-${status}`}>{status}</span>
}

function TierBadge({ tier }: { tier: ApprovalTier }) {
  return <span className={`badge tier-${tier}`}>{tier}</span>
}

function EmptyState({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      <p>{detail}</p>
    </div>
  )
}

function SectionHeader({ title, subtitle, actions }: { title: string; subtitle: string; actions?: ReactNode }) {
  return (
    <div className="section-header">
      <div>
        <h2>{title}</h2>
        <p>{subtitle}</p>
      </div>
      {actions ? <div className="section-actions">{actions}</div> : null}
    </div>
  )
}

// ---- overview --------------------------------------------------------------

function OverviewTab({
  service,
  data,
  actor,
  notify,
  onNavigate,
}: {
  service: ReliabilityService
  data: AppData
  actor: Actor | null
  notify: Notify
  onNavigate: (tab: Tab) => void
}) {
  const [running, setRunning] = useState(false)
  const workspace = data.workspaces[0]
  const items = data.items.filter((item) => item.workspaceId === workspace?.id)
  const checks = data.checks.filter((check) => check.workspaceId === workspace?.id)
  const openItems = items.filter((item) => item.status !== 'verified')
  const pending = service.pendingApprovals()
  const os = service.osHint()
  const recentAudit = [...data.audit].sort((a, b) => b.seq - a.seq).slice(0, 6)

  async function runAll() {
    if (!actor) return
    setRunning(true)
    try {
      const result = await service.runChecks(actor.id)
      notify('success', summarizeRun(result))
    } catch (error) {
      notify('error', service.describeError(error))
    } finally {
      setRunning(false)
    }
  }

  return (
    <section className="tab">
      <SectionHeader
        title="Overview"
        subtitle="What this device looks like, what was checked, and what still needs a human."
        actions={
          <button type="button" className="button primary" onClick={runAll} disabled={running || !actor}>
            {running ? 'Running checks...' : 'Run all checks'}
          </button>
        }
      />

      <div className="stat-grid">
        <button type="button" className="stat" onClick={() => onNavigate('findings')}>
          <span className="stat-label">Open findings</span>
          <strong>{openItems.length}</strong>
          <span className="stat-hint">{items.length} total maintenance item(s)</span>
        </button>
        <button type="button" className="stat" onClick={() => onNavigate('approvals')}>
          <span className="stat-label">Pending approvals</span>
          <strong>{pending.length}</strong>
          <span className="stat-hint">No self-approval, dual control where configured</span>
        </button>
        <button type="button" className="stat" onClick={() => onNavigate('checks')}>
          <span className="stat-label">Recorded checks</span>
          <strong>{checks.length}</strong>
          <span className="stat-hint">Every result keeps its capability and source</span>
        </button>
        <button type="button" className="stat" onClick={() => onNavigate('evidence')}>
          <span className="stat-label">Evidence exports</span>
          <strong>{data.session.bundleExports}</strong>
          <span className="stat-hint">Last: {formatTime(data.session.lastBundleAt)}</span>
        </button>
      </div>

      <div className="two-col">
        <div className="panel">
          <div className="panel-head">
            <h3>Capability matrix</h3>
            <span className="muted">current OS: {os}</span>
          </div>
          <table className="table">
            <thead>
              <tr>
                <th>Capability</th>
                <th>Support</th>
                <th>Last result</th>
              </tr>
            </thead>
            <tbody>
              {CAPABILITY_IDS.map((id) => {
                const spec = capabilitySpec(id)
                const check = service.lastCheck(id)
                return (
                  <tr key={id}>
                    <td>
                      <strong>{spec.name}</strong>
                      <div className="cell-detail">{spec.description}</div>
                    </td>
                    <td>
                      <SupportBadge level={spec.osSupport[os]} />
                    </td>
                    <td>{check ? <ResultBadge result={check.result} /> : <span className="muted">not run</span>}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <div className="panel-foot">
            <button type="button" className="button ghost" onClick={() => onNavigate('checks')}>
              Open checks
            </button>
          </div>
        </div>

        <div className="stack">
          <div className="panel">
            <div className="panel-head">
              <h3>Runtime</h3>
            </div>
            <dl className="kv">
              <dt>Probe</dt>
              <dd>{service.probe.kind}</dd>
              <dt>Persistence</dt>
              <dd>{service.store.persistence.label}</dd>
              <dt>OS hint</dt>
              <dd>{os}</dd>
              <dt>Acting actor</dt>
              <dd>{actor ? `${actor.name} (${actor.role})` : 'none'}</dd>
            </dl>
            <p className="muted small">
              OS facts come from the desktop bridge when present. A browser only exposes navigator signals, so the
              matrix marks those capabilities partial or unsupported rather than guessing.
            </p>
          </div>

          <div className="panel">
            <div className="panel-head">
              <h3>Recent audit</h3>
              <span className="muted">append-only</span>
            </div>
            {recentAudit.length === 0 ? (
              <EmptyState title="No audit entries yet" detail="Every mutation writes one entry with before/after snapshots." />
            ) : (
              <ul className="audit-list">
                {recentAudit.map((entry) => (
                  <li key={entry.seq}>
                    <span className="audit-seq">#{entry.seq}</span>
                    <div>
                      <strong>{entry.action}</strong>
                      <div className="cell-detail">{entry.detail}</div>
                      <div className="muted small">
                        {formatTime(entry.at)} · {entry.source} · {entry.targetType}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <div className="panel-foot">
              <button type="button" className="button ghost" onClick={() => onNavigate('audit')}>
                Full history
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

// ---- checks ----------------------------------------------------------------

function ChecksTab({ service, actor, notify }: { service: ReliabilityService; actor: Actor | null; notify: Notify }) {
  const [running, setRunning] = useState<CapabilityId | 'all' | null>(null)
  const os = service.osHint()

  async function run(ids?: CapabilityId[]) {
    if (!actor) return
    setRunning(ids?.length === 1 ? ids[0] : 'all')
    try {
      const result = await service.runChecks(actor.id, ids)
      notify('success', summarizeRun(result))
    } catch (error) {
      notify('error', service.describeError(error))
    } finally {
      setRunning(null)
    }
  }

  return (
    <section className="tab">
      <SectionHeader
        title="Checks"
        subtitle="Read-only probes. Unsupported or inconclusive results stay visible instead of being upgraded to success."
        actions={
          <button type="button" className="button primary" onClick={() => run()} disabled={running !== null || !actor}>
            {running === 'all' ? 'Running...' : 'Run all checks'}
          </button>
        }
      />

      <div className="panel">
        <table className="table">
          <thead>
            <tr>
              <th>Capability</th>
              <th>Support on {os}</th>
              <th>Last observation</th>
              <th>Detail</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {CAPABILITY_IDS.map((id) => {
              const spec = capabilitySpec(id)
              const check = service.lastCheck(id)
              const limitation = check ? limitationReason(check) : null
              return (
                <tr key={id}>
                  <td>
                    <strong>{spec.name}</strong>
                    <div className="cell-detail">{spec.description}</div>
                    <div className="muted small">
                      {spec.safetyLevel} · {spec.requiresAdmin ? 'admin' : 'no admin'} · {spec.command}
                    </div>
                  </td>
                  <td>
                    <SupportBadge level={spec.osSupport[os]} />
                  </td>
                  <td>
                    {check ? (
                      <>
                        <ResultBadge result={check.result} />
                        <div className="muted small">{formatTime(check.at)}</div>
                      </>
                    ) : (
                      <span className="muted">not run</span>
                    )}
                  </td>
                  <td className="detail-cell">
                    {check ? check.detail : <span className="muted">Run this capability to see an honest result.</span>}
                    {limitation ? <div className="limitation">Limitation: {limitation}</div> : null}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="button small"
                      onClick={() => run([id])}
                      disabled={running !== null || !actor}
                    >
                      {running === id ? 'Running...' : 'Run'}
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <div className="panel muted-panel">
        <strong>Why some rows are partial or unsupported</strong>
        <p>
          Support is declared per operating system. In a browser, the app cannot see disks or network interfaces; in
          the desktop build those facts come from a narrow read-only bridge (node:os and fs.statfsSync). Update checking
          requires signed metadata this build does not ship, so it is always reported unsupported - never faked.
        </p>
      </div>
    </section>
  )
}

// ---- findings --------------------------------------------------------------

function FindingsTab({ service, actor, notify }: { service: ReliabilityService; actor: Actor | null; notify: Notify }) {
  const data = useAppData()
  const [filter, setFilter] = useState<'all' | 'open' | 'acknowledged' | 'verified'>('all')
  const workspace = data.workspaces[0]
  const items = data.items
    .filter((item) => item.workspaceId === workspace?.id)
    .filter((item) => filter === 'all' || item.status === filter)
    .sort((a, b) => b.updatedAt - a.updatedAt)

  function act(action: 'verify-item' | 'acknowledge-item', item: MaintenanceItem) {
    if (!actor) return
    try {
      const outcome = service.requestItemAction(action, item.id, actor.id)
      const message = outcomeNotice(outcome)
      notify(message.kind, message.text)
    } catch (error) {
      notify('error', service.describeError(error))
    }
  }

  return (
    <section className="tab">
      <SectionHeader
        title="Findings"
        subtitle="Maintenance items created from failed checks. Duplicate failures refresh one item; a verified item closes the incident."
        actions={
          <label className="inline-field">
            <span>Status</span>
            <select value={filter} onChange={(event) => setFilter(event.target.value as typeof filter)}>
              <option value="all">all</option>
              <option value="open">open</option>
              <option value="acknowledged">acknowledged</option>
              <option value="verified">verified</option>
            </select>
          </label>
        }
      />

      {items.length === 0 ? (
        <EmptyState
          title="No findings"
          detail="Run the checks. Only a failed check creates a maintenance item - unsupported and inconclusive results do not pretend to be failures."
        />
      ) : (
        <div className="card-list">
          {items.map((item) => (
            <article className="card" key={item.id}>
              <div className="card-head">
                <div>
                  <h3>{item.title}</h3>
                  <div className="muted small">
                    {capabilityName(item.capabilityId)} · created {formatTime(item.createdAt)} · updated{' '}
                    {formatTime(item.updatedAt)}
                  </div>
                </div>
                <StatusBadge status={item.status} />
              </div>
              <p>{item.detail}</p>
              <div className="card-meta">
                <span className="muted small">source: {item.source}</span>
                {item.dedupeKey ? <span className="muted small">dedupe: {item.dedupeKey}</span> : null}
                {item.acknowledgedAt ? <span className="muted small">acknowledged {formatTime(item.acknowledgedAt)}</span> : null}
                {item.verifiedAt ? <span className="muted small">verified {formatTime(item.verifiedAt)}</span> : null}
              </div>
              <div className="card-actions">
                <button
                  type="button"
                  className="button small"
                  onClick={() => act('acknowledge-item', item)}
                  disabled={!actor || item.status !== 'open'}
                  title={item.status !== 'open' ? 'Only an open item can be acknowledged' : undefined}
                >
                  Acknowledge
                </button>
                <button
                  type="button"
                  className="button small primary"
                  onClick={() => act('verify-item', item)}
                  disabled={!actor || item.status === 'verified'}
                  title={item.status === 'verified' ? 'This item is already verified' : undefined}
                >
                  Verify
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  )
}

// ---- approvals -------------------------------------------------------------

function ApprovalsTab({
  service,
  data,
  actor,
  notify,
}: {
  service: ReliabilityService
  data: AppData
  actor: Actor | null
  notify: Notify
}) {
  const workspace = data.workspaces[0]
  const requests = data.approvals
    .filter((request) => request.workspaceId === workspace?.id)
    .sort((a, b) => b.createdAt - a.createdAt)

  function approve(request: ApprovalRequest) {
    if (!actor) return
    try {
      const result = service.approve(request.id, actor.id)
      notify('success', result.satisfied ? 'Approval satisfied. It can now be executed.' : 'Approval recorded. One more approver is required.')
    } catch (error) {
      notify('error', service.describeError(error))
    }
  }

  function reject(request: ApprovalRequest) {
    if (!actor) return
    try {
      service.reject(request.id, actor.id)
      notify('success', 'Request rejected.')
    } catch (error) {
      notify('error', service.describeError(error))
    }
  }

  function execute(request: ApprovalRequest) {
    if (!actor) return
    try {
      const outcome = service.executeApproval(request.id, actor.id)
      if (outcome.download) {
        const downloaded = triggerDownload(outcome.download)
        notify(downloaded ? 'success' : 'error', downloaded ? `${outcome.detail} Download started.` : `${outcome.detail} Download is not available in this runtime.`)
      } else {
        notify('success', outcome.detail)
      }
    } catch (error) {
      notify('error', service.describeError(error))
    }
  }

  return (
    <section className="tab">
      <SectionHeader
        title="Approvals"
        subtitle="The tier is frozen when a request is made. A requester can never approve their own request; dual requires two distinct approvers."
      />

      {requests.length === 0 ? (
        <EmptyState title="No approval requests" detail="Verify, acknowledge, rollback and export actions create requests when policy requires review." />
      ) : (
        <div className="card-list">
          {requests.map((request) => {
            const tier = tierForRequest(request, data.settings.policy)
            const needed = approvalsNeeded(tier)
            const satisfied = isSatisfied(request, data.settings.policy)
            const requester = data.actors.find((candidate) => candidate.id === request.requestedBy)
            const self = actor?.id === request.requestedBy
            const alreadyApproved = actor ? request.approvals.includes(actor.id) : false
            const canApproveNow =
              Boolean(actor) && canApprove(actor as Actor) && request.status === 'pending' && !self && !alreadyApproved
            const canExecute =
              Boolean(actor) && canApprove(actor as Actor) && satisfied && request.status !== 'rejected' && request.status !== 'executed'
            const targetItem = data.items.find((item) => item.id === request.targetId)
            return (
              <article className="card" key={request.id}>
                <div className="card-head">
                  <div>
                    <h3>{actionLabel(request.action)}</h3>
                    <div className="muted small">
                      requested by {requester?.name ?? request.requestedBy} · {formatTime(request.createdAt)} · target{' '}
                      {targetItem ? targetItem.title : request.targetId}
                    </div>
                  </div>
                  <div className="badge-row">
                    <TierBadge tier={tier} />
                    <StatusBadge status={request.status} />
                  </div>
                </div>
                <div className="card-meta">
                  <span className="muted small">
                    approvals {new Set(request.approvals).size}/{needed}
                  </span>
                  {request.resolvedAt ? <span className="muted small">resolved {formatTime(request.resolvedAt)}</span> : null}
                  {request.executedAt ? <span className="muted small">executed {formatTime(request.executedAt)}</span> : null}
                  {self ? <span className="muted small">you requested this - self-approval is blocked</span> : null}
                </div>
                <div className="card-actions">
                  <button
                    type="button"
                    className="button small"
                    onClick={() => approve(request)}
                    disabled={!canApproveNow}
                    title={
                      self
                        ? 'You cannot approve your own request'
                        : alreadyApproved
                          ? 'You already approved this request'
                          : request.status !== 'pending'
                            ? 'This request is already resolved'
                            : !actor || !canApprove(actor)
                              ? 'Only a reviewer or admin can approve'
                              : undefined
                    }
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    className="button small"
                    onClick={() => reject(request)}
                    disabled={!canApproveNow}
                    title={!canApproveNow ? 'Only an eligible approver can reject a pending request' : undefined}
                  >
                    Reject
                  </button>
                  <button
                    type="button"
                    className="button small primary"
                    onClick={() => execute(request)}
                    disabled={!canExecute}
                    title={
                      !satisfied
                        ? 'More approvals are required'
                        : request.status === 'executed'
                          ? 'Already executed'
                          : request.status === 'rejected'
                            ? 'Rejected requests cannot be executed'
                            : !actor || !canApprove(actor)
                              ? 'Only a reviewer or admin can execute'
                              : undefined
                    }
                  >
                    Execute
                  </button>
                </div>
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}

// ---- rollback --------------------------------------------------------------

function RollbackTab({ service, actor, notify }: { service: ReliabilityService; actor: Actor | null; notify: Notify }) {
  const data = useAppData()
  const workspace = data.workspaces[0]
  const notes = data.rollbackNotes
    .filter((note) => note.workspaceId === workspace?.id)
    .sort((a, b) => b.createdAt - a.createdAt)
  const items = data.items.filter((item) => item.workspaceId === workspace?.id && item.status !== 'verified')
  const [itemId, setItemId] = useState('')
  const [text, setText] = useState('')

  function submit() {
    if (!actor || !itemId) return
    try {
      const outcome = service.addRollbackNote(itemId, text, actor.id)
      const message = outcomeNotice(outcome)
      notify(message.kind, message.text)
      if (outcome.status === 'executed') setText('')
    } catch (error) {
      notify('error', service.describeError(error))
    }
  }

  function revert(note: RollbackNote) {
    if (!actor) return
    try {
      const outcome = service.revertItem(note.id, actor.id)
      const message = outcomeNotice(outcome)
      notify(message.kind, message.text)
    } catch (error) {
      notify('error', service.describeError(error))
    }
  }

  return (
    <section className="tab">
      <SectionHeader
        title="Rollback notes"
        subtitle="A note records how to undo a change before it is applied. Creating one and reverting an item are approval-gated by default (dual)."
      />

      <div className="panel">
        <h3>Record a rollback note</h3>
        <div className="form-row">
          <label className="field">
            <span>Maintenance item</span>
            <select value={itemId} onChange={(event) => setItemId(event.target.value)}>
              <option value="">Select an item...</option>
              {items.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title} ({item.status})
                </option>
              ))}
            </select>
          </label>
          <label className="field grow">
            <span>What would undo this change?</span>
            <textarea
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder="Example: restore the previous service setting and re-run the disk check."
              rows={3}
            />
          </label>
        </div>
        <button type="button" className="button primary" onClick={submit} disabled={!actor || !itemId || !text.trim()}>
          Request rollback note
        </button>
      </div>

      {notes.length === 0 ? (
        <EmptyState title="No rollback notes" detail="Notes appear here once they are recorded (directly under an auto tier or after approval)." />
      ) : (
        <div className="card-list">
          {notes.map((note) => {
            const item = data.items.find((candidate) => candidate.id === note.itemId)
            return (
              <article className="card" key={note.id}>
                <div className="card-head">
                  <div>
                    <h3>{item?.title ?? note.itemId}</h3>
                    <div className="muted small">
                      {actionLabel(note.action)} · previous status {note.previousStatus} · {formatTime(note.createdAt)}
                    </div>
                  </div>
                  <StatusBadge status={note.applied ? 'applied' : 'pending'} />
                </div>
                <p>{note.text}</p>
                <div className="card-meta">
                  <span className="muted small">key: {note.idempotencyKey}</span>
                </div>
                <div className="card-actions">
                  <button
                    type="button"
                    className="button small"
                    onClick={() => revert(note)}
                    disabled={!actor || note.applied}
                    title={note.applied ? 'This note was already applied' : undefined}
                  >
                    Revert item
                  </button>
                </div>
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}

// ---- audit -----------------------------------------------------------------

function AuditTab({ service }: { service: ReliabilityService }) {
  const data = useAppData()
  const [query, setQuery] = useState('')
  const [source, setSource] = useState('all')
  const entries = [...data.audit]
    .sort((a, b) => b.seq - a.seq)
    .filter((entry) => (source === 'all' ? true : entry.source === source))
    .filter((entry) =>
      query
        ? `${entry.action} ${entry.detail} ${entry.targetType} ${entry.targetId}`.toLowerCase().includes(query.toLowerCase())
        : true,
    )

  return (
    <section className="tab">
      <SectionHeader
        title="Audit history"
        subtitle="Append-only. Entries are never edited or deleted; every mutation carries before/after snapshots."
        actions={
          <div className="filter-row">
            <input
              type="search"
              aria-label="Filter audit"
              placeholder="Filter..."
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <select aria-label="Audit source" value={source} onChange={(event) => setSource(event.target.value)}>
              <option value="all">all sources</option>
              <option value="local">local</option>
              <option value="runtime">runtime</option>
              <option value="restore">restore</option>
              <option value="system">system</option>
            </select>
          </div>
        }
      />
      <div className="panel">
        {entries.length === 0 ? (
          <EmptyState title="No audit entries" detail="Actions in this workspace will appear here." />
        ) : (
          <table className="table compact">
            <thead>
              <tr>
                <th>Seq</th>
                <th>At</th>
                <th>Action</th>
                <th>Target</th>
                <th>Source</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.seq}>
                  <td className="mono">#{entry.seq}</td>
                  <td className="nowrap">{formatTime(entry.at)}</td>
                  <td>{entry.action}</td>
                  <td className="mono">
                    {entry.targetType}:{entry.targetId.slice(0, 16)}
                  </td>
                  <td>{entry.source}</td>
                  <td className="detail-cell">{entry.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <p className="muted small">{service.store.getState().audit.length} total entries in this local store.</p>
    </section>
  )
}

// ---- evidence --------------------------------------------------------------

function EvidenceTab({ service, actor, notify }: { service: ReliabilityService; actor: Actor | null; notify: Notify }) {
  const data = useAppData()
  const [format, setFormat] = useState<EvidenceFormat>('json')
  const preview = useMemo(
    () => (actor ? service.buildEvidence(actor.id, format) : null),
    // Rebuild when the store changes, the actor changes or the format changes.
    [service, actor, format, data],
  )

  function exportBundle() {
    if (!actor) return
    try {
      const outcome = service.exportEvidence(actor.id, format)
      if (outcome.download) {
        const downloaded = triggerDownload(outcome.download)
        notify(downloaded ? 'success' : 'error', downloaded ? `${outcome.detail} Download started.` : `${outcome.detail} Download is not available in this runtime.`)
      } else {
        const message = outcomeNotice(outcome)
        notify(message.kind, message.text)
      }
    } catch (error) {
      notify('error', service.describeError(error))
    }
  }

  return (
    <section className="tab">
      <SectionHeader
        title="Evidence"
        subtitle="A portable record of the capability matrix, checks and limitations for support or a customer file."
        actions={
          <div className="filter-row">
            <select aria-label="Evidence format" value={format} onChange={(event) => setFormat(event.target.value as EvidenceFormat)}>
              <option value="json">JSON</option>
              <option value="markdown">Markdown</option>
            </select>
            <button type="button" className="button primary" onClick={exportBundle} disabled={!actor}>
              Export evidence
            </button>
          </div>
        }
      />

      {preview ? (
        <>
          <div className="stat-grid">
            <div className="stat static">
              <span className="stat-label">Capabilities</span>
              <strong>{preview.bundle.capabilityMatrix.length}</strong>
              <span className="stat-hint">with per-OS support and last result</span>
            </div>
            <div className="stat static">
              <span className="stat-label">Checks</span>
              <strong>{preview.bundle.checks.length}</strong>
              <span className="stat-hint">recorded in this workspace</span>
            </div>
            <div className="stat static">
              <span className="stat-label">Limitations</span>
              <strong>{preview.bundle.limitations.length}</strong>
              <span className="stat-hint">honest gaps, not hidden</span>
            </div>
            <div className="stat static">
              <span className="stat-label">Exports</span>
              <strong>{data.session.bundleExports}</strong>
              <span className="stat-hint">last {formatTime(data.session.lastBundleAt)}</span>
            </div>
          </div>

          {preview.bundle.limitations.length > 0 ? (
            <div className="panel">
              <h3>Limitations in this bundle</h3>
              <ul className="plain-list">
                {preview.bundle.limitations.map((limitation) => (
                  <li key={limitation}>{limitation}</li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="panel">
            <div className="panel-head">
              <h3>Preview ({format})</h3>
              <span className="muted">{preview.filename}</span>
            </div>
            <pre className="evidence-preview" aria-label="Evidence preview">
              {preview.text}
            </pre>
          </div>
        </>
      ) : (
        <EmptyState title="No actor selected" detail="Select an actor to build an evidence bundle." />
      )}
    </section>
  )
}

// ---- settings --------------------------------------------------------------

function SettingsTab({ service, actor, notify }: { service: ReliabilityService; actor: Actor | null; notify: Notify }) {
  const data = useAppData()
  const workspace = data.workspaces[0]
  const actors = workspace ? data.actors.filter((candidate) => candidate.workspaceId === workspace.id) : []
  const isAdmin = actor?.role === 'admin'
  const [workspaceName, setWorkspaceName] = useState(workspace?.name ?? '')
  const [newActorName, setNewActorName] = useState('')
  const [newActorRole, setNewActorRole] = useState<Role>('reviewer')
  const [importText, setImportText] = useState('')
  const [restorePlan, setRestorePlan] = useState<ReturnType<ReliabilityService['restoreFromJson']> | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setWorkspaceName(workspace?.name ?? '')
  }, [workspace?.name])

  function saveWorkspaceName() {
    if (!actor) return
    try {
      service.renameWorkspace(workspaceName, actor.id)
      notify('success', 'Workspace renamed.')
    } catch (error) {
      notify('error', service.describeError(error))
    }
  }

  function addActor() {
    if (!actor) return
    try {
      service.addActor(newActorName, newActorRole, actor.id)
      notify('success', `Added ${newActorRole} "${newActorName}".`)
      setNewActorName('')
    } catch (error) {
      notify('error', service.describeError(error))
    }
  }

  function saveTier(action: ApprovalAction, tier: ApprovalTier) {
    if (!actor) return
    try {
      service.setPolicyTier(action, tier, actor.id)
      notify('success', `${actionLabel(action)} now requires ${tier}.`)
    } catch (error) {
      notify('error', service.describeError(error))
    }
  }

  function exportBackup() {
    if (!actor) return
    try {
      const backup = service.exportBackup(actor.id)
      const downloaded = triggerDownload({ ...backup, mime: 'application/json' })
      notify(downloaded ? 'success' : 'error', downloaded ? 'Backup download started.' : 'Download is not available in this runtime.')
    } catch (error) {
      notify('error', service.describeError(error))
    }
  }

  async function readBackupFile(file: File | undefined) {
    if (!file || !actor) return
    try {
      const text = await file.text()
      setImportText(text)
      setRestorePlan(service.restoreFromJson(text, actor.id, false))
    } catch (error) {
      notify('error', service.describeError(error))
    }
  }

  function applyRestore() {
    if (!actor || !importText) return
    try {
      const plan = service.restoreFromJson(importText, actor.id, true)
      setRestorePlan(plan)
      notify(plan.ok ? 'success' : 'error', plan.ok ? 'Backup restored into the local store.' : `Restore blocked: ${plan.errors[0] ?? 'invalid backup'}`)
    } catch (error) {
      notify('error', service.describeError(error))
    }
  }

  return (
    <section className="tab">
      <SectionHeader title="Settings" subtitle="Actors, approval policy and data management. Admin-only controls explain why they are disabled." />

      <div className="two-col">
        <div className="stack">
          <div className="panel">
            <h3>Workspace</h3>
            <label className="field">
              <span>Name</span>
              <input value={workspaceName} onChange={(event) => setWorkspaceName(event.target.value)} />
            </label>
            <button type="button" className="button" onClick={saveWorkspaceName} disabled={!isAdmin || !workspaceName.trim()} title={!isAdmin ? 'Only an admin can rename the workspace' : undefined}>
              Save name
            </button>
          </div>

          <div className="panel">
            <h3>Actors</h3>
            <ul className="actor-list">
              {actors.map((candidate) => (
                <li key={candidate.id}>
                  <span>{candidate.name}</span>
                  <span className={`badge role-${candidate.role}`}>{candidate.role}</span>
                </li>
              ))}
            </ul>
            <div className="form-row">
              <label className="field grow">
                <span>New actor name</span>
                <input value={newActorName} onChange={(event) => setNewActorName(event.target.value)} placeholder="e.g. Sam" />
              </label>
              <label className="field">
                <span>Role</span>
                <select value={newActorRole} onChange={(event) => setNewActorRole(event.target.value as Role)}>
                  <option value="operator">operator</option>
                  <option value="reviewer">reviewer</option>
                  <option value="admin">admin</option>
                </select>
              </label>
            </div>
            <button type="button" className="button" onClick={addActor} disabled={!isAdmin || !newActorName.trim()} title={!isAdmin ? 'Only an admin can add actors' : undefined}>
              Add actor
            </button>
          </div>
        </div>

        <div className="stack">
          <div className="panel">
            <h3>Approval policy</h3>
            <p className="muted small">Existing requests keep the tier frozen at request time.</p>
            <table className="table compact">
              <thead>
                <tr>
                  <th>Action</th>
                  <th>Tier</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {ACTIONS.map((action) => (
                  <PolicyRow
                    key={action}
                    action={action}
                    current={data.settings.policy.tiers[action]}
                    disabled={!isAdmin}
                    onSave={saveTier}
                  />
                ))}
              </tbody>
            </table>
          </div>

          <div className="panel">
            <h3>Data</h3>
            <p className="muted small">
              Storage: {service.store.persistence.label}. Backups are validated (schema + checksum) before a restore can
              replace anything.
            </p>
            <div className="button-row">
              <button type="button" className="button" onClick={exportBackup} disabled={!actor}>
                Export backup
              </button>
              <button type="button" className="button" onClick={() => fileInputRef.current?.click()} disabled={!actor}>
                Choose backup file
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                hidden
                onChange={(event) => {
                  void readBackupFile(event.target.files?.[0])
                  event.target.value = ''
                }}
              />
            </div>

            {restorePlan ? (
              <div className="restore-plan">
                <div className="restore-status">
                  {restorePlan.ok ? <span className="badge result-pass">restorable</span> : <span className="badge result-fail">blocked</span>}
                  <span className="muted small">checksum {restorePlan.checksumValid ? 'valid' : 'invalid'}</span>
                </div>
                {restorePlan.errors.length > 0 ? (
                  <ul className="plain-list error-list">
                    {restorePlan.errors.map((error) => (
                      <li key={error}>{error}</li>
                    ))}
                  </ul>
                ) : (
                  <table className="table compact">
                    <thead>
                      <tr>
                        <th>Domain</th>
                        <th>Now</th>
                        <th>Backup</th>
                      </tr>
                    </thead>
                    <tbody>
                      {restorePlan.summary.map((row) => (
                        <tr key={row.domain}>
                          <td>{row.domain}</td>
                          <td>{row.before}</td>
                          <td>{row.after}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                <button type="button" className="button danger" onClick={applyRestore} disabled={!restorePlan.ok || !isAdmin} title={!isAdmin ? 'Only an admin can restore a backup' : undefined}>
                  Apply restore
                </button>
              </div>
            ) : null}
          </div>

          <div className="panel">
            <h3>Limits</h3>
            <ul className="plain-list">
              <li>Read-only probes only. No remediation commands are executed.</li>
              <li>Disk checks read the application data volume capacity, not SMART health.</li>
              <li>VPN status uses interface names; it cannot prove a tunnel is active.</li>
              <li>Update checks are unsupported in this build because there is no signed update feed.</li>
              <li>Browser mode uses localStorage; the desktop build uses a JSON file in the user-data folder.</li>
            </ul>
          </div>
        </div>
      </div>

      <p className="muted small">
        {canRequest(actor?.role ?? 'operator', 'export-bundle') ? '' : 'The current actor cannot export evidence. '}
        {actors.length} actor(s) · {workspace ? workspace.name : 'no workspace'} · {data.audit.length} audit entries
      </p>
    </section>
  )
}

function PolicyRow({
  action,
  current,
  disabled,
  onSave,
}: {
  action: ApprovalAction
  current: ApprovalTier
  disabled: boolean
  onSave: (action: ApprovalAction, tier: ApprovalTier) => void
}) {
  const [tier, setTier] = useState<ApprovalTier>(current)

  // Keep the draft in sync when the policy changes elsewhere (save, restore, another actor).
  useEffect(() => {
    setTier(current)
  }, [current])

  return (
    <tr>
      <td>{actionLabel(action)}</td>
      <td>
        <select
          aria-label={`Tier for ${action}`}
          value={tier}
          disabled={disabled}
          onChange={(event) => setTier(event.target.value as ApprovalTier)}
        >
          <option value="auto">auto</option>
          <option value="review">review</option>
          <option value="dual">dual</option>
        </select>
      </td>
      <td>
        <button
          type="button"
          className="button small"
          onClick={() => onSave(action, tier)}
          disabled={disabled || tier === current}
          title={disabled ? 'Only an admin can change the policy' : tier === current ? 'No change' : undefined}
        >
          Save
        </button>
      </td>
    </tr>
  )
}
