import "server-only";
import { randomUUID } from "node:crypto";
import { settings } from "../config";
import { prisma } from "../db";
import { arrConfig, readArrQueue } from "../services";
import { decodeMediaQueueEvidence, mediaQueueEvidence, mediaQueueResource, type MediaQueueEvidence } from "./mediaQueuePolicy";
import { updateSampleProblem } from "./sampleProblems";

export const MEDIA_QUEUE_SOURCE = "internal:media-queue";
const POLL_MS = 120_000;
export const MEDIA_QUEUE_STALE_MS = 3 * POLL_MS;
let timer: ReturnType<typeof setInterval> | undefined;
let running = false;

async function readQueues() {
  const instances = (await arrConfig()).filter(row => ["sonarr", "radarr"].includes(row.kind) && row.apiKey).slice(0, 10);
  const output = new Map<string, MediaQueueEvidence>();
  for (const instance of instances) {
    const service = instance.kind === "sonarr" ? "sonarr" : "radarr";
    for (const row of await readArrQueue(instance)) {
      const resourceId = mediaQueueResource(service, instance.url, row);
      if (resourceId && !output.has(resourceId)) output.set(resourceId, mediaQueueEvidence(service, instance.label, row));
    }
  }
  return output;
}

export async function collectMediaQueue(at?: Date) {
  const observations = await readQueues();
  if (!observations.size) return;
  const now = at ?? new Date();
  const active = await prisma.infrastructureIncident.findMany({
    where: { sourceId: MEDIA_QUEUE_SOURCE, kind: "media.queue", recoveredAt: null },
    select: { resourceId: true, lastObservedAt: true },
  });
  const existing = new Map(active.map(row => [row.resourceId, row.lastObservedAt]));
  const actionable = [...observations].filter(([resourceId, reading]) => {
    const previous = existing.get(resourceId);
    if (previous && previous >= now) return false;
    if (reading.state === "download-failed" || reading.state === "import-blocked") return true;
    return previous && ["downloading", "importing", "imported"].includes(reading.state);
  });
  for (let offset = 0; offset < actionable.length; offset += 40) {
    await prisma.$transaction(async tx => {
      await tx.monitorSource.upsert({ where: { id: MEDIA_QUEUE_SOURCE }, create: { id: MEDIA_QUEUE_SOURCE }, update: {} });
      for (const [resourceId, reading] of actionable.slice(offset, offset + 40)) {
        const identity = { sourceId: MEDIA_QUEUE_SOURCE, resourceId };
        const scope = { ...identity, kind: "media.queue" };
        const state = reading.state === "download-failed" || reading.state === "import-blocked" ? "problem" : "ok";
        const current = await tx.infrastructureIncident.findFirst({ where: { ...scope, recoveredAt: null } });
        if ((current && current.lastObservedAt >= now) || (state === "ok" && !current)) continue;
        const facts = JSON.stringify(reading);
        const previous = current && await tx.monitorObservation.findFirst({
          where: { ...identity, kind: "media.queue-observation", observedAt: { gte: current.startedAt } },
          orderBy: { observedAt: "desc" }, select: { facts: true },
        });
        const eventId = randomUUID();
        if (state === "ok" || previous?.facts !== facts) await tx.monitorObservation.create({ data: {
          ...identity, kind: "media.queue-observation", eventId, observedAt: now, ingestedAt: now, facts,
        } });
        await updateSampleProblem(tx, { scope, state, eventId, observedAt: now, severity: "warn", alertable: true });
      }
    });
  }
}

export async function mediaIncidentLabels(eventIds: string[]) {
  if (!eventIds.length) return new Map<string, string>();
  const rows = await prisma.monitorObservation.findMany({
    where: { sourceId: MEDIA_QUEUE_SOURCE, eventId: { in: eventIds } }, select: { eventId: true, facts: true },
  });
  return new Map(rows.flatMap(row => {
    const details = decodeMediaQueueEvidence(row.facts);
    return details ? [[row.eventId, `${details.label} · ${details.instance}`] as const] : [];
  }));
}

async function poll() {
  if (running) return;
  running = true;
  try { await collectMediaQueue(); }
  catch { console.error("Media queue observation failed"); }
  finally { running = false; }
}

export function startMediaQueueCollector() {
  if (timer || !settings.monitorEnabled()) return;
  setTimeout(() => void poll(), 30_000).unref();
  timer = setInterval(() => void poll(), POLL_MS);
  timer.unref();
}
