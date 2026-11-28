import "server-only";
import { randomUUID } from "node:crypto";
import { prisma } from "../db";
import { proxmoxThinPools } from "../proxmox";
import { updateSampleProblem } from "./sampleProblems";
import { assessThinPool, decodeThinPool, THIN_POOL_SAMPLE, thinPoolKinds, type ThinPoolReading } from "./thinPoolPolicy";

export const THIN_POOL_SOURCE = "internal:pve-thin-pools";
const PREFIX = "monitoring.thin-pool:";
const STALE_MS = 12 * 60_000;

export async function recordThinPools(readings: readonly ThinPoolReading[], observedAt: Date) {
  if (!readings.length) return;
  await prisma.$transaction(async tx => {
    await tx.monitorSource.upsert({ where: { id: THIN_POOL_SOURCE }, create: { id: THIN_POOL_SOURCE }, update: {} });
    for (const pool of readings) {
      const key = PREFIX + pool.resourceId;
      const previous = await tx.setting.findUnique({ where: { key }, select: { updatedAt: true } });
      if (previous && previous.updatedAt >= observedAt) continue;
      const value = JSON.stringify(pool);
      await tx.setting.upsert({
        where: { key }, create: { key, value, updatedAt: observedAt }, update: { value, updatedAt: observedAt },
      });
      const eventId = randomUUID();
      const sourceId = THIN_POOL_SOURCE;
      const resourceId = pool.resourceId;
      for (const dimension of ["data", "metadata"] as const) {
        const result = await updateSampleProblem(tx, {
          scope: { sourceId, resourceId, kind: thinPoolKinds[dimension] },
          ...assessThinPool(pool[dimension], dimension), eventId: `${eventId}:${dimension}`, observedAt, alertable: true,
        });
        if (!result) continue;
        await tx.monitorObservation.create({ data: {
          sourceId, resourceId, eventId: `${eventId}:${dimension}`,
          kind: `${THIN_POOL_SAMPLE}:${dimension}`, observedAt, ingestedAt: observedAt, facts: value,
        } });
      }
    }
  });
}

export async function collectThinPools(nodes: readonly string[], now: Date) {
  const readings = await proxmoxThinPools(nodes);
  await recordThinPools(readings, now);
}

export async function listThinPools(now: Date) {
  const rows = await prisma.setting.findMany({
    where: { key: { startsWith: PREFIX } }, orderBy: [{ updatedAt: "desc" }, { key: "asc" }], take: 100,
  });
  return rows.flatMap(row => {
    const pool = decodeThinPool(row.value);
    return pool ? [{ ...pool, observedAt: row.updatedAt, stale: now.getTime() - row.updatedAt.getTime() >= STALE_MS }] : [];
  });
}
