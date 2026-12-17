# SysPilot Reliability

Local-first maintenance and evidence for small teams with a few mixed Windows, Linux and macOS
machines. The app runs read-only capability checks against the machine it is on, turns failures into
de-duplicated maintenance findings, gates consequential actions behind approvals, keeps an
append-only audit trail, and exports a portable evidence bundle.

This is a working desktop reference built with **Electron + React + Vite + TypeScript**, not a
production release. It never executes a shell command, and it never upgrades an unobservable
capability to a fake success.

## Run it

Desktop application (file-backed persistence in the OS user-data folder):

```bash
npm install
npm run start:desktop     # builds, then opens the Electron window
```

Browser fallback (localStorage persistence):

```bash
npm install
npm run dev              # open the printed local URL
```

Package an installer / portable app (unsigned; signing is a separate release gate):

```bash
npm run pack:desktop     # Windows NSIS installer + portable exe in release/
npm run pack:dir         # unpacked directory, no installer
```

Packaging icons are generated deterministically from `scripts/generate-icons.mjs`:

```bash
npm run generate:icons
```

## Verify it

```bash
npm run verify     # typecheck + lint + 37 tests + production build + secret scan
npm test           # 37 tests: runner, dedupe, approvals, backup/restore, persistence, UI smoke
npm run typecheck
npm run lint
npm run build
```

The test suite uses Vitest with React Testing Library (`tests/ui.smoke.test.tsx` renders the real
app against an in-memory service).

## What works today

- **Two persistence paths** behind one validated adapter: browser `localStorage` and an Electron
  JSON data file through the narrow `sp:load` / `sp:save` / `sp:clear` preload bridge. Data loaded
  from either path is schema-validated before it is trusted; a failed write never commits in-memory
  state.
- **Workspaces and actors** with three least-privilege roles: operator, reviewer, admin.
- **Honest capability matrix** for `runtime-info`, `disk-health`, `backup-verify`, `update-check` and
  `vpn-status`, each declared per operating system. Every run records the capability, timestamp,
  runtime, support level and a structured limitation when something cannot be observed.
- **Findings from failures only**, de-duplicated by `dedupeKey`: repeated failures refresh one
  active item; a verified item closes the incident so the next failure is a new one.
- **Approval gates** with `auto`, `review` and `dual` tiers. The payload and tier are frozen when the
  request is made, a requester can never approve their own request, and dual control needs two
  distinct approvers. A rejected request can never be executed.
- **Rollback notes** recorded before a change, with an idempotency key and a revert flow back to the
  previous item status.
- **Append-only audit trail**: every mutation writes one entry with before/after snapshots, actor,
  source and a strictly increasing sequence number.
- **Evidence export** as JSON or Markdown: capability matrix, recorded checks and every limitation.
  Exports honour the approval policy and are counted in the session.
- **Validated backup/restore**: format + schema + checksum are checked, a restore plan shows the
  per-domain diff, and a corrupted or edited backup can never replace live data.
- **Every screen is wired**: overview, checks, findings, approvals, rollback notes, audit history,
  evidence and settings (including actor management and policy editing).

## Per-OS capability honesty

Support is declared per capability and per OS. "Available" means the observation is possible with
the runtime's real APIs; "partial" means only part of the question can be answered; "none" means the
app says so instead of guessing.

| Capability | Windows | Linux | macOS | What is actually observed |
| --- | --- | --- | --- | --- |
| Runtime information | available | available | available | OS, arch, CPU count, memory, uptime via the desktop bridge; browser signals only in a browser |
| Disk capacity | partial | partial | partial | Free space of the application data volume (`fs.statfsSync`) - no SMART health, no other volumes |
| Backup verification | available | available | available | Persisted state or an imported backup document against the schema and checksum |
| Update check | none | none | none | Nothing: this build has no update channel or signed metadata |
| VPN interface status | partial | partial | partial | Interface names only - a VPN-like name is flagged, absence is *not* proof |

In a plain browser the app cannot see disks or network interfaces, so those rows report
`unsupported` or `inconclusive` with the reason. An unknown OS is treated as unsupported rather than
assumed to be Windows.

## Architecture

```
src/core/    domain types, capability matrix, runtime probe, runner, validation,
             persistence adapters, store, approvals, backup/restore, evidence, service
src/state/   React binding (useSyncExternalStore) and the service singleton
src/ui/      React screens and components
electron/    Electron main process and context-isolated preload bridge
tests/       unit tests, workflow tests and one UI smoke test
scripts/     icon generator and release secret scan
```

The renderer has no Node access: the preload exposes only named IPC calls, and the capability runner
never receives a shell.

## Limits (kept visible in the app)

- Read-only observations only. There is no remediation engine, no remote fleet control and no
  guaranteed OS-level diagnosis.
- Disk checks read capacity of one volume; they do not read SMART data or scan other drives.
- VPN status is inferred from interface names and cannot prove a tunnel is (in)active.
- Update checking needs signed update metadata that this build does not ship.
- Browser mode uses `localStorage`; desktop mode uses a JSON file in the user-data folder. A
  customer restore drill is still required before a real pilot.
- The Electron build is unsigned. Signing, notarisation, auto-update metadata and an independent
  security review are separate release gates.

See `07-documentation/SOFTWARE_PRODUCT_3.md` for the commercial and validation gates.

## Firebase

- **Desktop publish target:** GitHub releases `shivang-jindal/syspilot-reliability` (electron-builder `publish` config).
- **Firebase project:** `nexhub-github` (all Nex sites share this project).
- **Hosting site:** https://syspilot-nexhigh.web.app
- **Web app:** `SysPilot Web` (`1:558198861790:web:f1fad95dae2894e6c1b74f`).
- **Web config (public by design - the apiKey is not a secret):**
  ```js
  { apiKey: "AIzaSyARiystwHlevMcBQQRtmhn6ABlLz72Dzos", authDomain: "nexhub-github.firebaseapp.com",
    projectId: "nexhub-github", storageBucket: "nexhub-github.firebasestorage.app",
    messagingSenderId: "558198861790", appId: "1:558198861790:web:f1fad95dae2894e6c1b74f" }
  ```

- **Deploy:** `npm run build`, then `firebase deploy --only hosting:syspilot-nexhigh --project nexhub-github` (requires a hosting block with this site and `"public": "dist"`).
- **Authorized domains:** Firebase console -> Authentication -> Settings -> Authorized domains -> add `syspilot-nexhigh.web.app`.
- **Project quota:** new Firebase projects cannot be created (the org is at its 9-project limit), so sites live inside existing projects.
