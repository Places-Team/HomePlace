import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { prisma } from "../src/lib/db";
import { diskMountCoverage } from "../src/lib/incidents/relatedIncidents";
import { CheckpointConflict, ingestObservations, journalCoverage, listIncidents, readIncident } from "../src/lib/incidents/journal";
import { POST } from "../src/app/api/monitoring/sources/[id]/observations/route";
import type { FilesystemReading } from "../src/lib/incidents/hostSources";
import { listAvailability } from "../src/lib/incidents/availability";
import type { AvailabilityReading } from "../src/lib/incidents/availabilityPolicy";
import { proxmoxAvailability } from "../src/lib/proxmox";
import { savePbs } from "../src/lib/services";
import { collectBackups } from "../src/lib/incidents/collectBackups";
import { listBackupReadings } from "../src/lib/incidents/backups";
import { incidentMessageDetails } from "../src/lib/incidents/messageDetails";
import { dispatchIncidentTransitions } from "../src/lib/incidents/dispatch";
import { notify, type DeliveryResult, type Notification } from "../src/lib/notify";
import { parseLinkNotificationPayload } from "../src/lib/linkNotificationQueue";
import { monitoringSummary } from "../src/lib/linkMobile";
import { notificationFeed, unreadFor } from "../src/lib/notifications";
import { readSmartHistory, SMART_SOURCE } from "../src/lib/incidents/smartHistory";
import { readSmartCounters, stableDiskId } from "../src/lib/incidents/smartPolicy";
import { collectSmartReadings } from "../src/lib/smart";
import { listFilesystemReadings } from "../src/lib/incidents/filesystems";
import { recordDockerPoll, DOCKER_SOURCE } from "../src/lib/incidents/dockerJournal";
import { collectDockerHealth } from "../src/lib/containerHealth";
import { listContainers } from "../src/lib/docker";
import { decodeHttpEvidence, HTTP_SOURCE, recordHttpIncident } from "../src/lib/incidents/httpJournal";
import { collectMediaQueue, MEDIA_QUEUE_SOURCE } from "../src/lib/incidents/mediaQueue";
import { saveArr } from "../src/lib/services";
import { decodeMediaQueueEvidence } from "../src/lib/incidents/mediaQueuePolicy";
import type { SourceBatch } from "../src/lib/incidents/observations";
import { checkSourceHeartbeats } from "../src/lib/incidents/sourceHeartbeat";
import { collectHostBoots, HOST_BOOT_SOURCE } from "../src/lib/incidents/hostBoots";
import { listThinPools, recordThinPools, THIN_POOL_SOURCE } from "../src/lib/incidents/thinPools";
import { parseThinPools, thinPoolKinds } from "../src/lib/incidents/thinPoolPolicy";
import { collectHostPressure } from "../src/lib/incidents/hostPressure";
import { pressureSignals } from "../src/lib/incidents/hostPressurePolicy";
import { savePrometheus } from "../src/lib/integrations";

const sourceId = "test-pve";

test("incident filters apply before the limit and distinguish reviewed entries", async (t) => {
  t.after(() => prisma.$disconnect());
  const sourceId = "filter-test";
  await prisma.monitorSource.create({ data: { id: sourceId } });
  const create = (id: string, kind: string, time: number, seen: boolean, recovered = false) => {
    const at = new Date(Date.UTC(2026, 10, 29, 15, time));
    return { id, sourceId, resourceId: id, kind, startedAt: at, lastObservedAt: at, openingEventId: id,
      occurrences: 1, severity: "warn", impact: "unknown", seenAt: seen ? at : null, recoveredAt: recovered ? at : null };
  };
  await prisma.infrastructureIncident.createMany({ data: [
    create("filter-storage-unseen", "storage.thin-pool-data", 0, false),
    create("filter-storage-seen", "filesystem.mount", 1, true),
    create("filter-docker-unseen", "availability.docker-api", 2, false),
    create("filter-docker-history", "docker.restart", 3, false, true),
    create("filter-unrelated", "network.http", 4, false),
  ] });
  const result = async (options: Parameters<typeof listIncidents>[0]) =>
    (await listIncidents({ ...options, sourceId, limit: 1 })).map(row => row.id);
  assert.deepEqual(await result({ category: "storage", review: "unseen", state: "active" }), ["filter-storage-unseen"]);
  assert.deepEqual(await result({ category: "storage", review: "seen", state: "active" }), ["filter-storage-seen"]);
  assert.deepEqual(await result({ category: "docker", review: "unseen", state: "active" }), ["filter-docker-unseen"]);
  assert.deepEqual(await result({ category: "docker", review: "unseen", state: "recovered" }), ["filter-docker-history"]);
  assert.deepEqual(await result({ category: "hosts", review: "unseen", state: "active" }), []);
});

test("history pagination works across timestamp ties and retains its filters when newer incidents arrive", async (t) => {
  t.after(() => prisma.$disconnect());
  const sourceId = "history-page-test";
  const time = new Date("2026-11-29T15:00:00Z");
  await prisma.monitorSource.create({ data: { id: sourceId } });
  const row = (id: string, kind = "disk.link", lastObservedAt = time) => ({
    id, sourceId, resourceId: id, openingEventId: id, kind, lastObservedAt,
    startedAt: time, recoveredAt: lastObservedAt, occurrences: 1, severity: "warn", impact: "unknown",
  });
  await prisma.infrastructureIncident.createMany({ data: [
    row("history-a"), row("history-b"), row("history-c"), row("history-docker", "docker.restart"),
  ] });
  const filters = { sourceId, category: "storage", review: "unseen", state: "recovered", limit: 2 } as const;
  const first = await listIncidents(filters);
  assert.deepEqual(first.map(incident => incident.id), ["history-a", "history-b"]);
  await prisma.infrastructureIncident.create({ data: row("history-new", "disk.link", new Date(time.getTime() + 60_000)) });
  const next = await listIncidents({ ...filters, before: { at: time, id: "history-b" } });
  assert.deepEqual(next.map(incident => incident.id), ["history-c"]);
});

test("thin pool metadata remains open through missing data and recovers independently", async (t) => {
  t.after(() => prisma.$disconnect());
  const base = Date.parse("2026-11-29T17:00:00Z");
  const at = (minute: number) => new Date(base + minute * 60_000);
  const reading = (used: number, metadataUsed?: number) => parseThinPools("fixture-pve", [{
    vg: "pve", lv: "data", lv_size: 100, used, metadata_size: 100, metadata_used: metadataUsed,
  }]);
  await recordThinPools(reading(50, 82), at(0));
  const [metadata] = await listIncidents({ sourceId: THIN_POOL_SOURCE, state: "active" });
  assert.equal(metadata.kind, thinPoolKinds.metadata);
  await recordThinPools(reading(96), at(5));
  assert.equal((await readIncident(metadata.id))?.recoveredAt, null);
  assert.equal((await listThinPools(at(5)))[0].metadata, null);
  await recordThinPools(reading(50, 60), at(4));
  assert.equal((await listThinPools(at(5)))[0].data?.used, 96);
  await recordThinPools(reading(96, 60), at(10));
  const detail = await readIncident(metadata.id);
  assert.equal(detail?.recoveredAt?.getTime(), at(10).getTime());
  assert.deepEqual(detail?.timeline.map(event => JSON.parse(event.facts).metadata.used), [82, 60]);
  const [active] = await listIncidents({ sourceId: THIN_POOL_SOURCE, state: "active" });
  assert.equal(active.kind, thinPoolKinds.data);
  assert.equal(active.severity, "error");
  assert.equal((await listThinPools(at(22)))[0].stale, true);
});

test("host boot evidence ignores the baseline and stale samples and records a new boot once", async (t) => {
  t.after(() => prisma.$disconnect());
  const start = Date.parse("2026-11-29T12:30:00Z");
  let scrape = start;
  let boot = start - 3_600_000;
  const fixture = createServer((req, res) => {
    const query = new URL(req.url ?? "/", "http://localhost").searchParams.get("query") ?? "";
    const labels = { job: "node", instance: "fixture-boot:9100" };
    const result = query.includes("node_boot_time_seconds") ? [
      { metric: labels, value: [scrape / 1000, String(boot / 1000)] },
      { metric: { ...labels, homeplace_signal: "scraped-at" }, value: [scrape / 1000, String(scrape / 1000)] },
    ] : [];
    res.end(JSON.stringify({ status: "success", data: { resultType: "vector", result } }));
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  t.after(async () => { fixture.closeAllConnections(); fixture.close(); await savePrometheus(null); });
  const address = fixture.address();
  assert.ok(address && typeof address !== "string");
  await savePrometheus({ url: `http://127.0.0.1:${address.port}` });
  const collect = (now: number) => collectHostBoots('"node"', new Date(now));
  const history = () => listIncidents({ sourceId: HOST_BOOT_SOURCE });
  await collect(start);
  scrape += 60_000;
  boot += 5_000;
  await collect(scrape);
  assert.deepEqual(await history(), []);
  boot = start + 90_000;
  await collect(start + 480_000);
  assert.deepEqual(await history(), []);
  scrape = start + 120_000;
  await collect(scrape);
  await collect(scrape);
  const rows = await history();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "observed");
  assert.equal(rows[0].startedAt.getTime(), boot);
  assert.equal(rows[0].recoveryEventId, null);
  assert.equal((await readIncident(rows[0].id))?.timeline.length, 1);
  assert.equal(await prisma.incidentTransition.count({ where: { incidentId: rows[0].id, deliveryState: "pending" } }), 1);
  await prisma.incidentTransition.updateMany({ where: { incidentId: rows[0].id }, data: { deliveryState: "suppressed" } });
});

test("collector silence opens one warning and only an accepted batch closes it", async (t) => {
  t.after(() => prisma.$disconnect());
  const id = "test-heartbeat";
  const ids = [id, "not-yet-connected"];
  const start = Date.parse("2026-11-29T12:00:00Z");
  const at = (minutes: number) => new Date(start + minutes * 60_000);
  await prisma.monitorSource.create({ data: { id } });
  const first: SourceBatch = { checkpoint: "heartbeat1", previousCheckpoint: null, replay: false, observations: [] };
  await ingestObservations(id, first, at(0));
  await checkSourceHeartbeats(ids, at(4));
  assert.deepEqual(await listIncidents({ sourceId: id }), []);
  await checkSourceHeartbeats(ids, at(5));
  await checkSourceHeartbeats(ids, at(6));
  const rows = await listIncidents({ sourceId: id, state: "active" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, "source.heartbeat");
  assert.equal(rows[0].severity, "warn");
  await ingestObservations(id, first, at(7));
  await checkSourceHeartbeats(ids, at(7));
  assert.equal((await readIncident(rows[0].id))?.recoveredAt, null);
  await ingestObservations(id, { ...first, checkpoint: "heartbeat2", previousCheckpoint: first.checkpoint }, at(8));
  await checkSourceHeartbeats(ids, at(9));
  await checkSourceHeartbeats(ids, at(10));
  const detail = await readIncident(rows[0].id);
  assert.equal(detail?.recoveredAt?.getTime(), at(8).getTime());
  assert.deepEqual(detail?.timeline.map(event => JSON.parse(event.facts).status), ["missing", "receiving"]);
  assert.deepEqual(await listIncidents({ sourceId: "not-yet-connected" }), []);
  const transitions = await prisma.incidentTransition.findMany({ where: { incidentId: rows[0].id }, orderBy: { observedAt: "asc" } });
  assert.deepEqual(transitions.map(row => row.kind), ["opened", "recovered"]);
});

test("Prometheus host pressure signals recover independently on sustained low readings", async (t) => {
  t.after(() => prisma.$disconnect());
  let mode = "high";
  let queryShape: { range: number; step: number; expression: string } | undefined;
  const fixture = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const end = Number(url.searchParams.get("end"));
    const start = Number(url.searchParams.get("start"));
    queryShape = { range: end - start, step: Number(url.searchParams.get("step")), expression: url.searchParams.get("query") ?? "" };
    const values = Array.from({ length: 11 }, (_, i) => [start + i * 60, mode === "high" ? "0.08" : "0.002"]);
    if (mode === "gap") values.splice(5, 1);
    const result = [
      { metric: { job: "node", instance: "fixture-psi:9100", homeplace_psi: "memory" }, values },
      { metric: { job: "node", instance: "fixture-psi:9100", homeplace_psi: "io" },
        values: values.map(([time]) => [time, mode === "io-low" || mode === "all-low" ? "0.003" : "0.07"]) },
      { metric: { job: "node", instance: "fixture-psi:9100", homeplace_psi: "cpu" },
        values: values.map(([time]) => [time, mode === "all-low" ? "0.03" : "0.24"]) },
      { metric: { job: "node", instance: "fixture-psi:9100", homeplace_psi: "swap" },
        values: values.map(([time]) => [time, mode === "swap-low" ? "4" : "160"]) },
      { metric: { job: "node", instance: "fixture-psi:9100", homeplace_psi: "write-latency", device: "sda" },
        values: mode === "latency-idle" ? [] : values.map(([time]) => [time, mode === "latency-low" ? "0.012" : "0.063"]) },
      { metric: { job: "node", instance: "fixture-psi:9100", homeplace_psi: "read-latency", device: "sda" },
        values: mode === "latency-idle" ? [] : values.map(([time]) => [time, mode === "read-low" ? "0.010" : "0.075"]) },
    ];
    response.end(JSON.stringify({ status: "success", data: { resultType: "matrix", result } }));
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  t.after(async () => { fixture.closeAllConnections(); fixture.close(); await savePrometheus(null); });
  const address = fixture.address();
  assert.ok(address && typeof address !== "string");
  await savePrometheus({ url: `http://127.0.0.1:${address.port}` });
  const at = (minute: number) => new Date(Date.parse("2026-11-29T11:00:00Z") + minute * 60_000);
  const collect = (minute: number) => collectHostPressure('"node"', at(minute));
  await collect(0);
  assert.equal(queryShape?.range, 600);
  assert.equal(queryShape?.step, 60);
  assert.match(queryShape?.expression ?? "", /timestamp\(node_pressure_memory_stalled_seconds_total/);
  assert.match(queryShape?.expression ?? "", /timestamp\(node_pressure_io_stalled_seconds_total/);
  assert.match(queryShape?.expression ?? "", /rate\(node_pressure_cpu_waiting_seconds_total/);
  assert.match(queryShape?.expression ?? "", /rate\(node_vmstat_pswpout/);
  assert.match(queryShape?.expression ?? "", /node_disk_writes_completed_total[^\n]*>= 1/);
  assert.match(queryShape?.expression ?? "", /node_disk_read_time_seconds_total[^\n]*node_disk_reads_completed_total[^\n]*>= 1/);
  assert.match(queryShape?.expression ?? "", /and ignoring\(device\)/);
  const [incident] = await listIncidents({ sourceId: pressureSignals.memory.sourceId, state: "active" });
  const [io] = await listIncidents({ sourceId: pressureSignals.io.sourceId, state: "active" });
  const [cpu] = await listIncidents({ sourceId: pressureSignals.cpu.sourceId, state: "active" });
  const [swap] = await listIncidents({ sourceId: pressureSignals.swap.sourceId, state: "active" });
  const [writeLatency] = await listIncidents({ sourceId: pressureSignals["write-latency"].sourceId, state: "active" });
  const [readLatency] = await listIncidents({ sourceId: pressureSignals["read-latency"].sourceId, state: "active" });
  assert.ok(incident && io && cpu && swap && writeLatency && readLatency);
  await collect(0);
  await collect(1);
  mode = "gap";
  await collect(5);
  assert.equal((await readIncident(incident.id))?.lastObservedAt.getTime(), at(1).getTime());
  mode = "low";
  await collect(6);
  mode = "high";
  await collect(4);
  const detail = await readIncident(incident.id);
  assert.equal(detail?.recoveredAt?.getTime(), at(6).getTime());
  assert.equal(detail?.timeline.length, 2);
  assert.equal((await listIncidents({ sourceId: pressureSignals.memory.sourceId })).length, 1);
  const ioDetail = await readIncident(io.id);
  assert.equal(ioDetail?.recoveredAt, null);
  assert.equal(ioDetail?.lastObservedAt.getTime(), at(6).getTime());
  assert.deepEqual(ioDetail?.timeline.map(row => row.kind), ["host.io-pressure-sample"]);
  assert.equal(await prisma.incidentTransition.count({ where: { incidentId: io.id, kind: "opened" } }), 1);
  mode = "io-low";
  await collect(7);
  assert.equal((await readIncident(io.id))?.recoveredAt?.getTime(), at(7).getTime());
  assert.equal((await readIncident(incident.id))?.recoveredAt?.getTime(), at(6).getTime());
  assert.equal((await readIncident(cpu.id))?.recoveredAt, null);
  mode = "all-low";
  await collect(8);
  const cpuDetail = await readIncident(cpu.id);
  assert.equal(cpuDetail?.recoveredAt?.getTime(), at(8).getTime());
  assert.deepEqual(cpuDetail?.timeline.map(row => row.kind), ["host.cpu-pressure-sample", "host.cpu-pressure-sample"]);
  assert.equal(await prisma.incidentTransition.count({ where: { incidentId: cpu.id, kind: "opened" } }), 1);
  assert.equal((await readIncident(swap.id))?.recoveredAt, null);
  mode = "swap-low";
  await collect(9);
  const swapDetail = await readIncident(swap.id);
  assert.equal(swapDetail?.recoveredAt?.getTime(), at(9).getTime());
  assert.deepEqual(swapDetail?.timeline.map(row => JSON.parse(row.facts).minimum), [160, 4]);
  mode = "latency-idle";
  await collect(10);
  assert.equal((await readIncident(writeLatency.id))?.recoveredAt, null);
  assert.equal((await readIncident(readLatency.id))?.recoveredAt, null);
  mode = "latency-low";
  await collect(11);
  const latencyDetail = await readIncident(writeLatency.id);
  assert.equal(latencyDetail?.recoveredAt?.getTime(), at(11).getTime());
  assert.deepEqual(latencyDetail?.timeline.map(row => JSON.parse(row.facts).minimum), [0.063, 0.012]);
  assert.equal((await readIncident(readLatency.id))?.recoveredAt, null);
  mode = "read-low";
  await collect(12);
  const readDetail = await readIncident(readLatency.id);
  assert.equal(readDetail?.recoveredAt?.getTime(), at(12).getTime());
  assert.deepEqual(readDetail?.timeline.map(row => JSON.parse(row.facts).minimum), [0.075, 0.010]);
});

test("disk errors keep individual records and rate limit live alerts per device", async (t) => {
  t.after(() => prisma.$disconnect());
  const sourceId = "test-kernel-storage";
  const now = new Date();
  await prisma.monitorSource.create({ data: { id: sourceId } });
  const event = (id: string, kind: "disk.read-error" | "disk.write-error" | "disk.filesystem-error" | "disk.read-only", resourceId: string, age: number) =>
    ({ eventId: id, kind, resourceId, observedAt: new Date(now.getTime() - age).toISOString() });
  const batch: SourceBatch = { checkpoint: "io1", previousCheckpoint: null, replay: false, observations: [
    event("read-1", "disk.read-error", "disk:vault", 4000),
    event("read-2", "disk.read-error", "disk:vault", 3000),
    event("read-other", "disk.read-error", "disk:shares", 2000),
    event("readonly", "disk.read-only", "disk:vault", 1000),
    event("old-write", "disk.write-error", "disk:vault", 360_000),
  ] };
  await ingestObservations(sourceId, batch, now);
  await ingestObservations(sourceId, batch, now);
  await ingestObservations(sourceId, { checkpoint: "io2", previousCheckpoint: batch.checkpoint, replay: true, observations: [
    event("fs-error", "disk.filesystem-error", "disk:vault", 500),
  ] }, now);
  const records = await listIncidents({ sourceId, state: "recovered" });
  assert.equal(records.length, 6);
  assert.ok(records.every(row => row.status === "observed" && row.recoveryEventId === null && row.severity === "error"));
  assert.deepEqual(await listIncidents({ sourceId, state: "active" }), []);
  const readOnly = records.find(row => row.openingEventId === "readonly");
  assert.ok(readOnly);
  assert.deepEqual((await readIncident(readOnly.id))?.timeline.map(row => row.kind), ["disk.read-only"]);
  const alerts = await prisma.incidentTransition.findMany({
    where: { incident: { sourceId } }, orderBy: { observedAt: "asc" },
  });
  assert.deepEqual(alerts.map(row => [row.eventId,row.kind,row.deliveryState]), [
    ["read-1","observed","pending"], ["read-other","observed","pending"], ["readonly","observed","pending"],
  ]);
});

test("OOM observations survive replay as historical events without implying recovery", async (t) => {
  t.after(() => prisma.$disconnect());
  const sourceId = "test-kernel-memory";
  const at = new Date("2026-11-28T08:00:00Z");
  await prisma.monitorSource.create({ data: { id: sourceId } });
  const batch: SourceBatch = { checkpoint: "test-oom", previousCheckpoint: null, replay: true, observations: [
    { kind: "host.oom", resourceId: "memory", eventId: "oom:1", observedAt: at.toISOString() },
    { kind: "host.cgroup-oom", resourceId: "memory", eventId: "oom:2", observedAt: at.toISOString() },
    { kind: "host.oom", resourceId: "memory", eventId: "oom:3", observedAt: at.toISOString() },
  ] };
  assert.equal((await ingestObservations(sourceId, batch, at)).inserted, 3);
  assert.equal((await ingestObservations(sourceId, batch, at)).inserted, 0);
  assert.equal((await ingestObservations(sourceId, { ...batch, checkpoint: "test-oom-next", previousCheckpoint: batch.checkpoint }, at)).inserted, 0);
  assert.deepEqual(await listIncidents({ sourceId, state: "active" }), []);
  const history = await listIncidents({ sourceId, state: "recovered" });
  assert.deepEqual(history.map(row => row.kind).sort(), ["host.cgroup-oom", "host.oom", "host.oom"]);
  for (const event of history) {
    assert.equal(event.status, "observed");
    assert.equal(event.impact, "unknown");
    assert.equal(event.recoveryEventId, null);
    const detail = await readIncident(event.id);
    assert.deepEqual(detail?.timeline.map(row => [row.kind, row.facts]), [[event.kind, "{}"]]);
  }
  assert.equal(await prisma.incidentTransition.count({ where: { incident: { sourceId } } }), 0);
});

test("disk, mount and HTTP histories link only configured incidents in sequence", async (t) => {
  t.after(() => prisma.$disconnect());
  const diskSource = "chain-pve";
  const mountSource = "chain-guest";
  const start = new Date("2026-11-28T12:00:00Z");
  const at = (seconds: number) => new Date(start.getTime() + seconds * 1000);
  await prisma.monitorSource.createMany({ data: [{ id: diskSource }, { id: mountSource }] });
  const settings = JSON.stringify([
    { disk: { sourceId: diskSource, resourceId: "disk-1" }, mount: { sourceId: mountSource, resourceId: "vault" }, httpTargetId: "nextcloud-chain" },
    { disk: { sourceId: diskSource, resourceId: "disk-1" }, mount: { sourceId: mountSource, resourceId: "unobserved" }, httpTargetId: "service-without-mount" },
    { disk: { sourceId: "other-pve", resourceId: "disk-1" }, mount: { sourceId: mountSource, resourceId: "other" } },
    { disk: { sourceId: diskSource, resourceId: "disk-1" }, mount: { sourceId: mountSource, resourceId: "late" } },
  ]);
  await ingestObservations(diskSource, { checkpoint: "1", previousCheckpoint: null, replay: true, observations: [
    { kind: "disk.link-lost", eventId: "lost", resourceId: "disk-1", observedAt: at(0).toISOString() },
    { kind: "disk.link-recovered", eventId: "restored", resourceId: "disk-1", observedAt: at(1).toISOString() },
  ] }, at(500));
  const mount = (resourceId: string, seconds: number, mountState: "missing" | "matched") => ({
    kind: "filesystem.sample" as const, eventId: `${resourceId}-${seconds}`, resourceId, observedAt: at(seconds).toISOString(),
    reading: {
      path: `/${resourceId}`, backingMount: mountState === "missing" ? "/" : `/${resourceId}`, mountState,
      totalBytes: null, availableBytes: null, totalInodes: null, availableInodes: null,
      warnAvailableBytes: 1024, warnUsedPercent: 85, dependents: [], startupDependents: [],
    },
  });
  await ingestObservations(mountSource, { checkpoint: "1", previousCheckpoint: null, replay: true, observations: [
    mount("vault", 1, "matched"), mount("unobserved", 2, "matched"),
    mount("vault", 30, "missing"), mount("vault", 90, "matched"), mount("other", 40, "missing"), mount("late", 301, "missing"),
  ] }, at(500));
  const probe = (id: string, seconds: number, ok = false) => prisma.$transaction(tx => recordHttpIncident(tx, { id, title: id },
    ok ? { ok, kind: "http-response", status: 200 } : { ok, kind: "timeout" }, at(seconds)));
  await probe("nextcloud-chain", 20);
  await probe("nextcloud-chain", 25, true);
  await probe("nextcloud-chain", 45);
  await probe("nextcloud-chain", 120, true);
  await probe("service-without-mount", 50);
  await probe("unrelated-service", 60);
  const [disk] = await listIncidents({ sourceId: diskSource });
  assert.ok(disk);

  const detail = await readIncident(disk.id, settings);
  assert.deepEqual(detail?.relatedIncidents.map(row => [row.kind, row.label, row.startedAt, row.recoveredAt]), [
    ["filesystem.mount", "/vault", at(30), at(90)],
    ["network.http", "nextcloud-chain", at(45), at(120)],
  ]);
  const mounts = new Map(detail?.mountChecks.map(row => [row.resourceId, row]));
  assert.deepEqual(mounts.get("vault"), {
    sourceId: mountSource, resourceId: "vault", path: "/vault", state: "matched", at: at(1), backingMount: "/vault",
  });
  assert.equal(mounts.get("unobserved")?.at, null);
  assert.equal(mounts.get("late")?.state, "unknown");
  assert.equal(mounts.has("other"), false);
  for (const related of detail?.relatedIncidents ?? []) {
    const downstream = await readIncident(related.id, settings);
    assert.deepEqual(downstream?.relatedIncidents.map(row => [row.id, row.kind, row.label]), [
      [disk.id, "disk.link", "disk-1"],
    ]);
  }
  const unrelated = await listIncidents({ sourceId: HTTP_SOURCE });
  for (const resourceId of ["service-without-mount", "unrelated-service"]) {
    const incident = unrelated.find(row => row.resourceId === resourceId);
    assert.ok(incident);
    assert.deepEqual((await readIncident(incident.id, settings))?.relatedIncidents, []);
  }
  const earlyProbe = unrelated.find(row => row.resourceId === "nextcloud-chain" && row.startedAt.getTime() === at(20).getTime());
  assert.ok(earlyProbe);
  assert.deepEqual((await readIncident(earlyProbe.id, settings))?.relatedIncidents, []);
  assert.equal(detail?.recoveredAt?.getTime(), at(1).getTime());
  const dashboard = await prisma.dashboard.create({ data: { name: "Incident probe fixture" } });
  await prisma.item.create({ data: { id: "nextcloud-chain", dashboardId: dashboard.id, title: "Nextcloud fixture", kind: "service", checkKind: "http" } });
  await prisma.uptimeCheck.createMany({ data: [
    { itemId: "nextcloud-chain", at: at(-2), ok: true, status: 200 },
    { itemId: "nextcloud-chain", at: at(0), ok: true, status: 204 },
    { itemId: "nextcloud-chain", at: at(2), ok: true, status: 200 },
  ] });
  const withChecks = await readIncident(disk.id, settings);
  const checks = new Map(withChecks?.serviceChecks.map(row => [row.targetId, row]));
  assert.deepEqual(checks.get("nextcloud-chain"), {
    targetId: "nextcloud-chain", label: "Nextcloud fixture", success: { at: at(0), status: 204 }, failure: null,
  });
  assert.equal(checks.get("service-without-mount")?.success, null);
  assert.equal(checks.get("service-without-mount")?.failure, null);
  const mountDetail = await readIncident(detail!.relatedIncidents[0].id, settings);
  assert.equal(mountDetail?.serviceChecks[0].failure?.at.getTime(), at(45).getTime());
  assert.equal(mountDetail?.serviceChecks[0].success, null);
  assert.equal(detail?.impact, "unknown");
  assert.deepEqual((await readIncident(disk.id, "invalid JSON"))?.relatedIncidents, []);
});

test("Arr queue incidents persist through missing data and recover on an explicit import", async (t) => {
  let mode = "problem";
  const fixture = createServer((request, response) => {
    assert.match(request.url ?? "", /^\/api\/v3\/queue\?/);
    response.setHeader("content-type", "application/json");
    if (mode === "offline") return response.writeHead(503).end("{}");
    const records = mode === "empty" ? [] : [{
      id: 17, downloadId: "sensitive-id", title: "private release",
      series: { title: "Fixture series" }, trackedDownloadState: mode === "imported" ? "imported" : "importBlocked",
      ...(mode === "problem" ? { trackedDownloadStatus: "warning", errorMessage: "private tracker URL" } : { trackedDownloadStatus: "ok" }),
    }];
    response.end(JSON.stringify({ records, totalRecords: records.length }));
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  const address = fixture.address();
  assert.ok(address && typeof address !== "string");
  t.after(async () => {
    await saveArr([]);
    fixture.closeAllConnections();
    await new Promise<void>((resolve, reject) => fixture.close(error => error ? reject(error) : resolve()));
    await prisma.$disconnect();
  });
  await saveArr([{ kind: "sonarr", label: "Fixture Sonarr", url: `http://127.0.0.1:${address.port}`, apiKey: "fixture-key" }]);
  const base = new Date();
  const at = (minutes: number) => new Date(base.getTime() + minutes * 60_000);
  await collectMediaQueue(at(0));
  await collectMediaQueue(at(2));
  const [open] = await listIncidents({ sourceId: MEDIA_QUEUE_SOURCE, state: "active" });
  assert.ok(open);
  assert.deepEqual((await readIncident(open.id))?.timeline.map(row => decodeMediaQueueEvidence(row.facts)?.state), ["import-blocked"]);
  mode = "offline";
  await collectMediaQueue(at(4));
  mode = "empty";
  await collectMediaQueue(at(6));
  assert.equal((await readIncident(open.id))?.recoveredAt, null);
  mode = "imported";
  await collectMediaQueue(at(8));
  const closed = await readIncident(open.id);
  assert.equal(closed?.recoveredAt?.getTime(), at(8).getTime());
  assert.deepEqual(closed?.timeline.map(row => decodeMediaQueueEvidence(row.facts)?.state), ["import-blocked", "imported"]);
  assert.doesNotMatch(JSON.stringify(closed?.timeline), /sensitive-id|private tracker URL|private release|fixture-key/);
  assert.equal(await prisma.incidentTransition.count({ where: { incidentId: open.id } }), 2);
});

test("HTTP incident preserves the changing failure, records recovery, and omits raw errors", async (t) => {
  t.after(() => prisma.$disconnect());
  const item = { id: "probe-fixture", title: "Service" };
  const base = new Date("2026-11-29T14:00:00Z");
  const observe = (minute: number, reading: Parameters<typeof recordHttpIncident>[2]) =>
    prisma.$transaction(tx => recordHttpIncident(tx, item, reading, new Date(base.getTime() + minute * 60_000)));
  await observe(0, { ok: false, kind: "dns", error: "private text" });
  await observe(1, { ok: false, kind: "dns" });
  await observe(2, { ok: false, kind: "http-gateway", status: 522 });
  await observe(3, { ok: false, kind: "missing-address" });
  const [open] = await listIncidents({ sourceId: HTTP_SOURCE, state: "active" });
  assert.ok(open);
  await observe(4, { ok: true, kind: "http-auth", status: 401 });
  const incident = await readIncident(open.id);
  assert.equal(incident?.recoveredAt?.toISOString(), "2026-11-29T14:04:00.000Z");
  assert.deepEqual(incident?.timeline.map(row => decodeHttpEvidence(row.facts)?.kind), ["dns", "http-gateway", "http-auth"]);
  assert.doesNotMatch(JSON.stringify(incident?.timeline), /private text/);
  assert.equal(await prisma.incidentTransition.count({ where: { incidentId: open.id, deliveryState: "pending" } }), 0);
});

test("Docker API loss is separate from container evidence and ignores the dashboard cache", async (t) => {
  let mode = "unhealthy";
  const fixture = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.url?.startsWith("/healthy/")) return response.end("[]");
    if (mode === "denied") return response.writeHead(403).end('{"error":"private proxy detail"}');
    if (mode === "invalid") return response.end('{"unexpected":true}');
    if (mode === "empty") return response.end("[]");
    response.end(JSON.stringify([{
      Id: "docker-fixture", Names: ["/api-test"], Image: "fixture", State: "running",
      Status: "Up 10 minutes (unhealthy)", Created: 1,
    }]));
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  const address = fixture.address();
  assert.ok(address && typeof address !== "string");
  const previous = process.env.DOCKER_HOSTS;
  const base = `http://127.0.0.1:${address.port}`;
  process.env.DOCKER_HOSTS = JSON.stringify([
    { key: "api-test", label: "Fixture host", url: base },
    { key: "healthy", label: "Healthy host", url: `${base}/healthy` },
  ]);
  t.after(async () => {
    if (previous === undefined) delete process.env.DOCKER_HOSTS;
    else process.env.DOCKER_HOSTS = previous;
    fixture.closeAllConnections();
    await new Promise<void>((resolve, reject) => fixture.close(error => error ? reject(error) : resolve()));
    await prisma.$disconnect();
  });
  const start = new Date();
  const at = (minutes: number) => new Date(start.getTime() + minutes * 60_000);
  for (let minute = 0; minute <= 5; minute++) await collectDockerHealth(at(minute));
  const container = (await listIncidents({ sourceId: DOCKER_SOURCE, state: "active" })).find(row => row.kind === "docker.container");
  assert.ok(container);
  mode = "denied";
  assert.equal((await listContainers("api-test")).length, 1);
  await collectDockerHealth(at(6));
  assert.equal((await listIncidents({ sourceId: "internal:docker-api", state: "active" })).length, 0);
  await collectDockerHealth(at(7));
  const [api] = await listIncidents({ sourceId: "internal:docker-api", state: "active" });
  assert.ok(api);
  assert.equal((await listAvailability(at(7))).find(row => row.reading.label === "Healthy host")?.reading.status, "online");
  const detail = await readIncident(api.id);
  assert.match(detail!.openingObservation!.facts, /access-denied/);
  assert.doesNotMatch(detail!.openingObservation!.facts, /private proxy detail/);
  mode = "invalid";
  await collectDockerHealth(at(8));
  const invalid = await readIncident(api.id);
  assert.equal(invalid?.recoveredAt, null);
  assert.match(invalid!.timeline.at(-1)!.facts, /invalid-response/);
  mode = "empty";
  await collectDockerHealth(at(9));
  assert.equal((await readIncident(api.id))?.recoveredAt?.toISOString(), at(9).toISOString());
  assert.equal((await readIncident(container.id))?.recoveredAt, null);
});

test("Docker keeps replacement history and limits standalone restart alerts per host and container", async (t) => {
  t.after(() => prisma.$disconnect());
  const at = (minute: number) => new Date(Date.UTC(2026, 10, 29, 14, minute));
  const app = { id: "initial", name: "replacement-fixture", hostKey: "server", hostLabel: "Server", state: "running", status: "Up 12 seconds", health: "healthy" };
  const otherHost = { ...app, hostKey: "backup", hostLabel: "Backup" };
  await recordDockerPoll([app, otherHost], at(0));
  await recordDockerPoll([{ ...app, id: "one" }], at(1));
  await recordDockerPoll([{ ...app, id: "two" }, { ...otherHost, id: "one" }], at(3));
  await recordDockerPoll([{ ...app, id: "three" }], at(6));
  await recordDockerPoll([{ ...app, id: "four" }], at(16));

  const resourceId = (hostKey: string) => `container:${createHash("sha256").update(JSON.stringify([hostKey, app.name])).digest("hex").slice(0, 24)}`;
  const transitions = async (hostKey: string) => prisma.incidentTransition.findMany({
    where: { incident: { sourceId: DOCKER_SOURCE, resourceId: resourceId(hostKey) } },
    orderBy: { observedAt: "asc" },
    select: { kind: true, deliveryState: true },
  });
  assert.deepEqual(await transitions(app.hostKey), [
    { kind: "restart", deliveryState: "pending" },
    { kind: "restart", deliveryState: "suppressed" },
    { kind: "restart", deliveryState: "suppressed" },
    { kind: "restart", deliveryState: "pending" },
  ]);
  assert.deepEqual(await transitions(otherHost.hostKey), [{ kind: "restart", deliveryState: "pending" }]);
  assert.equal((await listIncidents({ sourceId: DOCKER_SOURCE, resourceId: resourceId(app.hostKey) })).length, 4);
});

test("Docker opens one incident for repeated same-container restarts and waits for stable runtime", async (t) => {
  t.after(() => prisma.$disconnect());
  const start = Date.parse("2026-11-29T15:00:00Z");
  const at = (minute: number) => new Date(start + minute * 60_000);
  const app = { id: "first", name: "restart-loop-fixture", hostKey: "nas", hostLabel: "NAS", state: "running", status: "Up 12 seconds", health: "healthy" };
  const poll = (minute: number, container = app) => recordDockerPoll([container], at(minute));
  const resourceId = `container:${createHash("sha256").update(JSON.stringify([app.hostKey, app.name])).digest("hex").slice(0, 24)}`;
  const loops = async () => (await listIncidents({ sourceId: DOCKER_SOURCE, resourceId })).filter(row => row.kind === "docker.restart-loop");
  await poll(0);
  await poll(1, { ...app, status: "Up About a minute" });
  await poll(2);
  await poll(3);
  assert.deepEqual(await loops(), []);
  await poll(4);
  await poll(5);
  const [loop] = await loops();
  assert.ok(loop);
  assert.equal((await loops()).length, 1);
  assert.equal(loop.startedAt.getTime(), at(4).getTime());
  assert.equal(loop.recoveredAt, null);
  assert.equal(await prisma.incidentTransition.count({ where: { incidentId: loop.id, kind: "opened", deliveryState: "pending" } }), 1);
  assert.equal(await prisma.incidentTransition.count({
    where: { incident: { resourceId }, kind: "restart", observedAt: { gte: at(4) }, deliveryState: "pending" },
  }), 0);
  await recordDockerPoll([], at(8));
  await poll(9, { ...app, id: "replacement", status: "Up 2 minutes" });
  assert.equal((await loops())[0].recoveredAt, null);
  await poll(12, { ...app, id: "replacement", status: "Up 5 minutes" });
  const detail = await readIncident(loop.id);
  assert.equal(detail?.recoveredAt?.getTime(), at(12).getTime());
  assert.deepEqual(detail?.timeline.map(row => JSON.parse(row.facts).status), ["restart-loop", "running"]);
});

test("Docker journals confirmed outages and restarts without treating unknown inventory as recovery", async (t) => {
  t.after(() => prisma.$disconnect());
  const baseline = new Date("2026-11-29T12:00:00Z");
  const at = (minutes: number) => new Date(baseline.getTime() + minutes * 60_000);
  const app = { id: "first", name: "jellyfin", hostKey: "nas", hostLabel: "NAS", state: "running", status: "Up 5 hours", health: "healthy" };
  const exited = { ...app, name: "maintenance-job", state: "exited", health: undefined };
  const unhealthy = { ...app, health: "unhealthy" };
  const containerId = `container:${createHash("sha256").update(JSON.stringify([app.hostKey, app.name])).digest("hex").slice(0, 24)}`;
  const scope = { sourceId: DOCKER_SOURCE, resourceId: containerId };
  await recordDockerPoll([app, exited], at(0));
  await recordDockerPoll([unhealthy, exited], at(1));
  await recordDockerPoll([app, exited], at(2));
  assert.equal((await listIncidents(scope)).length, 0);
  for (let minutes = 3; minutes <= 8; minutes++) await recordDockerPoll([unhealthy, exited], at(minutes));
  const [active] = await listIncidents({ ...scope, state: "active" });
  assert.equal(active.kind, "docker.container");
  assert.equal(active.startedAt.toISOString(), at(3).toISOString());
  assert.match((await readIncident(active.id))!.openingObservation!.facts, /unhealthy/);
  await recordDockerPoll([], at(10));
  assert.equal((await listIncidents({ ...scope, state: "active" }))[0].id, active.id);
  await recordDockerPoll([app, exited], at(11));
  assert.equal((await readIncident(active.id))?.recoveredAt?.toISOString(), at(11).toISOString());
  await recordDockerPoll([{ ...app, id: "replacement", status: "Up 1 minute" }, exited], at(12));
  const [restart] = await listIncidents({ ...scope, state: "recovered" });
  assert.equal(restart.kind, "docker.restart");
  assert.match((await readIncident(restart.id))!.openingObservation!.facts, /replaced/);
  await recordDockerPoll([unhealthy], at(13));
  await recordDockerPoll([], at(14));
  await recordDockerPoll([unhealthy], at(22));
  assert.equal((await listIncidents({ ...scope, state: "active" })).length, 0);
});
const now = new Date("2026-11-26T18:12:00Z");
const resourceId = "disk:vault";
const loss = { eventId: "a", resourceId, kind: "disk.link-lost", observedAt: "2026-11-26T18:10:00.000Z" } as const;
const recovery = { eventId: "b", resourceId, kind: "disk.link-recovered", observedAt: "2026-11-26T18:10:01.000Z" } as const;
const smart = { eventId: "c", resourceId, kind: "disk.smart", observedAt: "2026-11-26T18:11:00.000Z", verdict: "passed" } as const;

test("journal shows a forecast from persisted filesystem samples and hides stale readings", async (t) => {
  t.after(() => prisma.$disconnect());
  const id = "test-capacity-history";
  const GiB = 1024 ** 3;
  const hour = 3_600_000;
  await prisma.monitorSource.create({ data: { id } });
  await ingestObservations(id, { previousCheckpoint: null, checkpoint: "forecast", replay: true,
    observations: Array.from({ length: 31 }, (_, index) => ({
      kind: "filesystem.sample", eventId: `fs-${index}`, resourceId: "root",
      observedAt: new Date(now.getTime() + (index - 30) * hour).toISOString(),
      reading: {
        path: "/", backingMount: "/", mountState: "matched", totalBytes: 100 * GiB, availableBytes: (45 - index / 2) * GiB,
        totalInodes: 10_000, availableInodes: 1500 - index * 15, warnAvailableBytes: 20 * GiB, warnUsedPercent: 85, dependents: [], startupDependents: [],
      },
    })),
  }, now);
  const read = async (at: Date) => (await listFilesystemReadings(at)).find(row => row.sourceId === id);
  const current = await read(now);
  assert.equal(current?.forecast?.expectedAt, now.getTime() + 30 * hour);
  assert.equal(current?.inodeForecast?.inodesPerDay, 360);
  assert.equal(current?.inodeForecast?.expectedAt, now.getTime() + Math.round(550 / 360 * 24 * hour));

  const stale = await read(new Date(now.getTime() + hour));
  assert.equal(stale?.forecast, null);
  assert.equal(stale?.inodeForecast, null);
});

test("commits evidence and checkpoints atomically", async (t) => {
  t.after(() => prisma.$disconnect());
  await prisma.monitorSource.create({ data: { id: sourceId } });
  const initial = { previousCheckpoint: null, checkpoint: "c1", replay: true, observations: [recovery] };
  assert.equal((await ingestObservations(sourceId, initial, now)).inserted, 1);
  const replay = { previousCheckpoint: "c1", checkpoint: "c2", replay: true, observations: [smart, loss, recovery] };
  assert.equal((await ingestObservations(sourceId, replay, now)).inserted, 2);
  const [result] = await listIncidents({ sourceId });
  assert.equal(result.recoveredAt?.toISOString(), recovery.observedAt);
  assert.equal(result.status, "recovered");

  await prisma.$disconnect();
  assert.equal((await ingestObservations(sourceId, replay, now)).inserted, 0);
  assert.equal((await listIncidents({ sourceId }))[0].id, result.id);
  assert.equal((await listIncidents({ sourceId, state: "active" })).length, 0);
  assert.equal((await listIncidents({ sourceId, state: "recovered" }))[0].id, result.id);
  assert.equal((await readIncident(result.id))?.timeline.length, 2);
  assert.equal(await prisma.monitorObservation.count({ where: { sourceId } }), 3);

  await assert.rejects(ingestObservations(sourceId, { ...initial, checkpoint: "stale" }, now), CheckpointConflict);
  const broken = { previousCheckpoint: "c2", checkpoint: "c3", replay: false, observations: [
    { ...loss, eventId: "d" }, { ...loss, observedAt: recovery.observedAt },
  ] };
  await assert.rejects(ingestObservations(sourceId, broken, now), CheckpointConflict);
  assert.equal(await prisma.monitorObservation.count({ where: { sourceId } }), 3);
  assert.equal((await prisma.monitorSource.findUniqueOrThrow({ where: { id: sourceId } })).checkpoint, "c2");
  assert.equal(await prisma.incidentTransition.count({ where: { incidentId: result.id, deliveryState: "pending" } }), 0);
});

test("mount and capacity problems recover only on new evidence of the expected filesystem", async (t) => {
  t.after(() => prisma.$disconnect());
  const id = "test-mounts";
  await prisma.monitorSource.create({ data: { id } });
  const confirmed: FilesystemReading = {
    path: "/vault", backingMount: "/vault", mountState: "matched", totalBytes: 100,
    availableBytes: 60, totalInodes: 100, availableInodes: 40, warnAvailableBytes: 30,
    warnUsedPercent: 85, dependents: ["Nextcloud"], startupDependents: ["Docker"],
  };
  const missing: FilesystemReading = { ...confirmed, backingMount: "/", mountState: "missing", totalBytes: null,
    availableBytes: null, totalInodes: null, availableInodes: null };
  const send = (checkpoint: number, second: number, reading: FilesystemReading) => {
    const at = new Date(now.getTime() + second * 1000);
    return ingestObservations(id, {
      checkpoint: String(checkpoint), previousCheckpoint: checkpoint === 1 ? null : String(checkpoint - 1), replay: false,
      observations: [{ kind: "filesystem.sample", resourceId: "vault", eventId: `sample-${checkpoint}`, observedAt: at.toISOString(), reading }],
    }, new Date(now.getTime() + checkpoint * 1000));
  };
  await send(1, 0, missing);
  await send(2, 1, { ...missing, mountState: "unknown", backingMount: null });
  await send(3, -1, confirmed);
  const [stillMissing] = await listIncidents({ sourceId: id, state: "active" });
  assert.equal(stillMissing.kind, "filesystem.mount");
  assert.equal(stillMissing.impact, "unknown");
  await send(4, 2, { ...confirmed, availableBytes: 10 });
  const [recovered] = await listIncidents({ sourceId: id, state: "recovered" });
  assert.equal(recovered.id, stillMissing.id);
  const [lowSpace] = await listIncidents({ sourceId: id, state: "active" });
  assert.equal(lowSpace.kind, "filesystem.capacity");
  await send(5, 3, confirmed);
  assert.equal((await listIncidents({ sourceId: id, state: "active" })).length, 0);
});

test("source route authenticates before ingesting and records a retained-journal gap once", async (t) => {
  const token = "a".repeat(43);
  const previous = process.env.HOMEPLACE_MONITOR_SOURCES;
  process.env.HOMEPLACE_MONITOR_SOURCES = JSON.stringify({ "test-route": createHash("sha256").update(token).digest("hex") });
  t.after(async () => {
    if (previous === undefined) delete process.env.HOMEPLACE_MONITOR_SOURCES;
    else process.env.HOMEPLACE_MONITOR_SOURCES = previous;
    await prisma.$disconnect();
  });
  const batch = { previousCheckpoint: null, checkpoint: "route-1", replay: true, gap: "cursor-expired", observations: [] };
  const send = (id: string, body: string, authorization = `Bearer ${token}`) => POST(
    new Request(`https://homeplace.test/api/monitoring/sources/${id}/observations`, { method: "POST", headers: { authorization }, body }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal((await send("test-route", JSON.stringify(batch), "")).status, 401);
  assert.equal((await send("different-source", JSON.stringify(batch))).status, 401);
  assert.equal((await send("test-route", " ".repeat(128 * 1024 + 1))).status, 400);
  assert.equal((await send("test-route", JSON.stringify({ ...batch, raw: "do not store" }))).status, 400);
  assert.equal((await send("test-route", JSON.stringify({ ...batch, observations: [{
    kind: "availability.sample", eventId: "untrusted", resourceId: "api:guests", observedAt: new Date().toISOString(),
    reading: { target: "integration", label: "Proxmox", status: "online" },
  }] }))).status, 400);
  assert.equal(await prisma.monitorSource.findUnique({ where: { id: "test-route" } }), null);
  assert.equal((await send("test-route", JSON.stringify(batch))).status, 200);
  assert.equal((await send("test-route", JSON.stringify(batch))).status, 200);
  assert.equal((await send("test-route", JSON.stringify({ ...batch, checkpoint: "stale" }))).status, 409);
  assert.equal(await prisma.monitorObservation.count({ where: { sourceId: "test-route", kind: "source.gap" } }), 1);
  const [covered] = await journalCoverage(new Date());
  assert.equal(covered.id, "test-route");
  assert.equal(covered.stale, false);
  assert.ok(covered.lastGap);
  assert.equal((await journalCoverage(new Date(Date.now() + 360_000)))[0].stale, true);
});

test("preserves guest evidence during API failure and confirms repeated source problems", async (t) => {
  t.after(() => prisma.$disconnect());
  const sourceId = "test-availability";
  await prisma.monitorSource.create({ data: { id: sourceId } });
  const send = (step: number, readings: [string, AvailabilityReading][]) => {
    const observedAt = new Date(now.getTime() + step * 60_000);
    return ingestObservations(sourceId, {
      previousCheckpoint: step === 1 ? null : String(step - 1), checkpoint: String(step), replay: false,
      observations: readings.map(([resourceId, reading]) => ({
        eventId: `${step}:${resourceId}`, resourceId, observedAt: observedAt.toISOString(), kind: "availability.sample", reading,
      })),
    }, observedAt);
  };
  const guest = { target: "guest", label: "DockerHub", status: "stopped", expected: true } as const;
  const api = { target: "integration", label: "Proxmox", status: "online" } as const;
  const denied = { ...api, status: "access-denied" } as const;
  await send(1, [["guest:qemu:100", guest], ["api:guests", api]]);
  await send(2, [["api:guests", denied]]);
  assert.deepEqual((await listIncidents({ sourceId, state: "active" })).map(row => row.kind), ["availability.guest"]);
  const stored = (await listAvailability(new Date(now.getTime() + 120_000))).find(row => row.resourceId === "guest:qemu:100");
  assert.equal(stored?.reading.status, "stopped");
  assert.equal(stored?.stale, true);

  await send(3, [["api:guests", denied]]);
  await send(4, [["api:guests", denied]]);
  const open = await listIncidents({ sourceId, state: "active" });
  assert.deepEqual(open.map(row => row.kind).sort(), ["availability.guest", "availability.integration"]);
  const problem = open.find(row => row.kind === "availability.integration");
  assert.ok(problem);
  assert.ok((await readIncident(problem.id))?.openingObservation);
  assert.equal(await prisma.monitorObservation.count({ where: { sourceId, eventId: "4:api:guests" } }), 0);

  await send(5, [["api:guests", api], ["guest:qemu:100", { ...guest, status: "running" }]]);
  assert.equal((await listIncidents({ sourceId, state: "active" })).length, 0);
  assert.equal((await listIncidents({ sourceId, state: "recovered" })).length, 2);
});

test("Proxmox reads node inventory while reporting denied guest permissions independently", async (t) => {
  const server = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.url === "/api2/json/nodes") {
      response.end(JSON.stringify({ data: [{ node: "fixture-node", status: "online" }] }));
    } else {
      response.writeHead(403).end("{}");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const env = {
    PROXMOX_URL: `http://127.0.0.1:${address.port}`, PROXMOX_TOKEN_ID: "fixture@pve!test",
    PROXMOX_TOKEN_SECRET: "fixture", PROXMOX_VERIFY_TLS: "false",
  };
  for (const [key, value] of Object.entries(env)) {
    const original = process.env[key];
    process.env[key] = value;
    t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
  }
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await prisma.$disconnect();
  });
  const result = await proxmoxAvailability();
  assert.deepEqual(result, {
    nodes: { status: "online", data: [{ node: "fixture-node", status: "online" }] },
    guests: { status: "access-denied" },
  });
});

test("PBS collection preserves a coverage incident across permission loss and closes it on new evidence", async (t) => {
  const seen: URL[] = [];
  const snapshot = {
    "backup-type": "vm", "backup-id": "100", "backup-time": Math.floor(Date.now() / 1000) - 3600,
    size: 100, files: [{ filename: "drive-scsi0.img.fidx" }], verification: { state: "ok" },
    comment: "private text excluded from incident data",
  };
  let denySnapshots = false;
  const stub = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    seen.push(url);
    response.setHeader("content-type", "application/json");
    if (url.pathname === "/api2/json/admin/datastore/homelab/snapshots") {
      if (denySnapshots) return response.writeHead(403).end("{}");
      return response.end(JSON.stringify({ data: [snapshot] }));
    }
    return response.end(JSON.stringify({ data: [{ worker_type: "backup", worker_id: "homelab:vm/100", starttime: snapshot["backup-time"], status: "OK" }] }));
  });
  stub.listen(0, "127.0.0.1");
  await once(stub, "listening");
  const address = stub.address();
  assert.ok(address && typeof address !== "string");
  const previous = process.env.HOMEPLACE_PBS_BACKUPS;
  t.after(async () => {
    if (previous === undefined) delete process.env.HOMEPLACE_PBS_BACKUPS;
    else process.env.HOMEPLACE_PBS_BACKUPS = previous;
    stub.closeAllConnections();
    await new Promise<void>((resolve, reject) => stub.close(error => error ? reject(error) : resolve()));
    await prisma.$disconnect();
  });
  await savePbs({ url: `http://127.0.0.1:${address.port}`, tokenId: "fixture!read", tokenSecret: "fixture", verifyTls: false });
  process.env.HOMEPLACE_PBS_BACKUPS = JSON.stringify([{
    id: "vm100", label: "VM 100", store: "homelab", namespace: "lan/core", type: "vm", backupId: "100", failureDomain: "same-host", maxAgeHours: 25,
    task: { node: "localhost", workerType: "backup", workerId: "homelab:vm/100" },
    components: [{ id: "vault", label: "Vault disk", method: "archive", filename: "drive-scsi1.img.fidx" }],
  }]);
  await collectBackups();
  const query = seen.find(url => url.pathname.endsWith("/snapshots"))?.searchParams;
  assert.equal(query?.get("ns"), "lan/core");
  assert.equal(query?.get("backup-id"), "100");
  const [coverage] = await listBackupReadings(new Date());
  assert.equal(coverage.reading.lastAttempt?.outcome, "passed");
  assert.equal(coverage.reading.snapshotState, "fresh");
  assert.equal(coverage.reading.verification, "passed");
  assert.equal(coverage.reading.restoreTest, null);
  assert.equal(JSON.stringify(coverage).includes("private text"), false);
  const [active] = await listIncidents({ sourceId: "internal:pbs", state: "active" });
  assert.equal(active.kind, "backup.coverage");
  denySnapshots = true;
  await collectBackups();
  const [unavailable] = await listBackupReadings(new Date());
  assert.equal(unavailable.reading.snapshotSource, "access-denied");
  assert.equal(unavailable.reading.snapshotState, "unknown");
  assert.equal(unavailable.reading.lastSnapshotAt, coverage.reading.lastSnapshotAt);
  assert.equal((await listIncidents({ sourceId: "internal:pbs", state: "active" }))[0].id, active.id);
  denySnapshots = false;
  snapshot.files.push({ filename: "drive-scsi1.img.fidx" });
  await collectBackups();
  assert.equal((await listIncidents({ sourceId: "internal:pbs", state: "active" })).length, 0);
  assert.equal((await listIncidents({ sourceId: "internal:pbs", state: "recovered" }))[0].id, active.id);
});

test("Notification details distinguish Docker replacements and reports measured disk latency", () => {
  const generic = { title: "Restart detected", body: "Docker" };
  const docker = { label: "media-web", host: "Server", status: "replaced" };
  assert.deepEqual(incidentMessageDetails(generic, "docker.restart", "en", {
    kind: "docker.observation", facts: JSON.stringify(docker),
  }), { title: "Container replaced", body: "media-web · Server" });
  assert.equal(incidentMessageDetails(generic, "docker.restart", "en", {
    kind: "docker.observation", facts: JSON.stringify({ ...docker, label: "https://host/?token=secret" }),
  }), undefined);
  assert.deepEqual(incidentMessageDetails({ title: "Incident opened", body: "Sustained disk read latency" },
    "disk.read-latency", "en", {
      kind: "disk.read-latency-sample",
      facts: JSON.stringify({ label: "Storage · sdc", minimum: 0.054, maximum: 0.067 }),
    },
  ), { title: "Incident opened", body: "Sustained disk read latency\nStorage · sdc · 54–67 ms" });
});

test("incident messages identify blocked imports and failed backup verification", () => {
  const message = { title: "Incident opened", body: "Infrastructure warning" };
  const media = { label: "Example Movie", instance: "Media server", service: "radarr",
    state: "import-blocked", reason: "permission-denied" };
  assert.deepEqual(incidentMessageDetails(message, "media.queue", "en", {
    kind: "media.queue-observation", facts: JSON.stringify(media),
  }), { ...message, body: "Radarr · Media server · Example Movie\nImport blocked · Access to file denied" });
  assert.equal(incidentMessageDetails(message, "media.queue", "en", {
    kind: "media.queue-observation", facts: JSON.stringify({ ...media, rawError: "/private/credential" }),
  }), undefined);

  const backup = { label: "Home server", failureDomain: "independent", maxAgeHours: 24,
    snapshotSource: "ok", attemptSource: "ok", snapshotState: "fresh",
    lastSnapshotAt: "2026-11-29T10:00:00Z", verification: "failed", unreadableSnapshots: false,
    lastAttempt: { at: "2026-11-29T09:00:00Z", outcome: "failed" }, restoreTest: null, components: [] };
  assert.deepEqual(incidentMessageDetails(message, "backup.coverage", "en", {
    kind: "backup.sample", facts: JSON.stringify(backup),
  }), { ...message, body: "Home server\nPBS verification: Failed" });
});

test("incident queue retries only failed channels and writes one authorized feed entry", async (t) => {
  t.after(() => prisma.$disconnect());
  await prisma.incidentTransition.updateMany({ where: { deliveryState: "pending" }, data: { deliveryState: "suppressed" } });
  await prisma.user.createMany({ data: [
    { id: "incident-admin", role: "admin", name: "Admin", login: "incident-admin", locale: "ru" },
    { id: "incident-viewer", role: "viewer", name: "Viewer", login: "incident-viewer" },
  ] });
  const sourceId = "test-notify";
  await prisma.monitorSource.create({ data: { id: sourceId } });
  const when = new Date();
  const resourceId = "root";
  const sample: FilesystemReading = {
    path: "/", backingMount: "/", mountState: "matched", totalBytes: 100 * 1024 ** 3, availableBytes: 10 * 1024 ** 3,
    totalInodes: 100, availableInodes: 50, warnAvailableBytes: 20 * 1024 ** 3, warnUsedPercent: 85, dependents: [], startupDependents: [],
  };
  const collect = (step: number, reading: FilesystemReading, at: Date) => ingestObservations(sourceId, {
    previousCheckpoint: step === 1 ? null : String(step - 1), checkpoint: String(step), replay: false,
    observations: [{ kind: "filesystem.sample", eventId: `capacity-${step}`, resourceId, observedAt: at.toISOString(), reading }],
  }, at);
  await collect(1, sample, when);
  const [incident] = await listIncidents({ sourceId, state: "active" });
  const sendCalls: Notification[] = [];
  const delivered: DeliveryResult = { push: 1, link: 1, telegram: true, ntfy: false, webhook: false, email: false, quiet: false, suppressed: false };
  const send = async (notification: Notification) => {
    sendCalls.push(notification);
    return sendCalls.length === 1 ? { ...delivered, telegram: false, retryChannels: ["telegram" as const] } : delivered;
  };
  await dispatchIncidentTransitions(when, send);
  await dispatchIncidentTransitions(when, send);
  assert.equal(sendCalls.length, 1);
  assert.match(sendCalls[0].detailedMessage?.body ?? "", /10\.0 GiB/);
  assert.doesNotMatch(sendCalls[0].body, /10\.0 GiB/);
  assert.deepEqual(sendCalls[0].recipientUserIds, ["incident-admin"]);
  const afterRetry = new Date(when.getTime() + 31_000);
  await dispatchIncidentTransitions(afterRetry, send);
  assert.deepEqual(sendCalls[1].channels, ["telegram"]);
  assert.equal(sendCalls[0].tag, sendCalls[1].tag);
  const feed = await notificationFeed("incident-admin", true);
  const events = feed.items.filter(item => item.type === "incident");
  assert.equal(events.length, 1);
  assert.equal(events[0].count, 1);
  assert.match(events[0].detail ?? "", /Свободно 10\.0 GiB/);
  assert.equal(events[0].url, `/monitoring/incidents/${incident.id}`);
  assert.deepEqual((await notificationFeed("incident-admin", true)).items.find(item => item.id === events[0].id)?.incident, {
    id: incident.id, seen: false,
  });
  assert.equal((await notificationFeed("incident-admin")).items.find(item => item.id === events[0].id), undefined);
  assert.equal(await unreadFor("incident-admin"), 0);
  assert.equal(await unreadFor("incident-admin", true), 1);
  await prisma.infrastructureIncident.update({ where: { id: incident.id }, data: { seenAt: when } });
  assert.deepEqual((await notificationFeed("incident-admin", true)).items.find(item => item.id === events[0].id)?.incident, {
    id: incident.id, seen: true,
  });
  assert.equal((await notificationFeed("incident-viewer")).items.some(item => item.type === "incident"), false);

  const mobileFeed = await monitoringSummary("incident-admin");
  assert.match(mobileFeed.recent.find(row => row.id === events[0].id)?.detail ?? "", /Свободно 10\.0 GiB/);
  await prisma.user.update({ where: { id: "incident-admin" }, data: { role: "viewer" } });
  try {
    assert.ok(!(await monitoringSummary("incident-admin")).recent.some(row => row.id === events[0].id));
  } finally {
    await prisma.user.update({ where: { id: "incident-admin" }, data: { role: "admin" } });
  }

  const worsening = new Date(when.getTime() + 60_000);
  await collect(2, { ...sample, availableBytes: 1024 ** 3 }, worsening);
  await dispatchIncidentTransitions(worsening, send);
  assert.equal(sendCalls[2].urgent, true);
  assert.equal((await readIncident(incident.id))?.severity, "error");

  const recovery = new Date(when.getTime() + 120_000);
  await collect(3, { ...sample, availableBytes: 50 * 1024 ** 3 }, recovery);
  await dispatchIncidentTransitions(recovery, send);
  assert.equal(sendCalls[3].severity, "info");
  assert.equal(sendCalls[3].url, sendCalls[0].url);
  const recoveryText = sendCalls[3].detailedMessage?.body ?? "";
  assert.match(recoveryText, /50\.0 GiB/);
  assert.doesNotMatch(recoveryText, /10\.0 GiB/);

});

test("fresh OOMs notify once per source and kind within five minutes", async (t) => {
  t.after(() => prisma.$disconnect());
  const sourceId = "test-memory-notify";
  const maintenanceSource = "test-memory-maintenance";
  await prisma.monitorSource.createMany({ data: [{ id: sourceId }, { id: maintenanceSource }] });
  await prisma.user.createMany({ data: [
    { id: "oom-admin", role: "admin", name: "OOM Admin", login: "oom-admin", locale: "ru" },
    { id: "oom-viewer", role: "viewer", name: "OOM Viewer", login: "oom-viewer", locale: "ru" },
  ] });
  const now = new Date();
  const at = (seconds: number) => new Date(now.getTime() + seconds * 1000);
  const record = (kind: "host.oom" | "host.cgroup-oom", eventId: string, seconds: number) => ({
    kind, eventId, resourceId: "memory" as const, observedAt: at(seconds).toISOString(),
  });
  await ingestObservations(sourceId, { checkpoint: "1", previousCheckpoint: null, replay: false, observations: [
    record("host.oom", "old", -301),
    record("host.oom", "pressure", -5),
    record("host.oom", "burst", -3),
    record("host.cgroup-oom", "limit", -2),
  ] }, now);
  await ingestObservations(sourceId, { checkpoint: "2", previousCheckpoint: "1", replay: true, observations: [
    record("host.oom", "replayed", -1),
  ] }, now);
  const transitions = () => prisma.incidentTransition.findMany({
    where: { incident: { sourceId } }, orderBy: { observedAt: "asc" },
  });
  const queued = await transitions();
  assert.deepEqual(queued.map(({ eventId, kind, deliveryState }) => [eventId, kind, deliveryState]), [
    ["pressure", "observed", "pending"], ["limit", "observed", "pending"],
  ]);
  await ingestObservations(maintenanceSource, { checkpoint: "1", previousCheckpoint: null, replay: false, observations: [
    record("host.oom", "maintenance-oom", -4),
  ] }, now);
  const maintenance = await prisma.incidentTransition.findFirstOrThrow({ where: { incident: { sourceId: maintenanceSource } } });
  const previousSchedule = process.env.HOMEPLACE_INCIDENT_MAINTENANCE;
  process.env.HOMEPLACE_INCIDENT_MAINTENANCE = JSON.stringify([{ sourceId: maintenanceSource, from: at(-30).toISOString(), until: at(30).toISOString() }]);
  t.after(() => {
    if (previousSchedule === undefined) delete process.env.HOMEPLACE_INCIDENT_MAINTENANCE;
    else process.env.HOMEPLACE_INCIDENT_MAINTENANCE = previousSchedule;
  });
  const sent: Notification[] = [];
  await dispatchIncidentTransitions(now, async (notification) => {
    assert.ok(!notification.url?.endsWith(maintenance.incidentId));
    if (queued.some(row => notification.url?.endsWith(row.incidentId))) sent.push(notification);
    return { push: 1, link: 1, telegram: true, ntfy: false, webhook: false, email: false, quiet: false, suppressed: false };
  });
  assert.deepEqual(sent.map(item => item.urgent), [true, false]);
  assert.notEqual(sent[0].title, sent[1].title);
  assert.deepEqual(sent[0].channels, ["push", "link", "telegram"]);
  assert.ok(sent.every(item => item.detailedMessage?.body.startsWith(`${sourceId}\n`)));
  const feed = await notificationFeed("oom-admin", true);
  assert.ok(feed.items.some(item => item.url === sent[0].url));
  assert.ok(!(await notificationFeed("oom-viewer")).items.some(item => item.url === sent[0].url));
  assert.equal((await transitions())[0].deliveryState, "delivered");
  assert.equal((await prisma.incidentTransition.findFirstOrThrow({ where: { incidentId: maintenance.incidentId } })).deliveryState, "suppressed");

  await ingestObservations(sourceId, { checkpoint: "3", previousCheckpoint: "2", replay: false, observations: [
    record("host.oom", "delayed", 0),
    record("host.oom", "new-pressure", 298),
  ] }, at(298));
  assert.deepEqual((await transitions()).map(row => row.eventId), ["pressure", "limit", "new-pressure"]);
  assert.equal((await listIncidents({ sourceId, state: "recovered" })).length, 7);
});

test("SMART keeps its last known baseline through missing data and never recovers the SATA incident", async (t) => {
  t.after(() => prisma.$disconnect());
  const kernel = "test-smart-kernel";
  await prisma.monitorSource.createMany({ data: [{ id: kernel }, { id: SMART_SOURCE }] });
  await ingestObservations(kernel, { previousCheckpoint: null, checkpoint: "loss", replay: true, observations: [loss] }, now);
  const [link] = await listIncidents({ sourceId: kernel, state: "active" });
  const id = stableDiskId("pve", "fixture-hardware")!;
  const reading = { ...readSmartCounters(null), node: "pve", label: "Vault disk", verdict: "passed" as const, reallocated: 8, pending: 0 };
  const flags = { reallocated: true, pending: true, uncorrectable: true, health: true };
  const sample = (step: number, data: typeof reading | (Omit<typeof reading, "reallocated"> & { reallocated: null })) => {
    const at = new Date(now.getTime() + step * 3_600_000);
    return ingestObservations(SMART_SOURCE, {
      previousCheckpoint: step === 1 ? null : String(step - 1), checkpoint: String(step), replay: false,
      observations: [{ kind: "disk.smart-reading", resourceId: id, linkedResourceId: resourceId, eventId: `smart-${step}`, observedAt: at.toISOString(), reading: data, flags }],
    }, at);
  };
  await sample(1, reading);
  assert.equal((await listIncidents({ sourceId: SMART_SOURCE, state: "active" })).length, 0);
  assert.equal((await readIncident(link.id))?.linkedSmart?.resourceId, id);
  await sample(2, { ...reading, reallocated: null });
  await sample(3, { ...reading, reallocated: 9 });
  const [warning] = await listIncidents({ sourceId: SMART_SOURCE, state: "active" });
  assert.equal(warning.kind, "disk.smart");
  await sample(4, { ...reading, reallocated: 9, pending: 1 });
  const [critical] = await listIncidents({ sourceId: SMART_SOURCE, state: "active" });
  assert.equal(critical.id, warning.id);
  assert.equal(critical.severity, "error");
  await sample(5, { ...reading, reallocated: 9 });
  assert.equal((await listIncidents({ sourceId: SMART_SOURCE, state: "recovered" }))[0].id, warning.id);
  assert.equal((await readIncident(link.id))?.recoveredAt, null);
  assert.deepEqual((await readSmartHistory(id))?.history.map(row => row.reading.reallocated), [9, 9, 9, null, 8]);
});

test("SMART collector reads scoped Proxmox endpoints and stores derived disk identity and raw counters", async (t) => {
  const hardware = "fixture-serial-do-not-store";
  const seen: string[] = [];
  const stub = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    seen.push(path);
    response.setHeader("content-type", "application/json");
    if (path.endsWith("/nodes")) return response.end(JSON.stringify({ data: [{ node: "fixture-pve" }] }));
    if (path.endsWith("/disks/list")) return response.end(JSON.stringify({ data: [{ devpath: "/dev/sdb", model: "Test HDD", serial: hardware, health: "UNKNOWN" }] }));
    if (path.endsWith("/disks/smart")) return response.end(JSON.stringify({ data: { health: "PASSED", attributes: [{ id: 5, raw: "8", value: 100 }, { id: 199, raw: "3" }] } }));
    return response.writeHead(404).end("{}");
  });
  stub.listen(0, "127.0.0.1");
  await once(stub, "listening");
  const address = stub.address();
  assert.ok(address && typeof address !== "string");
  const env = { PROXMOX_URL: `http://127.0.0.1:${address.port}`, PROXMOX_TOKEN_ID: "fixture@pve!test", PROXMOX_TOKEN_SECRET: "fixture", PROXMOX_VERIFY_TLS: "false" };
  for (const [key, value] of Object.entries(env)) {
    const prior = process.env[key];
    process.env[key] = value;
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
  }
  t.after(async () => {
    stub.closeAllConnections();
    await new Promise<void>((resolve, reject) => stub.close(error => error ? reject(error) : resolve()));
    await prisma.$disconnect();
  });
  await collectSmartReadings();
  const diskId = stableDiskId("fixture-pve", hardware)!;
  const disk = await readSmartHistory(diskId);
  assert.equal(disk?.reading.verdict, "passed");
  assert.equal(disk?.reading.selfTest, "unknown");
  assert.equal(disk?.reading.reallocated, 8);
  assert.equal(disk?.reading.interfaceErrors, 3);
  assert.equal(JSON.stringify(disk).includes(hardware), false);
  assert.deepEqual(seen, ["/api2/json/nodes", "/api2/json/nodes/fixture-pve/disks/list", "/api2/json/nodes/fixture-pve/disks/smart"]);
});

test("mount coverage reports unlinked readings and configured mounts without samples", () => {
  const mounts = [
    { sourceId: "vm", resourceId: "root", reading: { path: "/" } },
    { sourceId: "vm", resourceId: "vault", reading: { path: "/vault" } },
    { sourceId: "other-vm", resourceId: "vault", reading: { path: "/vault" } },
  ];
  const mapping = { disk: { sourceId: "pve", resourceId: "disk" }, mount: { sourceId: "vm", resourceId: "vault" } };
  const missing = { ...mapping, mount: { sourceId: "vm", resourceId: "shares" } };
  const coverage = diskMountCoverage(mounts, JSON.stringify([mapping, missing, missing]));
  assert.deepEqual(coverage.unlinked, [mounts[2]]);
  assert.deepEqual(coverage.unobserved, [missing.mount]);
  assert.equal(coverage.invalid, false);
  assert.equal(diskMountCoverage(mounts, "{").invalid, true);
  assert.deepEqual(diskMountCoverage(mounts, undefined).unlinked, mounts.slice(1));
});

test("Docker restart notifications include the container and host on Windows and macOS", async (t) => {
  t.after(() => prisma.$disconnect());
  const now = new Date();
  const user = await prisma.user.create({
    data: { login: "desktop-alert-admin", name: "Desktop Alert Admin", role: "admin", locale: "en" },
  });
  const capabilities = JSON.stringify([{ name: "notification.receive", version: 1, constraints: {} }]);
  const devices = await Promise.all(["windows", "macos"].map(platform => prisma.linkDevice.create({
    data: {
      userId: user.id, name: platform, platform, platformVersion: "1", appVersion: "1",
      publicKey: "", credentialHash: `desktop-alert-${platform}`,
      capabilities, approvedCapabilities: capabilities,
    },
  })));
  const container = {
    id: "desktop-alert-container", name: "media-worker", hostKey: "nas",
    hostLabel: "Home NAS", state: "running", health: "healthy",
  };
  await recordDockerPoll([{ ...container, status: "Up 3 hours" }], new Date(now.getTime() - 60_000));
  await recordDockerPoll([{ ...container, status: "Up 5 seconds" }], now);
  const resourceId = `container:${createHash("sha256").update(JSON.stringify([container.hostKey, container.name])).digest("hex").slice(0, 24)}`;
  const [incident] = await listIncidents({ sourceId: DOCKER_SOURCE, resourceId });

  await dispatchIncidentTransitions(now, async message => {
    if (message.url !== `/monitoring/incidents/${incident.id}`) throw new Error("Unrelated notification");
    return notify({ ...message, channels: ["link"], respectQuietHours: false });
  });

  for (const device of devices) {
    const rows = await prisma.linkDeviceEvent.findMany({
      where: { deviceId: device.id, kind: "notification.deliver" },
    });
    assert.equal(rows.length, 1, device.platform);
    const payload = parseLinkNotificationPayload(rows[0].payload);
    assert.match(payload?.title ?? "", /^(Container restarted|Контейнер перезапустился)$/);
    assert.equal(payload?.body, "media-worker · Home NAS");
    assert.equal(payload?.url, `/monitoring/incidents/${incident.id}`);
  }
});

test("Infrastructure alerts identify the rebooted host, unavailable service and storage pool usage", () => {
  const availability = { kind: "availability.sample", facts: JSON.stringify({
    target: "docker-api", label: "Home NAS", status: "access-denied",
  }) };
  const alert = { title: "Incident opened", body: "Docker API" };
  assert.deepEqual(incidentMessageDetails(alert, "availability.docker-api", "en", availability), {
    title: "Incident opened", body: "Docker API · Home NAS · Access denied",
  });
  assert.equal(incidentMessageDetails(alert, "availability.node", "en", availability), undefined);

  const boot = { kind: "host.boot", facts: JSON.stringify({
    label: "storage-vm", seenAt: 1_800_000_060_000, bootAt: 1_800_000_000_000,
  }) };
  assert.deepEqual(incidentMessageDetails({ title: "Хост Linux перезагрузился", body: "Подробности в журнале HomePlace" },
    "host.boot", "ru", boot), { title: "Хост Linux перезагрузился", body: "storage-vm" });

  const pool = { kind: "storage.thin-pool-sample:metadata", facts: JSON.stringify({
    resourceId: "thin-pool:" + "a".repeat(32), label: "pve · storage/pool",
    data: { used: 40 * 1024 ** 3, total: 100 * 1024 ** 3 },
    metadata: { used: 9 * 1024 ** 3, total: 10 * 1024 ** 3 },
  }) };
  const poolAlert = { title: "Incident opened", body: "Thin pool metadata space is low" };
  assert.deepEqual(incidentMessageDetails(poolAlert, "storage.thin-pool-metadata", "en", pool), {
    title: poolAlert.title, body: "pve · storage/pool\nMetadata · 90.0% · 9.0 GiB / 10.0 GiB",
  });
  assert.equal(incidentMessageDetails(poolAlert, "storage.thin-pool-data", "en", pool), undefined);
});

test("SMART notifications show the measured disk evidence and preserve zero counters", () => {
  const reading = {
    node: "pve", label: "Vault SSD", verdict: "passed", selfTest: "unknown",
    reallocated: null, pending: 0, uncorrectable: null, interfaceErrors: 4, mediaErrors: null,
    errorLogEntries: null, temperature: 38, wearPercent: 92,
  };
  const alert = { title: "Incident opened", body: "SMART" };
  const observation = { kind: "disk.smart-reading", facts: JSON.stringify(reading) };
  assert.deepEqual(incidentMessageDetails(alert, "disk.smart", "en", observation), {
    title: "Incident opened",
    body: "Vault SSD · pve\nPending sectors 0 · Interface errors 4 · NVMe endurance used 92%\nSMART · Passed",
  });
  const invalid = { ...observation, facts: JSON.stringify({ ...reading, label: "https://host/?token=secret" }) };
  assert.equal(incidentMessageDetails(alert, "disk.smart", "en", invalid), undefined);
});

test("collector notifications identify the source and its last successful report", () => {
  const message = { title: "Incident opened", body: "Linux collector data delivery" };
  const evidence = {
    resourceId: "nas-kernel", kind: "source.heartbeat",
    facts: JSON.stringify({ status: "missing", lastSuccessAt: "2026-09-13T04:05:00Z" }),
  };
  assert.deepEqual(incidentMessageDetails(message, "source.heartbeat", "en", evidence), {
    title: "Collector stopped reporting",
    body: "nas-kernel\nLast report · 2026-09-13 04:05 UTC",
  });
  const restored = { ...evidence, facts: JSON.stringify({ status: "receiving", lastSuccessAt: "2026-09-13T04:12:00Z" }) };
  assert.deepEqual(incidentMessageDetails(message, "source.heartbeat", "ru", restored), {
    title: "Сборщик снова отправляет данные",
    body: "nas-kernel\nПоследний отчёт · 2026-09-13 04:12 UTC",
  });
});

test("network alerts distinguish DNS, gateway failures and a responding service", () => {
  const evidence = (kind: string, status?: number) => ({
    kind: "network.observation",
    facts: JSON.stringify({ label: "Media library", kind, status }),
  });
  const opened = { title: "Incident opened", body: "Open the HomePlace incident journal for details" };
  assert.deepEqual(incidentMessageDetails(opened, "network.http", "en", evidence("dns")), {
    title: "Incident opened", body: "Media library · DNS lookup failed",
  });
  assert.deepEqual(incidentMessageDetails(opened, "network.http", "en", evidence("http-gateway", 502)), {
    title: "Incident opened", body: "Media library · Gateway or proxy error · HTTP 502",
  });
  const recovered = { ...opened, title: "Incident recovered" };
  assert.deepEqual(incidentMessageDetails(recovered, "network.http", "en", evidence("http-response", 204)), {
    title: "Incident recovered", body: "Media library · HTTP response · HTTP 204",
  });
});

test("disk alerts show the observed connection state and affected resource", () => {
  const context = { sourceId: "nas-kernel", resourceId: "vault-disk", facts: "{}" };
  const lost = { title: "Incident opened", body: "Disk connection" };
  assert.deepEqual(incidentMessageDetails(lost, "disk.link", "en", { ...context, kind: "disk.link-lost" }), {
    title: "SATA connection lost", body: "vault-disk · nas-kernel",
  });
  assert.deepEqual(incidentMessageDetails(lost, "disk.link", "ru", { ...context, kind: "disk.link-recovered" }), {
    title: "Связь SATA восстановлена", body: "vault-disk · nas-kernel",
  });
  const writeError = { title: "Disk write error", body: "Open the HomePlace incident journal for details" };
  assert.deepEqual(incidentMessageDetails(writeError, "disk.write-error", "en", { ...context, kind: "disk.write-error" }), {
    title: "Disk write error", body: "vault-disk · nas-kernel",
  });
  assert.equal(incidentMessageDetails(lost, "disk.link", "en", { ...context, kind: "disk.link-lost", resourceId: "invalid/resource" }), undefined);
});

test("mount notifications distinguish a missing mount, a wrong filesystem and recovery", () => {
  const reading: FilesystemReading = {
    path: "/vault", mountState: "missing", backingMount: "/", totalBytes: null,
    availableBytes: null, totalInodes: null, availableInodes: null, warnAvailableBytes: 1024 ** 3,
    warnUsedPercent: 90, dependents: [], startupDependents: [],
  };
  const evidence = (sample: FilesystemReading) => ({
    kind: "filesystem.sample", sourceId: "nas-kernel", facts: JSON.stringify(sample),
  });
  const alert = { title: "Incident opened", body: "Disk mount" };
  assert.deepEqual(incidentMessageDetails(alert, "filesystem.mount", "en", evidence(reading)), {
    title: "Mount missing", body: "/vault · nas-kernel\nBacking mount · /",
  });
  assert.deepEqual(incidentMessageDetails(alert, "filesystem.mount", "en",
    evidence({ ...reading, mountState: "mismatch", backingMount: "/vault" })), {
    title: "Wrong filesystem", body: "/vault · nas-kernel",
  });
  assert.deepEqual(incidentMessageDetails({ ...alert, title: "Incident recovered" }, "filesystem.mount", "ru",
    evidence({ ...reading, mountState: "matched", backingMount: "/vault" })), {
    title: "Точка монтирования восстановлена", body: "/vault · nas-kernel",
  });
});
