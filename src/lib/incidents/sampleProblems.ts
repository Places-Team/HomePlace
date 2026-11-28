import type { Prisma } from "@prisma/client";

type SampleProblem = {
  scope: { sourceId: string; resourceId: string; kind: string };
  state: "problem" | "ok" | "unknown";
  eventId: string;
  observedAt: Date;
  severity: "error" | "warn";
  alertable: boolean;
};

export async function updateSampleProblem(tx: Prisma.TransactionClient, problem: SampleProblem) {
  const { scope, state, eventId, observedAt, severity, alertable } = problem;
  if (state === "unknown") return false;
  const active = await tx.infrastructureIncident.findFirst({ where: { ...scope, recoveredAt: null } });
  if (state === "ok" && !active) return false;
  const worsened = !!active && state === "problem" && active.severity === "warn" && severity === "error";
  if (state === "problem" && active) {
    await tx.infrastructureIncident.update({ where: { id: active.id }, data: { lastObservedAt: observedAt, ...(worsened ? { severity } : {}) } });
    if (!worsened) return false;
  }
  const incident = worsened ? active : active
    ? await tx.infrastructureIncident.update({ where: { id: active.id }, data: {
      lastObservedAt: observedAt, recoveredAt: observedAt, recoveryEventId: eventId,
    } })
    : await tx.infrastructureIncident.create({ data: {
      ...scope, openingEventId: eventId, startedAt: observedAt, lastObservedAt: observedAt,
      occurrences: 1, severity, impact: "unknown",
    } });
  if (active) {
    await tx.incidentTransition.updateMany({
      where: { incidentId: incident.id, kind: { in: worsened ? ["opened"] : ["opened", "worsened"] }, deliveryState: "pending" }, data: { deliveryState: "suppressed" },
    });
  }
  await tx.incidentTransition.create({ data: {
    incidentId: incident.id, eventId, kind: worsened ? "worsened" : active ? "recovered" : "opened",
    observedAt, deliveryState: alertable ? "pending" : "suppressed",
  } });
  return true;
}
