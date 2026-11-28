import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db";
import { HTTP_PROBE_KINDS, type HttpProbeResult } from "../httpProbe";
import { updateSampleProblem } from "./sampleProblems";

export const HTTP_SOURCE = "internal:http";
const evidenceSchema = z.object({
  label: z.string().min(1).max(128).regex(/^[\p{L}\p{N} ._()+-]+$/u),
  kind: z.enum(HTTP_PROBE_KINDS),
  status: z.number().int().min(100).max(599).optional(),
}).strict();

export function decodeHttpEvidence(facts: string) {
  try {
    const parsed = evidenceSchema.safeParse(JSON.parse(facts));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function recordHttpIncident(tx: Prisma.TransactionClient, item: { id: string; title: string }, result: HttpProbeResult, at: Date) {
  const identity = { sourceId: HTTP_SOURCE, resourceId: item.id };
  const scope = { ...identity, kind: "network.http" };
  const active = await tx.infrastructureIncident.findFirst({ where: { ...scope, recoveredAt: null } });
  if ((result.ok && !active) || result.kind === "missing-address" || (active && active.lastObservedAt >= at)) return;

  await tx.monitorSource.upsert({ where: { id: HTTP_SOURCE }, create: { id: HTTP_SOURCE }, update: {} });
  const sample = { label: item.title, kind: result.kind, status: result.status };
  const parsed = evidenceSchema.safeParse(sample);
  const facts = JSON.stringify(parsed.success ? parsed.data : { ...sample, label: "HTTP check" });
  const previous = active && await tx.monitorObservation.findFirst({
    where: { ...identity, kind: "network.observation" }, orderBy: { observedAt: "desc" }, select: { facts: true },
  });
  const eventId = randomUUID();
  if (!active || result.ok || previous?.facts !== facts) await tx.monitorObservation.create({
    data: { ...identity, eventId, kind: "network.observation", observedAt: at, ingestedAt: at, facts },
  });
  // Existing uptime alerts provide debounce and delivery. The journal keeps brief failures too.
  await updateSampleProblem(tx, { scope, state: result.ok ? "ok" : "problem", severity: "warn", eventId, observedAt: at, alertable: false });
}

export async function httpIncidentLabels(eventIds: string[]) {
  if (!eventIds.length) return new Map<string, string>();
  const rows = await prisma.monitorObservation.findMany({
    where: { sourceId: HTTP_SOURCE, eventId: { in: eventIds } }, select: { eventId: true, facts: true },
  });
  return new Map(rows.flatMap(row => {
    const details = decodeHttpEvidence(row.facts);
    return details ? [[row.eventId, details.label] as const] : [];
  }));
}
