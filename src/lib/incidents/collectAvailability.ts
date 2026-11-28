import "server-only";
import { randomUUID } from "node:crypto";
import { settings } from "../config";
import { prisma } from "../db";
import { prometheusAvailability } from "../prometheus";
import { proxmoxAvailability } from "../proxmox";
import { ingestObservations } from "./journal";
import { expectedGuests, prometheusReadings, proxmoxGuestReadings, proxmoxNodeReadings, type AvailabilityReading, type AvailabilitySample } from "./availabilityPolicy";

const POLL_MS = 60_000;
const PVE_SOURCE = "internal:proxmox";
const PROM_SOURCE = "internal:prometheus";
let timer: ReturnType<typeof setInterval> | undefined;
let running = false;

type IntegrationStatus = Extract<AvailabilityReading, { target: "integration" }>["status"];

function integration(resourceId: string, label: string, status: IntegrationStatus): AvailabilitySample {
  return { resourceId, reading: { target: "integration", label, status } };
}

async function publish(sourceId: string, readings: AvailabilitySample[], now: Date) {
  const source = await prisma.monitorSource.upsert({ where: { id: sourceId }, create: { id: sourceId }, update: {} });
  let previousCheckpoint = source.checkpoint;
  for (let offset = 0; offset < readings.length; offset += 50) {
    const batch = await ingestObservations(sourceId, {
      previousCheckpoint, checkpoint: randomUUID(), replay: false,
      observations: readings.slice(offset, offset + 50).map(({ resourceId, reading, observedAt }) => ({
        kind: "availability.sample", eventId: randomUUID(), resourceId, observedAt: observedAt ?? now.toISOString(), reading,
      })),
    }, now);
    previousCheckpoint = batch.checkpoint;
  }
}

async function collectProxmox() {
  const result = await proxmoxAvailability();
  if (!result) return;
  const expected = expectedGuests(process.env.HOMEPLACE_EXPECTED_GUESTS);
  const nodes = result.nodes.status === "online" ? proxmoxNodeReadings(result.nodes.data) : [];
  const guests = result.guests.status === "online" ? proxmoxGuestReadings(result.guests.data, expected) : [];
  const visibleGuests = new Set(guests.map(guest => guest.resourceId));
  for (const key of result.guests.status === "online" ? expected : []) {
    const [type, vmid] = key.split("/");
    const resourceId = `guest:${type}:${vmid}`;
    if (!visibleGuests.has(resourceId)) guests.push({ resourceId, reading: { target: "guest", label: `${type} ${vmid}`, status: "unknown", expected: true } });
  }
  await publish(PVE_SOURCE, [
    integration("api:nodes", "Proxmox - nodes", result.nodes.status),
    integration("api:guests", "Proxmox - guests", result.guests.status),
    ...nodes, ...guests,
  ], new Date());
}

async function collectPrometheus() {
  const configured = process.env.HOMEPLACE_NODE_EXPORTER_JOBS ?? "node,node-exporter,node_exporter";
  const jobs = configured.split(",").map(value => value.trim())
    .filter(value => /^[A-Za-z0-9_.-]{1,100}$/.test(value)).slice(0, 20);
  if (!jobs.length) return;
  const jobPattern = jobs.map(job => job.replaceAll(".", "\\.")).join("|");
  const result = await prometheusAvailability(`up{job=~${JSON.stringify(jobPattern)}}`);
  if (!result) return;
  const now = new Date();
  const targets = result.status === "online" ? prometheusReadings(result.samples, now) : [];
  await publish(PROM_SOURCE, [integration("api:prometheus", "Prometheus", result.status), ...targets], now);
}

async function poll() {
  if (running) return;
  running = true;
  try {
    // Read independently; serialize publication to SQLite across integration sources.
    await collectProxmox().catch(() => console.error("Proxmox availability collection failed"));
    await collectPrometheus().catch(() => console.error("Prometheus availability collection failed"));
  } finally {
    running = false;
  }
}

export function startAvailabilityCollector() {
  if (timer || !settings.monitorEnabled()) return;
  setTimeout(() => void poll(), 5000).unref();
  timer = setInterval(() => void poll(), POLL_MS);
  timer.unref();
}
