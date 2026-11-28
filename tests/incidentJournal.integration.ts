import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { prisma } from "../src/lib/db";
import { CheckpointConflict, ingestObservations, journalCoverage, listIncidents, readIncident } from "../src/lib/incidents/journal";
import { POST } from "../src/app/api/monitoring/sources/[id]/observations/route";
import type { FilesystemReading } from "../src/lib/incidents/hostSources";
import { listAvailability } from "../src/lib/incidents/availability";
import type { AvailabilityReading } from "../src/lib/incidents/availabilityPolicy";
import { proxmoxAvailability } from "../src/lib/proxmox";

const sourceId = "test-pve";
const now = new Date("2026-11-26T18:12:00Z");
const resourceId = "disk:vault";
const loss = { eventId: "a", resourceId, kind: "disk.link-lost", observedAt: "2026-11-26T18:10:00.000Z" } as const;
const recovery = { eventId: "b", resourceId, kind: "disk.link-recovered", observedAt: "2026-11-26T18:10:01.000Z" } as const;
const smart = { eventId: "c", resourceId, kind: "disk.smart", observedAt: "2026-11-26T18:11:00.000Z", verdict: "passed" } as const;

test("commits evidence and checkpoints atomically", async (t) => {
  t.after(() => prisma.$disconnect());
  await prisma.monitorSource.create({ data: { id: sourceId } });
  const initial = { previousCheckpoint: null, checkpoint: "c1", replay: true, observations: [recovery] };
  assert.equal((await ingestObservations(sourceId, initial, now)).inserted, 1);
  const replay = { previousCheckpoint: "c1", checkpoint: "c2", replay: true, observations: [smart, loss, recovery] };
  assert.equal((await ingestObservations(sourceId, replay, now)).inserted, 2);
  const [result] = await listIncidents({});
  assert.equal(result.recoveredAt?.toISOString(), recovery.observedAt);
  assert.equal(result.status, "recovered");

  await prisma.$disconnect();
  assert.equal((await ingestObservations(sourceId, replay, now)).inserted, 0);
  assert.equal((await listIncidents({}))[0].id, result.id);
  assert.equal((await listIncidents({ state: "active" })).length, 0);
  assert.equal((await listIncidents({ state: "recovered" }))[0].id, result.id);
  assert.equal((await readIncident(result.id))?.timeline.length, 2);
  assert.equal(await prisma.monitorObservation.count(), 3);

  await assert.rejects(ingestObservations(sourceId, { ...initial, checkpoint: "stale" }, now), CheckpointConflict);
  const broken = { previousCheckpoint: "c2", checkpoint: "c3", replay: false, observations: [
    { ...loss, eventId: "d" }, { ...loss, observedAt: recovery.observedAt },
  ] };
  await assert.rejects(ingestObservations(sourceId, broken, now), CheckpointConflict);
  assert.equal(await prisma.monitorObservation.count(), 3);
  assert.equal((await prisma.monitorSource.findUniqueOrThrow({ where: { id: sourceId } })).checkpoint, "c2");
  assert.equal(await prisma.incidentTransition.count({ where: { deliveryState: "pending" } }), 0);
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
