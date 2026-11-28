import "server-only";
import { prisma } from "./db";
import { telegramConfig } from "./integrations";
import { inQuietHours } from "./quietHours";
import { appUrl } from "./config";
import { notify } from "./notify";
import { HTTP_SOURCE } from "./incidents/httpJournal";
import { maintenanceWindow } from "./incidents/notificationPolicy";

/**
 * Turning probe results into notifications.
 *
 * The rule is deliberately dull: a tile has to stay down for the configured
 * delay before anything is sent, and exactly one message goes out per outage.
 * Most of what a home server does at 3am is restart itself successfully, and a
 * notifier that reports each of those becomes noise you learn to ignore.
 */

type Watched = { id: string; title: string; ok: boolean; error: string | null; http: boolean };
const ESCALATION_AFTER_MS = 30 * 60_000;
const ESCALATION_INTERVAL_MS = 60 * 60_000;

export async function processAlerts(current: Watched[]): Promise<void> {
  const cfg = await telegramConfig();
  // Telegram is only one delivery route. Browser push and paired devices must
  // still receive incidents when no Telegram bot is configured.
  const delaySeconds = cfg?.delaySeconds ?? 300;
  const quietHours = cfg?.quietHours ?? "";

  const states = await prisma.alertState.findMany({ where: { itemId: { in: current.map((c) => c.id) } } });
  const stateBy = new Map(states.map((s) => [s.itemId, s]));
  const now = new Date();

  for (const item of current) {
    const previous = stateBy.get(item.id);
    const state = item.ok ? "up" : "down";

    // State changed: restart the clock and forget that we notified.
    if (!previous || previous.state !== state) {
      const wasNotifiedDown = previous?.state === "down" && previous.notifiedAt !== null;
      await prisma.alertState.upsert({
        where: { itemId: item.id },
        update: { state, since: now, notifiedAt: null },
        create: { itemId: item.id, state, since: now },
      });

      // Recovery is only worth a message if the outage itself was reported —
      // otherwise it announces the end of something nobody heard about.
      if (item.ok && wasNotifiedDown && (cfg?.notifyRecovery ?? true)) {
        await deliver(`✅ <b>${escapeHtml(item.title)}</b> is back online`, quietHours, item, "up");
      }
      continue;
    }

    if (item.ok) continue;

    // A persistent outage deserves a second, clearly identified alert. Keep
    // the initial delay and hourly cap so transient reconnects stay silent.
    if (previous.notifiedAt) {
      const downForMs = now.getTime() - previous.since.getTime();
      const sinceNoticeMs = now.getTime() - previous.notifiedAt.getTime();
      if (downForMs >= ESCALATION_AFTER_MS && sinceNoticeMs >= ESCALATION_INTERVAL_MS) {
        await deliver(
          `🚨 <b>${escapeHtml(item.title)}</b> is still unavailable (${Math.floor(downForMs / 60_000)} min)\n${appUrl()}`,
          quietHours,
          item,
          "down",
          true,
        );
      }
      continue;
    }

    const downFor = (now.getTime() - previous.since.getTime()) / 1000;
    if (downFor < delaySeconds) continue;

    const detail = item.error ? `\n<code>${escapeHtml(item.error.slice(0, 200))}</code>` : "";
    const minutes = Math.round(downFor / 60);
    await deliver(
      `🔴 <b>${escapeHtml(item.title)}</b> is not responding` +
        (minutes >= 1 ? ` (${minutes} min)` : "") +
        detail +
        `\n${appUrl()}`,
      quietHours,
      item,
      "down"
    );
  }
}

/**
 * Send, unless it is quiet hours.
 *
 * During quiet hours the alert is marked as handled without a message being
 * sent, rather than queued for the morning. A pile of overnight notifications
 * arriving at 08:00 about services that already recovered is precisely the
 * noise quiet hours exist to prevent; the event feed still has the full story.
 */
async function deliver(text: string, quietHours: string, item: Watched, state: "up" | "down", escalation = false): Promise<void> {
  const itemId = item.id;
  const now = new Date();
  const incident = item.http ? await prisma.infrastructureIncident.findFirst({
    where: {
      sourceId: HTTP_SOURCE, resourceId: itemId, kind: "network.http",
      recoveredAt: state === "down" ? null : { gte: new Date(now.getTime() - 300_000), lte: now },
    },
    orderBy: { lastObservedAt: "desc" },
  }) : null;
  if (incident && ((incident.mutedUntil && incident.mutedUntil > now) ||
      maintenanceWindow(process.env.HOMEPLACE_INCIDENT_MAINTENANCE, incident, now))) return;
  const quiet = inQuietHours(quietHours);
  if (!quiet) {
    // Every configured route at once. They fail differently — push needs a
    // browser, Telegram needs the outside world, ntfy needs only the LAN — and
    // an outage is the worst moment to depend on one of them.
    const delivered = await notify({
      title: escalation ? "🚨 HomePlace: unresolved incident" : state === "down" ? "⚠ HomePlace" : "✅ HomePlace",
      body: stripHtml(text),
      severity: state === "down" ? "error" : "info",
      type: state,
      tag: `item-${itemId}`,
      url: incident ? `/monitoring/incidents/${encodeURIComponent(incident.id)}` : "/events",
      urgent: state === "down",
    });

    // Nothing got through: leave it unmarked so the next tick tries again. A
    // policy that deliberately withheld the message is not a failure — it must
    // not make the loop retry forever.
    const anything =
      delivered.suppressed || delivered.push > 0 || delivered.link > 0 || delivered.telegram || delivered.ntfy || delivered.webhook || delivered.email;
    if (!anything && state === "down") return;
  }
  if (state === "down") {
    await prisma.alertState.update({ where: { itemId }, data: { notifiedAt: new Date() } }).catch(() => {});
  }
}

/** Push has no markup, so the Telegram formatting is taken back out. */
function stripHtml(s: string): string {
  return s
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .trim();
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
