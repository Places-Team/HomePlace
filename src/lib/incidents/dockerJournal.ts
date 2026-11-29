import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { prisma } from "../db";
import type { Container } from "../docker";
import { dockerUptime, nextContainerIncident, observedRestart, type ContainerIncidentState, type ContainerUptimeSnapshot } from "../containerIncident";
import { updateSampleProblem } from "./sampleProblems";

export const DOCKER_SOURCE = "internal:docker";
const UPTIME_KEY = "monitor.containerUptime";
const MAX_POLL_GAP_MS = 150_000;
const LOOP_WINDOW_MS = 5 * 60_000;
const LOOP_THRESHOLD = 3;
const RESTART_ALERT_COOLDOWN_MS = 15 * 60_000;
export const DOCKER_LOOP_KIND = "docker.restart-loop";
export const DOCKER_LOOP_OBSERVATION = "docker.restart-loop-observation";
const copyLabel = z.string().min(1).max(100).regex(/^[\p{L}\p{N} ._()+-]+$/u);
const evidence = z.object({
  label: copyLabel, host: copyLabel,
  status: z.enum(["unhealthy", "stopped", "restarting", "running", "restart-observed", "replaced", "restart-loop"]),
  restartCount: z.number().int().positive().optional(),
}).strict();

type Snapshot = Pick<Container, "id" | "name" | "hostKey" | "hostLabel" | "state" | "status" | "health">;
type DockerEvidence = z.infer<typeof evidence>;

export function decodeDockerEvidence(facts: string) {
  try {
    const result = evidence.safeParse(JSON.parse(facts));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

function label(value: string, fallback: string) {
  const parsed = copyLabel.safeParse(value);
  return parsed.success ? parsed.data : fallback;
}

function containerKey({ hostKey, name }: Snapshot) {
  return `container-health:${hostKey}/${name}`;
}

export async function recordDockerPoll(containers: readonly Snapshot[], now = new Date()) {
  const ignored = new Set((process.env.HOMEPLACE_DOCKER_IGNORED ?? "").split(",").map(value => value.trim()));
  const knownStates = new Set(["running", "restarting", "exited", "dead", "created"]);
  const fresh = containers.filter(container => knownStates.has(container.state) &&
    container.health !== "starting" && !ignored.has(`${container.hostKey}/${container.name}`));
  if (!fresh.length) return;
  await prisma.$transaction(async tx => {
    const saved = await tx.setting.findUnique({ where: { key: UPTIME_KEY } });
    let uptimes: Record<string, ContainerUptimeSnapshot> = {};
    try { uptimes = (JSON.parse(saved?.value ?? "{}") as typeof uptimes | null) ?? {}; }
    catch { /* Ignore malformed historical uptime snapshots. */ }
    const recent = Object.fromEntries(Object.entries(uptimes).filter(([, value]) => value?.at >= now.getTime() - 86_400_000));
    await tx.monitorSource.upsert({
      where: { id: DOCKER_SOURCE }, create: { id: DOCKER_SOURCE, lastSuccessAt: now }, update: { lastSuccessAt: now },
    });
    const states = await tx.alertState.findMany({ where: { itemId: { startsWith: "container-health:" } } });
    const byKey = new Map(states.map(row => [row.itemId, row]));
    const active = await tx.infrastructureIncident.findMany({
      where: { sourceId: DOCKER_SOURCE, kind: "docker.container", recoveredAt: null }, select: { id: true, resourceId: true },
    });
    const activeByResource = new Map(active.map(row => [row.resourceId, row]));
    const activeLoops = new Set((await tx.infrastructureIncident.findMany({
      where: { sourceId: DOCKER_SOURCE, kind: DOCKER_LOOP_KIND, recoveredAt: null }, select: { resourceId: true },
    })).map(row => row.resourceId));

    for (const container of fresh) {
      const key = containerKey(container);
      const uptime = { id: container.id, ...dockerUptime(container.status), at: now.getTime() };
      const status: DockerEvidence["status"] = container.state === "restarting" ? "restarting"
        : container.state !== "running" ? "stopped" : container.health === "unhealthy" ? "unhealthy" : "running";
      const previous = byKey.get(key);
      if (previous && previous.updatedAt >= now) continue;
      if (!previous && status === "stopped") continue;
      const continuous = previous && (previous.state === "up" || previous.state === "down" ||
        now.getTime() - previous.updatedAt.getTime() <= MAX_POLL_GAP_MS);
      const old: ContainerIncidentState | null = continuous ? {
        state: previous.state as ContainerIncidentState["state"], since: previous.since, notifiedAt: previous.notifiedAt,
      } : null;
      const problem = status !== "running";
      const transition = nextContainerIncident(old, problem, status === "restarting", now);
      const before = recent[key];
      const restart = !problem && (transition.event === "restart" ||
        (old?.state === "up" && observedRestart(before, uptime)));
      const scope = {
        sourceId: DOCKER_SOURCE,
        resourceId: `container:${createHash("sha256").update(JSON.stringify([container.hostKey, container.name])).digest("hex").slice(0, 24)}`,
        kind: "docker.container",
      };
      const existing = activeByResource.get(scope.resourceId);
      const sameContainer = before?.id === uptime.id;
      const restarts = sameContainer ? (before.restarts ?? []).filter(time => time >= uptime.at - LOOP_WINDOW_MS && time < uptime.at) : [];
      if (sameContainer && restart) restarts.push(uptime.at);
      const loopActive = activeLoops.has(scope.resourceId);
      const loopStarted = !loopActive && sameContainer && restart && restarts.length >= LOOP_THRESHOLD;
      const loopEnded = loopActive && !problem && !restart && uptime.seconds !== null && uptime.seconds * 1000 >= LOOP_WINDOW_MS;
      if (loopStarted || loopEnded) {
        const eventId = randomUUID();
        const details: DockerEvidence = {
          label: label(container.name, "Container"), host: label(container.hostLabel, "Docker"),
          status: loopStarted ? "restart-loop" : "running",
          ...(loopStarted ? { restartCount: restarts.length } : {}),
        };
        await tx.monitorObservation.create({ data: {
          sourceId: scope.sourceId, resourceId: scope.resourceId, eventId, kind: DOCKER_LOOP_OBSERVATION,
          observedAt: now, ingestedAt: now, facts: JSON.stringify(details),
        } });
        await updateSampleProblem(tx, {
          scope: { ...scope, kind: DOCKER_LOOP_KIND }, state: loopStarted ? "problem" : "ok",
          eventId, observedAt: now, severity: "warn", alertable: true,
        });
      }
      if (transition.state.state === "down" || (status === "running" && existing) || restart) {
        const observedStatus = restart ? before && before.id !== uptime.id ? "replaced" : "restart-observed" : status;
        const details: DockerEvidence = { label: label(container.name, "Container"), host: label(container.hostLabel, "Docker"), status: observedStatus };
        const facts = JSON.stringify(details);
        const last = existing ? await tx.monitorObservation.findFirst({
          where: { sourceId: scope.sourceId, resourceId: scope.resourceId, kind: "docker.observation" },
          orderBy: { observedAt: "desc" }, select: { facts: true },
        }) : null;
        const eventId = randomUUID();
        if (restart || last?.facts !== facts) await tx.monitorObservation.create({ data: {
          sourceId: scope.sourceId, resourceId: scope.resourceId, eventId, kind: "docker.observation", observedAt: now, ingestedAt: now, facts,
        } });
        if (restart) {
          // Persist each observation even when a standalone alert is already queued
          // or was recently sent for the same service on this host.
          const recentAlert = loopActive || loopStarted ? null : await tx.infrastructureIncident.findFirst({
            where: {
              ...scope,
              kind: "docker.restart",
              startedAt: { gt: new Date(uptime.at - RESTART_ALERT_COOLDOWN_MS), lt: now },
              transitions: { some: { kind: "restart", deliveryState: { in: ["pending", "delivering", "delivered"] } } },
            },
            select: { id: true },
          });
          const incident = await tx.infrastructureIncident.create({ data: {
            ...scope, kind: "docker.restart", openingEventId: eventId, startedAt: now, lastObservedAt: now,
            recoveredAt: now, occurrences: 1, severity: "info", impact: "unknown",
          } });
          await tx.incidentTransition.create({ data: {
            incidentId: incident.id, eventId, kind: "restart", observedAt: now,
            deliveryState: loopActive || loopStarted || recentAlert ? "suppressed" : "pending",
          } });
        } else {
          await updateSampleProblem(tx, { scope, state: problem ? "problem" : "ok", eventId, observedAt: now,
            severity: "error", alertable: transition.event !== undefined || (!!existing && !problem) || !old?.notifiedAt });
          if (!existing && problem && transition.state.since < now) {
            await tx.infrastructureIncident.updateMany({ where: { ...scope, openingEventId: eventId }, data: { startedAt: transition.state.since } });
          }
        }
      }
      const values = { ...transition.state, updatedAt: now };
      await tx.alertState.upsert({ where: { itemId: key }, create: { itemId: key, ...values }, update: values });
      if (container.state === "running") recent[key] = { ...uptime, restarts };
    }
    const value = JSON.stringify(recent);
    await tx.setting.upsert({ where: { key: UPTIME_KEY }, create: { key: UPTIME_KEY, value }, update: { value } });
  }, { timeout: 15_000 });
}

export async function dockerIncidentLabels(eventIds: string[]) {
  if (!eventIds.length) return new Map<string, string>();
  const rows = await prisma.monitorObservation.findMany({
    where: { sourceId: DOCKER_SOURCE, eventId: { in: eventIds } }, select: { eventId: true, facts: true },
  });
  return new Map(rows.flatMap(row => {
    const details = decodeDockerEvidence(row.facts);
    return details ? [[row.eventId, `${details.label} · ${details.host}`] as const] : [];
  }));
}
