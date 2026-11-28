import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { updateSampleProblem } from "./sampleProblems";

export const SOURCE_HEARTBEAT_KIND = "source.heartbeat";
export const SOURCE_STALE_MS = 5 * 60_000;

export function decodeSourceHeartbeat(facts: string) {
  try {
    const reading = JSON.parse(facts);
    if ((reading?.status === "missing" || reading?.status === "receiving") &&
        typeof reading.lastSuccessAt === "string" && Number.isFinite(Date.parse(reading.lastSuccessAt))) {
      return { status: reading.status as "missing" | "receiving", lastSuccessAt: new Date(reading.lastSuccessAt) };
    }
  } catch { /* Missing evidence is shown as unknown. */ }
  return null;
}

async function recordHeartbeat(
  tx: Prisma.TransactionClient, sourceId: string, status: "missing" | "receiving", at: Date, lastSuccess: Date,
) {
  const scope = { sourceId, resourceId: sourceId, kind: SOURCE_HEARTBEAT_KIND };
  const active = await tx.infrastructureIncident.findFirst({
    where: { ...scope, recoveredAt: null }, select: { startedAt: true },
  });
  if (status === "missing" ? !!active : !active || active.startedAt > at) return;

  const eventId = randomUUID();
  await tx.monitorObservation.create({ data: {
    ...scope, eventId, observedAt: at, ingestedAt: at,
    facts: JSON.stringify({ status, lastSuccessAt: lastSuccess.toISOString() }),
  } });
  await updateSampleProblem(tx, {
    scope, eventId, state: status === "missing" ? "problem" : "ok",
    observedAt: at, severity: "warn", alertable: true,
  });
}

export async function checkSourceHeartbeats(ids: string[], now: Date) {
  if (!ids.length) return;
  await prisma.$transaction(async tx => {
    const sources = await tx.monitorSource.findMany({
      where: { id: { in: ids }, lastSuccessAt: { lte: new Date(now.getTime() - SOURCE_STALE_MS) } },
      select: { id: true, lastSuccessAt: true },
    });
    for (const source of sources) {
      if (source.lastSuccessAt) await recordHeartbeat(tx, source.id, "missing", now, source.lastSuccessAt);
    }
  });
}

export async function recoverSourceHeartbeat(tx: Prisma.TransactionClient, sourceId: string, at: Date) {
  await recordHeartbeat(tx, sourceId, "receiving", at, at);
}
