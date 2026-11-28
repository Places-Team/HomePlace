import "server-only";
import { collectThinPools } from "./thinPools";
import { settings } from "../config";
import { prometheusAvailability } from "../prometheus";
import { proxmoxAvailability } from "../proxmox";
import { publishAvailability } from "./publishAvailability";
import { collectHostPressure } from "./hostPressure";
import { collectHostBoots } from "./hostBoots";
import { monitoringSourceIds } from "./sourceAuth";
import { checkSourceHeartbeats } from "./sourceHeartbeat";
import { expectedGuests, prometheusReadings, proxmoxGuestReadings, proxmoxNodeReadings, type AvailabilityReading, type AvailabilitySample } from "./availabilityPolicy";

const POLL_MS = 60_000;
const PVE_SOURCE = "internal:proxmox";
const PROM_SOURCE = "internal:prometheus";
let timer: ReturnType<typeof setInterval> | undefined;
let running = false;
let lastThinPoolCheck = 0;

type IntegrationStatus = Extract<AvailabilityReading, { target: "integration" }>["status"];

function integration(resourceId: string, label: string, status: IntegrationStatus): AvailabilitySample {
  return { resourceId, reading: { target: "integration", label, status } };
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
  await publishAvailability(PVE_SOURCE, [
    integration("api:nodes", "Proxmox - nodes", result.nodes.status),
    integration("api:guests", "Proxmox - guests", result.guests.status),
    ...nodes, ...guests,
  ], new Date());
  const now = new Date();
  if (now.getTime() - lastThinPoolCheck >= 5 * 60_000) {
    lastThinPoolCheck = now.getTime();
    await collectThinPools(nodes.filter(row => row.reading.status === "online").map(row => row.reading.label), now)
      .catch(() => console.error("Proxmox thin pool collection failed"));
  }
}

async function collectPrometheus() {
  const configured = process.env.HOMEPLACE_NODE_EXPORTER_JOBS ?? "node,node-exporter,node_exporter";
  const jobs = configured.split(",").map(value => value.trim())
    .filter(value => /^[A-Za-z0-9_.-]{1,100}$/.test(value)).slice(0, 20);
  if (!jobs.length) return;
  const jobMatcher = JSON.stringify(jobs.map(job => job.replaceAll(".", "\\.")).join("|"));
  const result = await prometheusAvailability(`up{job=~${jobMatcher}}`);
  if (!result) return;
  const now = new Date();
  const targets = result.status === "online" ? prometheusReadings(result.samples, now) : [];
  await publishAvailability(PROM_SOURCE, [integration("api:prometheus", "Prometheus", result.status), ...targets], now);
  if (targets.some(target => target.reading.status === "online")) {
    await collectHostBoots(jobMatcher, now).catch(() => console.error("Prometheus host boot collection failed"));
    await collectHostPressure(jobMatcher, now).catch(() => console.error("Prometheus host pressure collection failed"));
  }
}

async function poll() {
  if (running) return;
  running = true;
  try {
    await checkSourceHeartbeats(monitoringSourceIds(process.env.HOMEPLACE_MONITOR_SOURCES), new Date())
      .catch(() => console.error("Monitoring source heartbeat check failed"));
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
