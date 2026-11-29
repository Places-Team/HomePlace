import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { settings } from "../config";
import { prisma } from "../db";
import { notify } from "../notify";
import { incidentMessageDetails } from "./messageDetails";
import { incidentDeliveryDecision, incidentMessage, nextDeliveryAttempt } from "./notificationPolicy";

const DEFAULT_CHANNELS = ["push", "link", "telegram"] as const;
const DOCKER_CHANNELS = [...DEFAULT_CHANNELS, "ntfy", "webhook", "email"] as const;
type IncidentChannel = typeof DOCKER_CHANNELS[number];
let timer: ReturnType<typeof setInterval> | undefined;
let running = false;

function remainingChannels(value: string | null, docker: boolean): IncidentChannel[] {
  const channels = docker ? DOCKER_CHANNELS : DEFAULT_CHANNELS;
  if (value === null) return [...channels];
  const pending = new Set(value.split(","));
  return channels.filter(channel => pending.has(channel));
}

export async function dispatchIncidentTransitions(now: Date, send = notify) {
  const due = {
    OR: [
      { deliveryState: "pending", OR: [{ retryAt: null }, { retryAt: { lte: now } }] },
      { deliveryState: "delivering", leaseUntil: { lte: now } },
    ],
  };
  const batch = await prisma.incidentTransition.findMany({ where: due, orderBy: [{ observedAt: "asc" }, { eventId: "asc" }], take: 10 });
  for (const transition of batch) {
    const { incidentId, eventId, kind } = transition;
    const key = { incidentId, eventId, kind };
    const claimToken = randomUUID();
    const claimed = await prisma.incidentTransition.updateMany({ where: { ...key, ...due }, data: {
      claimToken, deliveryState: "delivering", leaseUntil: new Date(Math.max(now.getTime(), Date.now()) + 120_000),
    } });
    if (!claimed.count) continue;
    const finish = (deliveryState: string, retryAt: Date | null = null, attempts = transition.attempts, channelsLeft = transition.channelsLeft) =>
      prisma.incidentTransition.updateMany({ where: { ...key, claimToken }, data: { deliveryState, retryAt, attempts, channelsLeft, claimToken: null, leaseUntil: null } });
    const incident = await prisma.infrastructureIncident.findUnique({ where: { id: incidentId } });
    if (!incident) continue;
    const decision = incidentDeliveryDecision({ ...transition, incident }, now, process.env.HOMEPLACE_INCIDENT_MAINTENANCE);
    if (decision !== "deliver") {
      await finish(decision);
      continue;
    }

    const docker = incident.kind.startsWith("docker.") || incident.kind === "availability.docker-api";
    let channels = remainingChannels(transition.channelsLeft, docker);
    let quiet = false;
    try {
      const recipients = await prisma.user.findMany({ where: { disabled: false, role: { in: ["owner", "admin"] } }, select: { id: true, locale: true } });
      if (!recipients.length) {
        await finish("suppressed");
        continue;
      }
      const severity = kind === "recovered" || kind === "restart" ? "info" : incident.severity === "error" ? "error" : "warn";
      const identity = JSON.stringify([incidentId, eventId, kind]);
      const link = `/monitoring/incidents/${encodeURIComponent(incidentId)}`;
      const observation = await prisma.monitorObservation.findUnique({
        where: { sourceId_eventId: { sourceId: incident.sourceId, eventId } },
        select: { resourceId: true, kind: true, facts: true },
      });
      const evidence = observation?.resourceId === incident.resourceId ? observation : null;
      await prisma.$transaction(recipients.map(user => {
        const id = `incident-${createHash("sha256").update(JSON.stringify([identity, user.id])).digest("hex")}`;
        const base = incidentMessage(kind, user.locale, incident.kind);
        const message = incidentMessageDetails(base, incident.kind, user.locale, evidence) ?? base;
        return prisma.event.upsert({ where: { id }, update: {}, create: {
          id, userId: user.id, type: "incident", severity, title: message.title, detail: message.body, actor: incidentId,
        } });
      }));
      const locale = settings.defaultLocale();
      const message = incidentMessage(kind, locale, incident.kind);
      const result = await send({
        ...message,
        telegramMessage: channels.includes("telegram") ? incidentMessageDetails(message, incident.kind, locale, evidence) : undefined,
        url: link, tag: `incident:${incidentId}`, type: docker ? "container" : "incident", severity, urgent: severity === "error",
        channels, recipientUserIds: recipients.map(user => user.id),
      });
      quiet = result.quiet;
      if (!quiet) channels = result.suppressed ? [] : channels.filter(channel => result.retryChannels?.includes(channel));
    } catch {
      // A transport can fail after accepting a message. Stable tags and feed IDs limit retries to the same incident.
    }

    if (!channels.length) {
      await finish("delivered", null, transition.attempts, "");
      continue;
    }
    const next = nextDeliveryAttempt(now, transition.attempts, quiet);
    if (next) await finish("pending", next.retryAt, next.attempts, channels.join(","));
    else await finish("failed", null, transition.attempts, channels.join(","));
  }
}

async function poll() {
  if (running) return;
  running = true;
  try { await dispatchIncidentTransitions(new Date()); }
  catch { console.error("Incident notification queue failed"); }
  finally { running = false; }
}

export function startIncidentNotificationWorker() {
  if (timer || !settings.monitorEnabled()) return;
  setTimeout(() => void poll(), 7000).unref();
  timer = setInterval(() => void poll(), 15_000);
  timer.unref();
}
