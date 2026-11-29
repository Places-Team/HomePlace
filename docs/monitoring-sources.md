# Retained Linux kernel observations

HomePlace accepts typed observations from a source with its own credential. The reader walks the retained kernel journal with a cursor and submits recognized disk and memory events. It sends no raw kernel messages. Use read access to the journal on the machine that generated the events, such as the Proxmox host for SATA events on a physical disk. A guest kernel journal provides a different view.

Set `HOMEPLACE_MONITOR_SOURCES` to a JSON object mapping source IDs to lowercase SHA-256 digests of their tokens. A token is 32 random bytes encoded as unpadded base64url. Store the original token in a file readable only by the collector. Schedule a single invocation at a time and use a private directory for the persistent state file.

The reader requires Node.js 20.10 or later and `journalctl` with forward `--lines=+N` and JSON cursor support. Run `node scripts/monitoring/read-linux-journal.mjs /path/to/collector.json` with configuration in this form:

```json
{
  "sourceId": "pve-kernel",
  "serverUrl": "https://homeplace.example",
  "tokenFile": "/var/lib/homeplace-monitor/token",
  "stateFile": "/var/lib/homeplace-monitor/state.json",
  "resourceMap": {
    "ata2": "disk:vault"
  }
}
```

Verify the mapping on the source host before enabling collection. Review it after hardware or enumeration changes. Add explicit resource mappings for device-name messages when needed. The reader posts up to 100 entries per invocation and resumes in order. If a response is lost, it retries the persisted batch with the same checkpoint. If retention removes the cursor, it records a gap and starts from the oldest retained entry. If local state is lost while HomePlace still has the checkpoint, restore local state or provision a new source identity. Historical replay preserves incident evidence and suppresses new alerts for those observations.

The collector records SATA link transitions, controller resets, disk I/O errors, and supported ext4 events for mapped devices. The journal projects SATA loss and recovery as an outage. New read, write, filesystem, and read-only observations also appear in Recent activity, including observations ingested during replay. Each records what the kernel observed; service impact and subsequent recovery need their own evidence. Fresh events may notify once per source, device, and event kind within five minutes. Historical replay adds evidence without sending alerts. A successful SMART test does not erase a recorded SATA outage.

The journal also records completed process kills reported by the kernel as `Out of memory: Killed process` or `Memory cgroup out of memory: Killed process`. These appear in Recent activity as single observations with their time and Linux journal source. The collector omits process names, PIDs, cgroup paths, and preliminary OOM diagnostics. This signal records the kernel action. Service impact and recovery require separate evidence.

Fresh OOM observations enter the incident notification queue. Host OOM is urgent and cgroup OOM is a warning. Each source and OOM type can queue one notification per five minutes of observation time. Every distinct event stays in history. Replay and observations older than five minutes stay in history, and queued notifications respect maintenance windows.

### Sustained CPU, memory, and I/O pressure

With monitoring and Prometheus enabled, HomePlace checks Linux PSI for the configured node exporter jobs. The metrics `node_pressure_memory_stalled_seconds_total` and `node_pressure_io_stalled_seconds_total` measure time during which all non-idle tasks are stalled on memory or I/O respectively. Each signal has an independent incident lifecycle. The collector uses one ten-minute range query with one-minute evaluation steps and requires successful scrapes and fresh PSI samples throughout that window. A warning opens when all two-minute rate estimates are at least 5%. Recovery requires all estimates to be at most 1%. Incomplete, unavailable, or mixed readings leave the incident open. After three minutes without confirmation the journal shows that current pressure is unconfirmed.

This requires kernel PSI support and node exporter's pressure collector. The I/O signal measures host-wide stalls. Investigate per-device latency and disk activity to identify the affected device.

The same range query includes `node_pressure_cpu_waiting_seconds_total`. CPU PSI measures how much time at least one runnable task waits for a CPU. A CPU warning requires every estimate to reach 20% and recovery requires every estimate to be at most 5%. CPU utilization is a separate measurement.

The same query checks sustained swap-out using `rate(node_vmstat_pswpout[2m])` from node exporter's vmstat collector. A warning opens when all estimates in the ten-minute window reach 128 pages per second and recovers when all are at most 8 pages per second. The rate is shown in pages per second because Linux page size varies. Swap space already in use is a separate measurement.

The same query also checks average read and write latency per block device. For each operation, it divides the rate of time spent (`node_disk_read_time_seconds_total` or `node_disk_write_time_seconds_total`) by the rate of completed operations (`node_disk_reads_completed_total` or `node_disk_writes_completed_total`). Both counters and the exporter must be fresh, and each evaluation needs at least one completed operation per second. A ten-minute window at or above 50 ms per operation opens a warning. A full window at or below 20 ms per operation confirms recovery. Read and write warnings track their own evidence and recovery. Missing or idle readings leave recovery unconfirmed. Device names refer to the monitored kernel and may represent virtual disks or stacked storage.

### Linux host reboots

HomePlace reads node exporter's `node_boot_time_seconds` for the configured jobs. The first valid scrape establishes a baseline. A new boot is recorded when its timestamp is newer than the previous accepted scrape for the same target. Old, repeated, and missing samples do not generate reboot events. Recent reboots generate a warning; older reboots discovered after a collection gap remain in Recent activity. A boot timestamp establishes that Linux restarted. The cause and service recovery need separate evidence.

## Guest mounts and capacity

Before scheduling a collector, run `node scripts/monitoring/read-linux-journal.mjs collector.json --check` on the intended host. It reads the retained journal and configured mounts, reports mount identity and capacity, and exits nonzero if a configured mount cannot be confirmed or no kernel records are readable. The check does not read delivery credentials, write checkpoints, or submit observations.

Run a separate source in each guest whose mount and capacity state you want to track. Use `kernelJournal: false` for a mount-only source. This source needs read access to the mount table and the reported filesystem UUIDs. Configure its own token and state file. A filesystem observation describes the collector's mount namespace, so run it in the guest rather than inside the HomePlace container.

```json
{
  "sourceId": "guest-filesystems",
  "serverUrl": "https://homeplace.example",
  "tokenFile": "/var/lib/homeplace-monitor/token",
  "stateFile": "/var/lib/homeplace-monitor/state.json",
  "kernelJournal": false,
  "mounts": [
    { "path": "/", "resourceId": "guest-root" },
    {
      "path": "/vault",
      "resourceId": "guest-vault",
      "uuid": "replace-with-filesystem-uuid",
      "dependents": ["Nextcloud"],
      "startupDependents": ["Docker"]
    }
  ]
}
```

Non-root mounts require a filesystem UUID. Check the expected value with `findmnt --target /your/mount --output TARGET,UUID,FSROOT` while the correct disk is mounted. The default filesystem root is `/`. Set `fsroot` explicitly for a mount of a subdirectory or subvolume. An unexpected parent mount or UUID opens a mount incident. Unreadable identity or a mount changing during sampling yields an unknown result. Dependencies describe possible impact, with startup dependencies shown separately. The collector does not probe those services or track writes.

Capacity reports usable bytes and available inodes for a verified mount. A byte warning requires at most 20 GiB available and at least 85% used by default. Override those thresholds per mount with `warnAvailableBytes` and `warnUsedPercent`. Inode usage of 95% or higher can raise its own capacity warning. The guest report excludes hypervisor pool allocation. Schedule the collector every one or two minutes for freshness, with no overlapping runs. The journal marks individual readings stale after five minutes.

The filesystem view estimates when available bytes may reach the configured warning threshold or inode usage may reach 95%. Each estimate uses hourly samples from the last 48 hours and requires at least one full day of sustained decline. A resize, missing mount, collection gap, or large increase in the available count restarts the affected history window. Estimates appear up to 14 days ahead while the latest reading is fresh. Incident alerts use measured values.

## Host and guest availability

With monitoring enabled, HomePlace samples its configured Proxmox and Prometheus integrations every minute after server startup. Proxmox node status and guest status come from their respective inventory APIs. API failure or denied permission marks existing inventory data stale. If an expected guest is missing from successful inventory, its state is unknown. A stopped guest becomes an incident only if it is listed in `HOMEPLACE_EXPECTED_GUESTS`, for example `qemu/100,lxc/203`. Other guests still appear in the availability list.

Prometheus samples `up` and its original scrape timestamp for the node exporter jobs in `HOMEPLACE_NODE_EXPORTER_JOBS`. The default job names are `node,node-exporter,node_exporter`. Use the actual job names from your Prometheus scrape configuration. A failed scrape is evidence about the exporter path. The node itself may still be running. Consecutive observations confirm source failures, while stale or missing observations cannot close an active incident. HomePlace needs an independent observer to alert while its own host is down.

## Proxmox thin pools

Every five minutes HomePlace reads LVM thin pool usage from online Proxmox nodes. The endpoint requires `Sys.Audit` access. The journal shows used and total bytes for data and metadata separately from filesystems inside guests. Data usage at 85% and metadata usage at 80% open separate warnings. Either reaches critical severity at 95%. A missing or invalid reading cannot close an incident, and readings older than twelve minutes are marked stale.

## PBS coverage

Use a dedicated read-only PBS API token scoped to the monitored datastore or namespace. Keep the credential that creates and prunes snapshots with the backup job. The journal shows whether the connection or coverage rules are missing and whether any configured job is still waiting for its first reading.

Configure the PBS integration in HomePlace settings. Set `HOMEPLACE_PBS_BACKUPS` to a JSON array of up to 20 expectations. Each entry identifies one datastore, optional namespace, backup type and group ID. Use a stable `id` for the same group across restarts. HomePlace reads PBS every ten minutes. The collector reads snapshots and optional task metadata without starting backups, verifying archives or restoring data.

```json
[
  {
    "id": "guest-100",
    "label": "VM 100",
    "store": "example-store",
    "type": "vm",
    "backupId": "100",
    "maxAgeHours": 25,
    "failureDomain": "same-host",
    "components": [
      { "id": "system", "label": "System disk", "method": "archive", "filename": "drive-scsi0.img.fidx" },
      { "id": "vault", "label": "Vault disk", "method": "archive", "filename": "drive-scsi1.img.fidx" },
      { "id": "database", "label": "Nextcloud PostgreSQL dump", "method": "record" },
      { "id": "media", "label": "Replaceable media", "method": "excluded" }
    ]
  }
]
```

Use `archive` for an exact manifest filename. A match confirms that PBS lists the archive. Individual files inside an archive require evidence from a separate check. Use `record` for that evidence, including independently confirmed dumps. Set `recordedAt` to the observed timestamp with an offset, and optionally set `maxAgeHours` on that component. An omitted timestamp leaves its coverage unknown. Add a separate expectation for a separate backup group. A file copy and a database dump may still need coordination for an application-consistent restore.

Set `failureDomain` to `same-host`, `independent`, or `unknown` based on where the backup resides. A separate disk in the same server shares its host failure domain. `restoreTest`, when present, records `{ "at": "2026-11-28T09:00:00Z", "components": ["system"] }` for the components actually restored and checked. PBS verification status comes from the snapshot metadata and does not create a restore record.

An optional `task` names the PBS node and exact worker identifiers, for example `{ "node": "localhost", "workerType": "backup", "workerId": "example-store:vm/100" }`. Confirm the worker identifiers from your task history. PBS may restrict task visibility to the token's own tasks. HomePlace searches the latest 100 matching task rows and reports missing evidence if the exact worker is absent. Raw task messages, credentials and identifiers from task payloads are discarded.

Set `inventoryComplete: true` only when the read token has audit visibility for the configured datastore and namespace. Otherwise an empty response leaves snapshot evidence unknown. A snapshot with an unreadable manifest cannot confirm backup completion or archive coverage.

### Collector silence

HomePlace checks configured collector sources each minute. If a source has previously reported and five minutes have passed since its last accepted batch, HomePlace opens one warning. The next accepted batch closes it, even if that batch contains no observations. Retrying an already committed checkpoint does not count as new data. A source that has never reported stays visible under coverage. This warning covers loss of collector delivery and uses the standard incident alert channels and maintenance rules.

## Incident notifications

Owners and administrators receive incident entries in the web bell. Browser push, enrolled Link devices and configured Telegram delivery follow the notification severity and incident settings. External messages link to the incident. Telegram includes validated container, host, mount, HTTP check, media queue, or backup labels and the measurements available for the notification. The web and mobile feeds show the same details to owners and administrators. Browser push, Link delivery, and other external channels use generic summaries. The detail page checks the user's current role. Acknowledging an incident records a shared operator acknowledgement. Muting from the detail page suppresses pending and new notifications for that incident for one hour. The observations stay in its timeline.

Set `HOMEPLACE_INCIDENT_MAINTENANCE` to a JSON array of planned windows. Each window has `from` and `until` timestamps including an offset. An optional `sourceId` and `resourceId` narrow the window to the matching source or resource. Omitting both applies the window globally. A transition observed during its maintenance window remains in the journal without an alert. Pending transitions are also suppressed if they would be sent during a matching maintenance window.

```json
[{ "sourceId": "internal:proxmox", "from": "2026-12-06T02:00:00+03:00", "until": "2026-12-06T03:00:00+03:00" }]
```

The queue records opening, recovery and escalation. An active capacity warning escalates if available space is at most 5 GiB and usage reaches 95%, or inode usage reaches 99%. A failed PBS verification can escalate an existing backup risk. A pending opening can be replaced by a more recent escalation or recovery. Recovery and escalation use the same incident link.

Quiet hours defer external delivery while the web bell remains available. Failed channels are retried with backoff, and transitions older than 24 hours expire. The web feed deduplicates by transition and recipient. A process crash or a lost transport acknowledgement can still duplicate an external notification on a channel without idempotency. A partly successful browser push batch is not retried as a whole to avoid re-alerting the successful recipients.

## SMART history

When monitoring and SMART checks are enabled, HomePlace reads the configured Proxmox integration hourly. The journal shows SMART verdict, reported sectors and interface counters, and the NVMe wear and error fields returned by the API. Proxmox does not normally expose the self-test log through this endpoint, so self-test status can be unknown even when the SMART verdict passed. The collector does not run disk tests.

The collector uses the disk's WWN or serial with its Proxmox node to derive a stable ID. It stores the derived ID rather than the raw serial. A disk without an available hardware identifier remains visible in the existing Proxmox disk view. It cannot establish a stable journal baseline. Each new disk establishes its own baseline, so pre-existing remaps alone do not trigger an increase alert. Subsequent growth and known unsafe readings open or escalate a SMART incident. The journal sends those notifications through the incident queue. A stabilized SMART incident means the triggering readings stopped worsening or recovered. The earlier readings remain available.

To show the same disk's latest SMART evidence in a SATA incident, copy its ID from the SMART history and map it to the journal reader's resource ID using `HOMEPLACE_SMART_RESOURCES`, for example `{"disk:0123456789abcdef01234567":"disk:vault"}`. A passing SMART verdict cannot close a SATA incident. The SATA evidence must report recovery separately.

## Docker container incidents

HomePlace uses the configured read-only Docker inventory endpoints every minute. Fresh inventory confirms container state and health. An unhealthy, stopped or restarting container needs five minutes of continuous observations to open an incident. A gap longer than 150 seconds restarts confirmation for a pending incident. Missing inventory and health checks still starting cannot close an active incident. An observed restart or replacement between polls appears in the restart section with its observation time. A container that is already stopped when first seen does not open an incident.

Use `HOMEPLACE_DOCKER_IGNORED` for intentional stops, as a comma-separated list of `host-key/container-name` pairs. The journal keeps earlier records. Container alerts use the existing Containers notification policy and configured delivery channels. The incident link opens for owners and administrators.

Docker API availability is tracked per configured host. Two consecutive failed inventory polls open a separate incident. The source status distinguishes unavailable API, access denied, and invalid inventory response. A fresh valid inventory closes the API incident, including an empty inventory. Only a fresh observation of the specific container can close its incident. The separate Containers page can display briefly cached inventory while the endpoint is unavailable.

A restart loop warning opens after three restarts observed for the same container within five minutes. HomePlace compares successive Docker inventory readings and allows for rounded uptime. Container replacement does not count as a restart in the loop. Every restart or replacement stays in history. Standalone alerts for the same container name on the same host are limited to one per 15 minutes and are suppressed while a restart-loop incident is active. The warning closes when Docker reports the container running for at least five minutes with no failing or starting health check. Missing inventory never closes it. Restarts that leave no visible change between polls can be missed.

## Disk, mount, and service timelines

Set `HOMEPLACE_INCIDENT_DEPENDENCIES` to a JSON array with up to 32 disk-to-mount mappings. Use the source and resource IDs from the kernel and guest collectors. To include a service, set `httpTargetId` to the ID of its existing HTTP monitor target. Mount and HTTP incident timelines link back to the matching disk incident.

```json
[
  {
    "disk": { "sourceId": "proxmox", "resourceId": "ata-3" },
    "mount": { "sourceId": "dockerhub", "resourceId": "guest-vault" },
    "httpTargetId": "nextcloud-target-id"
  }
]
```

The disk timeline includes the first configured mount incident that starts within five minutes of the SATA loss. It includes the first matching HTTP incident that starts within five minutes of that mount fault while the fault is unresolved. Each linked incident contributes its own start and recovery times. Use a separate mapping per service when multiple HTTP targets depend on the same mount.

The journal labels these records as related in time. The relationship does not establish the cause of an HTTP failure or prove that the service wrote to a fallback filesystem. Each incident retains its own status and notification history.

## HTTP service checks

Existing HTTP checks record DNS, timeout, TLS, connection and server failures in the incident journal. HTTP gateway responses, including a Cloudflare 522 with matching response headers, retain their status code. The check runs from the HomePlace server and measures reachability at the configured endpoint. Redirects are not followed. An authorization response can establish reachability without confirming that a user can sign in or perform an operation.

The journal retains brief failures while notification timing follows the existing uptime alert settings. Those alerts link to the incident and respect its mute and scheduled maintenance. The incident evidence contains a check label, category and optional HTTP status. Response bodies, exception messages and request addresses stay out of the evidence.

## Sonarr and Radarr queues

With monitoring enabled, HomePlace reads the queues of directly configured Sonarr and Radarr instances every two minutes. The collector reads up to three pages per instance. An explicit download failure or blocked import opens an incident for that download. Recognized import diagnostics appear as categories. Credentials, paths, release names and raw error text stay out of the journal.

The timeline records a return to downloading or importing separately from a confirmed import. A missing row or unavailable queue leaves the outcome unconfirmed. The incident then shows its last observation. This collector covers download and import states from Sonarr and Radarr. Search results, indexer availability and Jellyfin indexing require separate observations.

## Linux maintenance

The Monitoring host view reads the running release from `node_uname_info`.
On Debian and Ubuntu, `sh scripts/monitoring/read-linux-maintenance.sh` prints
a read-only node_exporter textfile sample. Publish it atomically in your
configured textfile collector directory, under the same scrape target as
`node_uname_info`. Refresh it at least every five minutes. HomePlace ignores
snapshots older than 15 minutes, including when an exporter continues serving
an old file.

The reboot indicator reflects `/run/reboot-required`. The installed release
comes from the package-managed `vmlinuz` symlink when present. It does not
predict the bootloader selection.

The same reader counts entries in the local APT upgradable list. It runs
without refreshing indexes or installing packages. HomePlace shows the count
only when `/var/lib/apt/periodic/update-success-stamp` records a successful
index update in the past 24 hours and the collector snapshot is fresh.
Installations without that stamp show no update count.

Disk and mount incident details include HTTP evidence for their configured
`httpTargetId` dependencies. A successful probe shows its timestamp and
response status. An HTTP incident opened during the same observation window
is shown separately. Evidence outside the window does not establish service
availability during the incident. The journal does not infer causation.

For disk link incidents, the same dependency mapping shows the latest retained
mount reading inside the incident interval, with the observation time and
backing mount when it differs. A healthy observation after recovery does not
confirm the mount was healthy during the interruption.

The journal's **Disk and mount coverage** section shows observed non-root mount
points without a physical disk mapping and configured mounts that have yet
to report a sample. It also flags an invalid dependency configuration.
