# Infrastructure Incidents Implementation Plan

> **For agentic workers:** Execute the approved plan task by task using the selected implementation workflow. Check off steps as they pass.

**Goal:** Make short storage failures, current infrastructure risks, and monitoring gaps visible in a persistent HomePlace journal.

**Architecture:** Persist typed observations and source checkpoints in SQLite. Project incident state from ordered observations, then use existing Monitoring and notification channels to display significant transitions. Extend the journal with read-only collectors for the first phase of the design.

**Tech Stack:** TypeScript, Next.js, Prisma, SQLite, Zod, Node test runner, Prometheus, Proxmox and PBS APIs.

**Spec:** `docs/superpowers/specs/2026-11-28-infrastructure-incidents-design.md`.

## Global constraints

- Collect read-only data. Installing or enabling a live source is a separate operational step.
- Use stable identities and explicit dependencies. Only observations can confirm an impact or recovery.
- Accept typed fields exclusively. Keep raw logs, secret material and private URLs outside the journal, exported data and notifications.
- Keep existing monitoring screens and alerts working. Preserve unrelated worktree changes. Rehearse the additive migration on a database copy before rollout.
- Default incident timestamps to `Europe/Moscow`. Access to the journal and mutation controls requires `admin` or `owner`.

## Review focus

- A second-long outage lands between two healthy polls and survives restart and later SMART success (Task 1).
- A retry races with a source acknowledgement, or the journal reader loses its cursor (Task 2).
- A path exists on the root filesystem and looks healthy until its mount identity is checked (Task 3).
- A fresh PBS VM copy omits both an external mount and a database dump (Task 4).
- A mute or maintenance window suppresses alerts while preserving history and detail-link access controls (Task 5).

## Task 1: Durable journal and SATA replay

**Files:** Modify `prisma/schema.prisma`. Create `src/lib/incidents/observations.ts`, `src/lib/incidents/journal.ts`, `tests/incidentProjection.test.ts`, `tests/incidentJournal.integration.ts` and `scripts/test-incidents.mjs`.

**Interfaces:** `Observation` is a strict discriminated union with `eventId`, `resourceId`, `observedAt`, `kind` and kind-specific facts. `SourceBatch` carries `previousCheckpoint`, `checkpoint`, `replay`, and `observations`. `ingestObservations(sourceId: string, batch: SourceBatch, now: Date): Promise<{ inserted: number; checkpoint: string }>` is the only path for advancing a checkpoint. `listIncidents(query: IncidentQuery): Promise<IncidentSummary[]>` and `readIncident(id: string): Promise<IncidentDetail | null>` back the screen.

- [ ] Add a projection test named `retains recovered SATA loss after a passing SMART test`. Replay loss at `18:10:00Z`, recovery at `18:10:01Z`, SMART later, and the same records arriving out of order. Assert one recovered outage with its original timestamps, a separate passing SMART observation, and unknown impact on an unprobed application.
- [ ] Add a disposable-SQLite test named `commits evidence and checkpoints atomically`. Assert deduplication on `(sourceId, eventId)`, rejection of a stale checkpoint, persistence across disconnect and stable incident IDs on replay. Confirm a failed transaction leaves both rows and checkpoint unchanged.
- [ ] Introduce additive `MonitorSource`, `MonitorObservation`, `InfrastructureIncident` and `IncidentTransition` models. Store observed and ingested times separately. Index stable source identity and resource timeline. Model maintenance and acknowledgement separately from active/recovered state. Make source cursor updates and transition creation transactional. Determine disk recovery from a matching link-recovered observation. Keep SMART verdicts separate from SATA recovery.
- [ ] Run `node --import tsx --test tests/incidentProjection.test.ts` and `node scripts/test-incidents.mjs`. The integration runner creates and removes its own temporary database. Commit as `Persist infrastructure incidents and SATA history`.

## Task 2: Retained host event ingestion

**Files:** Create `src/app/api/monitoring/sources/[id]/observations/route.ts`, `src/lib/incidents/sourceAuth.ts`, `scripts/monitoring/read-linux-journal.mjs`, `tests/incidentIngest.test.ts` and `docs/monitoring-sources.md`. Extend `src/lib/incidents/journal.ts`.

**Interfaces:** `POST /api/monitoring/sources/:id/observations` accepts a source-bound bearer credential and `SourceBatch`. The Linux reader gathers kernel observations using the persisted journal cursor and emits them in the same contract. `recordSourceGap` records a typed gap with a time range when retention prevents replay.

- [ ] Test an unauthorized request, a credential for a different source, an oversized body, an unknown field containing a secret, a lost acknowledgement followed by retry, and a journal cursor removed by retention. Assert that invalid requests leave the checkpoint unchanged.
- [ ] Validate payload with strict per-kind schemas and existing bounded JSON parsing. Use high-entropy credentials stored as digests. Return `401` for invalid credentials, `409` for a conflicting checkpoint and `400` for malformed evidence. Treat an exact retry of a committed batch as success without emitting duplicate transitions.
- [ ] Implement a Linux reader for retained kernel logs, with fixture mode. Recognize link loss and recovery, controller reset, read/write errors, filesystem errors and read-only transitions. Resolve event identifiers from journal cursors and device identities from configured stable mappings. Continuously preserve source gaps with a monotonic last successful ingestion time. Exclude arbitrary log lines from outbound records. Document scoped journal access, cursor handling and optional reuse of a retained source.
- [ ] Run the ingest tests and replay the fixture with a temporary journal checkpoint. Commit as `Ingest retained host observations with source checkpoints`.

## Task 3: Filesystems, mounts, host status and SMART

**Files:** Create `src/lib/incidents/hostSources.ts`, `src/lib/incidents/resourceMap.ts` and `tests/incidentHostSources.test.ts`. Modify `src/lib/prometheus.ts`, `src/lib/proxmox.ts`, `src/lib/smart.ts`, `src/lib/monitor.ts`, the host reader and source documentation where adapters need them.

**Interfaces:** `collectHostObservations(now: Date): Promise<void>` writes typed source batches. `ResourceMap` relates physical disk IDs, VM disk IDs, mount expectations and application dependencies. `sourceCoverage(now: Date)` exposes last success, last observation and replay coverage per configured source.

- [ ] Add fixtures for 99.97% pool allocation with 60% guest media usage, 18 GB available at 88% root usage, a mount identity mismatch and recovery, a stopped VM versus unreachable Proxmox, and increased SMART counters after a passing verdict. Assert that Docker launch impact remains a risk until there is direct evidence. Add a forecast case with insufficient history that yields no time estimate.
- [ ] Read filesystem usage per instance and mount. Keep pool allocation and provisioned guest capacity separate. Read inodes, thin pool metadata and latency when metrics exist. Derive forecasts from timestamped samples with sufficient coverage. Keep configured thresholds and raw available bytes in evidence.
- [ ] Read expected mount identity from the host mount table. Describe the fallback backing filesystem and separately identify verified write activity where evidence exists. Use Proxmox and Prometheus freshness to distinguish host, API and VM conditions. Store SMART counter trends including available self-tests, interface errors, and NVMe wear. Attach SMART growth to a matching resource and prevent an identical legacy SMART alert from being sent twice.
- [ ] Schedule collection independently of a page visit and throttle each source. A collector failure updates coverage without closing existing incidents or blocking unrelated checks. Run `node --import tsx --test tests/incidentHostSources.test.ts` and commit as `Monitor mount identity, capacity, hosts and SMART trends`.

## Task 4: Backup coverage and recovery evidence

**Files:** Create `src/lib/incidents/backupSources.ts`, `tests/incidentBackupSources.test.ts`. Extend the PBS read client in `src/lib/services.ts` and wire backup collection into `src/lib/monitor.ts`.

**Interfaces:** `collectBackupObservations(now: Date): Promise<void>` compares PBS evidence with per-job `BackupExpectation` records. Each record names the protected resources, cadence and failure domain. Record snapshot, verification and restore evidence separately.

- [ ] Test `reports uncovered external disks and unknown database protection despite a fresh VM backup`, `keeps verification and restore evidence independent` and `distinguishes overdue backup from unavailable metadata`.
- [ ] Read scoped PBS metadata for attempts, snapshots and verification where API permissions allow. Evaluate age against configured cadence. Represent intentional media exclusions, uncertain manifest coverage, and shared physical-host risk independently. Expose explicit restore records with their timestamp and scope. A file snapshot cannot establish a consistent database restore point.
- [ ] Run `node --import tsx --test tests/incidentBackupSources.test.ts` and commit as `Track backup coverage and restore evidence`.

## Task 5: Monitoring UI, notifications and release checks

**Files:** Modify `src/app/(app)/monitoring/page.tsx`, `src/lib/notify.ts`, `src/lib/notifyPolicy.ts`, `src/lib/monitor.ts`, `src/i18n/en.ts` and `src/i18n/ru.ts`. Create `src/app/(app)/monitoring/incidents/page.tsx`, `src/app/(app)/monitoring/incidents/[id]/page.tsx`, `src/actions/incidents.ts`, `src/lib/incidents/dispatch.ts` and `tests/incidentNotifications.test.ts`.

**Interfaces:** `dispatchIncidentTransitions(now: Date): Promise<void>` sends persisted, eligible transitions. `markIncidentSeen(id: string)` and `muteIncident(id: string, until: Date)` require authorized access. Details link to `/monitoring/incidents/:id`.

- [ ] Test authorization for list/detail/actions and that repeated ingestion produces one logical transition. Cover stale replay, maintenance and muted incidents, reopening, push retry, worsening and recovery. Make a delivery retry retain the same transition identifier. Document ambiguous delivery for channels without idempotency support.
- [ ] Add journal sections for active problems, recent recoveries, risks and missing coverage. Display first/last/recovery times, timeline, severity, recurrence, facts, potential impact, source freshness and next action. Keep the incident entry visible even without Prometheus. Route applicable web, Link and Telegram notifications to the incident details using the established notification pipeline.
- [ ] Run `npm test`, `node scripts/test-incidents.mjs`, `npm run lint`, `npm run build` and `git diff --check`. Verify the recovered `/vault` fixture in the web journal with an authorized test account and verify an unauthorized account cannot view detail links. Check the Moscow timestamp, distinct usage figures, backup gaps and source coverage. Report fixture results and live coverage separately.
- [ ] Commit as `Show infrastructure incidents and notify on transitions`. Before any approved production rollout, rehearse the schema on a verified copy of the production SQLite database, preserve a rollback image and verify the application against read-only sources. Missing sources remain visible as gaps.
