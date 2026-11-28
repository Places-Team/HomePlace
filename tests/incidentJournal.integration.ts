import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { prisma } from "../src/lib/db";
import { CheckpointConflict, ingestObservations, journalCoverage, listIncidents, readIncident } from "../src/lib/incidents/journal";
import { POST } from "../src/app/api/monitoring/sources/[id]/observations/route";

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
