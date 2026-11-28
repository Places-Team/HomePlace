import "server-only";
import { randomUUID } from "node:crypto";
import { prisma } from "../db";
import { queryRange } from "../prometheus";
import { assessHostPressure, decodeHostPressure, PRESSURE_SERIES_LABEL, PRESSURE_WINDOW_MINUTES, pressureSignals, pressureTypes, type HostPressure, type PressureType } from "./hostPressurePolicy";
import { updateSampleProblem } from "./sampleProblems";

const signals = Object.values(pressureSignals);

async function recordHostPressure(type: PressureType, samples: readonly HostPressure[], now: Date) {
  if (!samples.length) return;
  const { sourceId, kind, sampleKind } = pressureSignals[type];
  const scopeBase = { sourceId, kind };
  await prisma.$transaction(async tx => {
    await tx.monitorSource.upsert({ where: { id: sourceId }, create: { id: sourceId }, update: {} });
    for (const { resourceId, reading, observedAt, state } of samples) {
      const scope = { ...scopeBase, resourceId };
      const latest = await tx.infrastructureIncident.findFirst({ where: scope, orderBy: { lastObservedAt: "desc" } });
      if ((latest && latest.lastObservedAt >= observedAt) || (state === "ok" && (!latest || latest.recoveredAt))) continue;
      const eventId = randomUUID();
      const changed = await updateSampleProblem(tx, { scope, state, eventId, observedAt, severity: "warn", alertable: true });
      if (changed) await tx.monitorObservation.create({ data: {
        ...scope, kind: sampleKind, eventId, observedAt, ingestedAt: now, facts: JSON.stringify(reading),
      } });
    }
  });
}

function pressureQuery(type: PressureType, jobMatcher: string) {
  const up = `up{job=~${jobMatcher}}`;
  const signal = pressureSignals[type];
  if ("operationsMetric" in signal) {
    const labels = `{job=~${jobMatcher},device!="",device!~"^(loop|ram|fd|sr).*"}`;
    const timeSpent = `${signal.metric}${labels}`;
    const operations = `${signal.operationsMetric}${labels}`;
    const operationRate = `rate(${operations}[2m])`;
    const latency = [
      `(rate(${timeSpent}[2m]) / (${operationRate} >= 1))`,
      `((time() - timestamp(${timeSpent})) < 90)`,
      `((time() - timestamp(${operations})) < 90)`,
    ].join(" and ");
    const live = `(${up} == 1) and ((time() - timestamp(${up})) < 90)`;
    return `label_replace((${latency}) and ignoring(device) (${live}), "${PRESSURE_SERIES_LABEL}", "${type}", "job", ".+")`;
  }
  const metric = `${signal.metric}{job=~${jobMatcher}}`;
  const fresh = [
    `rate(${metric}[2m])`, `(${up} == 1)`,
    `((time() - timestamp(${up})) < 90)`, `((time() - timestamp(${metric})) < 90)`,
  ].join(" and ");
  return `label_replace(${fresh}, "${PRESSURE_SERIES_LABEL}", "${type}", "job", ".+")`;
}

export async function collectHostPressure(jobMatcher: string, now = new Date()) {
  const expression = pressureTypes.map(type => pressureQuery(type, jobMatcher)).join(" or ");
  const end = Math.floor(now.getTime() / 60_000) * 60_000;
  const data = await queryRange(expression, PRESSURE_WINDOW_MINUTES, PRESSURE_WINDOW_MINUTES, end);
  const samples = data.flatMap(row => assessHostPressure(row, end) ?? []);
  for (const type of pressureTypes) {
    await recordHostPressure(type, samples.filter(row => row.type === type && row.state !== "unknown").slice(0, 200), now);
  }
}

export async function hostPressureLabels(eventIds: string[]) {
  if (!eventIds.length) return new Map<string, string>();
  const events = await prisma.monitorObservation.findMany({
    where: { sourceId: { in: signals.map(signal => signal.sourceId) }, eventId: { in: eventIds } },
    select: { eventId: true, facts: true },
  });
  return new Map(events.flatMap(event => {
    const reading = decodeHostPressure(event.facts);
    return reading ? [[event.eventId, reading.label]] : [];
  }));
}
