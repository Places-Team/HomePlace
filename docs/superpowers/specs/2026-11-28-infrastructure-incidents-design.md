# Infrastructure incidents and monitoring coverage

## Goal

HomePlace should answer what happened, when it started and recovered, what was affected, and what to check next. Phase one covers physical disks, expected mounts, system filesystem capacity, host and VM availability, and backup coverage. Network, Docker and application workflows can use the same journal in later phases. Collection is read-only with respect to monitored infrastructure. Configuration of collection sources and rollout to production are separate operational steps.

## Sources and coverage

| Signal | Source | What it detects |
| --- | --- | --- |
| SATA link loss and recovery, controller reset, read/write errors, filesystem errors, and read-only transitions | Retained Linux kernel events on the machine that observed them | The brief disk disconnect that disappeared before the next SMART poll |
| SMART verdict, reallocated/pending/uncorrectable sectors, available self-test results, interface errors and NVMe wear | Proxmox SMART data, supplemented by the host collector where the API lacks a field | Worsening media or interface health after an otherwise successful poll |
| Filesystem bytes, inodes, write latency and thin pool metadata | Existing Prometheus metrics where present | Low space or sustained pressure, with a time-to-threshold estimate only when history is sufficient |
| Mounted source identity and effective filesystem for configured paths | Host mount table and stable filesystem or device identifiers | A missing disk or an application path silently backed by the system filesystem |
| Physical host and VM status | Prometheus target observations and Proxmox API, with separate freshness | A stopped VM, an unreachable API, or missing measurements |
| Backup attempts, snapshots and verification | PBS metadata where authorized, with explicitly configured expectations | Overdue or failed protection and gaps in coverage |

Keep Proxmox pool allocation, virtual disk provisioned size and guest filesystem usage as distinct measurements. Evaluate guest capacity from the guest filesystem. A thick or fully allocated virtual disk does not imply a full guest filesystem. Record the threshold and available bytes with a capacity observation. Missing metrics produce a coverage gap. For each data source show last success, what was observed, freshness, and whether the source can recover events between polls. A host loss requires an independent observer to alert while HomePlace itself is offline.

## Retained host events

Reuse an available retained event source when it exposes typed, identifiable observations and a replay position. Otherwise provide a small host-side reader for retained journal events and mount snapshots. The reader emits bounded, typed batches through an authenticated, source-scoped interface. Collection credentials cannot access settings or invoke actions. The reader has scoped access to host observations and operates without a remote shell command interface. Tests use fixture batches and require no host reconfiguration.

Persist a source checkpoint only after the associated observations commit. Deduplicate by source and event identity so retries and replay are safe. Preserve observed time and ingestion time separately. If journal retention has discarded part of the stream, record a coverage gap and resume from retained data. Retain only recognized diagnostic fields. Arbitrary log lines, credentials, request headers and private URLs stay outside the incident store, notification payloads and exports.

## Incident lifecycle

Use additive SQLite tables for source checkpoints, observations and incidents. A monitored resource has a stable identity and optional explicit dependency edges. A disk identity can map to a VM device, guest mount and dependent applications. Mount expectations include the stable filesystem identity and the launch dependencies of affected services. A path existing on `/` is evidence of a missing expected mount. An observed write requires its own evidence.

An incident records severity, first and last observation, recovery time, occurrence count, source and affected resources. Preserve the chronological evidence. Join link-loss and link-recovery events on the same stable device identity. Related mount and service observations can appear on the same incident when an explicit dependency supports the association. Store whether the relationship is confirmed or temporal. Treat configured dependencies as potential impact until an observation confirms an effect. A passing SMART test updates current health and does not close a separate incident whose recovery is unobserved.

Support active, recovered and recurring incidents. Represent maintenance windows and source gaps separately so an expected outage or stale observation cannot be mistaken for a confirmed failure or a confirmed recovery. An operator can mark an incident seen or mute that incident for a limited time. Retain observations during maintenance. Deliver grouped notifications for significant opening, worsening and recovery transitions through the existing notification channels, with a link to the incident. Deduplicate transitions across retries. Replayed historical recoveries populate the history without generating a burst of current alerts.

## Backup evidence

Track expected cadence, last attempt, last successful copy, age, and known failures per job and protected component. Keep snapshot existence, PBS verification and a documented restore test separate. Model VM disk inclusion, external mounts, application files, database and configuration explicitly. Unavailable evidence appears as unknown. For Nextcloud, a file copy does not establish coverage of PostgreSQL or a coordinated restore point. Record whether the backup shares the physical host and whether exclusion of replaceable media was intentional.

## Monitoring screen

Add the incident journal to the existing Monitoring area. Show active problems, recent recoveries, risks and data gaps. The detail view shows severity, timeline, source, affected resources, observation confidence and the next diagnostic action. Use Moscow time by default. Restrict infrastructure details to authorized roles and apply the same access check to direct incident links. Keep current notifications and host metrics available while introducing the journal.

## Acceptance checks

1. Replay a SATA loss and recovery one second apart, followed by SMART PASSED. The recovered incident links to the configured mount and retains the outage. An unobserved effect on Nextcloud remains unknown.
2. Replay a 99.97% allocated Proxmox storage pool, a 60% guest media filesystem and 18 GB available on the guest root filesystem. Report the separate measurements and the root risk. Allocation alone creates no guest capacity incident.
3. Replay a mount identity mismatch. Distinguish a confirmed effect on an application from the risk that Docker will fail on its next start. A subsequent correct mount closes the mount incident.
4. Replay a fresh VM backup with excluded external disks, absent PostgreSQL dump evidence and no restore test. Preserve those gaps and show that a same-host backup shares a failure domain.
5. Re-submit observations across restart and out of order, with an offline interval and a maintenance window. Check checkpoint persistence, deduplication, recovery ordering, stale coverage and notification suppression. Verify unauthorized access and rejection of unknown or sensitive payload fields.
6. Compare production observations only when a read-only source is available. Report separately what fixtures prove, what live data confirms, and which sources are missing. Rehearse the additive SQLite migration on a copy before any production rollout.

## Delivery sequence

Build the persistent journal and its fixture-backed SATA flow first. Add collection and freshness for host and mount sources, then capacity, SMART, and backup coverage. Wire the incident screen and transition notifications to the persisted evidence. Extend the same contract later with network vantage points, firewall drift, Docker and the stages of media search, download, import and indexing.
