import { createHash } from "node:crypto";
import { z } from "zod";

export const AVAILABILITY_STALE_MS = 5 * 60_000;
const label = z.string().min(1).max(100).regex(/^[\p{L}\p{N} ._:[\]-]+$/u);
const safeName = (value: unknown, fallback: string) => {
  const parsed = label.safeParse(value);
  return parsed.success ? parsed.data : fallback;
};
const node = label.optional();

export const availabilityReadingSchema = z.discriminatedUnion("target", [
  z.object({ target: z.literal("integration"), label, status: z.enum(["online", "api-unavailable", "access-denied", "unknown"]) }).strict(),
  z.object({ target: z.literal("docker-api"), label, status: z.enum(["online", "api-unavailable", "access-denied", "invalid-response"]) }).strict(),
  z.object({ target: z.literal("node"), label, status: z.enum(["online", "offline", "unknown"]) }).strict(),
  z.object({ target: z.literal("guest"), label, node, status: z.enum(["running", "stopped", "unknown"]), expected: z.boolean() }).strict(),
  z.object({ target: z.literal("exporter"), label, status: z.enum(["online", "scrape-failed", "unknown"]) }).strict(),
]);
export type AvailabilityReading = z.infer<typeof availabilityReadingSchema>;
export type AvailabilitySample = { resourceId: string; reading: AvailabilityReading; observedAt?: string };

export function evaluateAvailability(reading: AvailabilityReading): "ok" | "problem" | "unknown" {
  switch (reading.status) {
    case "online": case "running": return "ok";
    case "offline": case "api-unavailable": case "access-denied": case "scrape-failed": case "invalid-response": return "problem";
    case "stopped": return reading.expected ? "problem" : "unknown";
    default: return "unknown";
  }
}

export function dockerAvailabilityReading(key: string, name: string, status: Extract<AvailabilityReading, { target: "docker-api" }>["status"]): AvailabilitySample {
  return { resourceId: `docker-api:${hash(key)}`, reading: { target: "docker-api", label: safeName(name, "Docker"), status } };
}

export function expectedGuests(value = "") {
  return new Set(value.split(",").map(item => item.trim()).filter(item => /^(qemu|lxc)\/[1-9]\d{0,8}$/.test(item)));
}

export function proxmoxNodeReadings(rows: readonly Record<string, unknown>[]): AvailabilitySample[] {
  return rows.flatMap(row => {
    const name = safeName(row.node, "");
    if (!name) return [];
    const status = row.status === "online" || row.status === "offline" ? row.status : "unknown";
    return [{ resourceId: `node:${hash(name)}`, reading: { target: "node", label: name, status } }];
  });
}

export function proxmoxGuestReadings(rows: readonly Record<string, unknown>[], expected: ReadonlySet<string>): AvailabilitySample[] {
  return rows.flatMap(row => {
    if ((row.type !== "qemu" && row.type !== "lxc") || typeof row.vmid !== "number" || !Number.isInteger(row.vmid) || row.vmid < 1) return [];
    const key = `${row.type}/${row.vmid}`;
    const status = row.status === "running" || row.status === "stopped" ? row.status : "unknown";
    return [{ resourceId: `guest:${row.type}:${row.vmid}`, reading: {
      target: "guest", label: safeName(row.name, `${row.type} ${row.vmid}`), node: safeName(row.node, "") || undefined, status, expected: expected.has(key),
    } }];
  });
}

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex").slice(0, 32);
}

type PrometheusReading = { metric: Record<string, string>; value: number };

function targetKey(metric: Record<string, string>) {
  return JSON.stringify(Object.entries(metric).filter(([key]) => key !== "__name__" && key !== "homeplace_signal").sort(([a], [b]) => a.localeCompare(b)));
}

export function prometheusTargetSamples(samples: readonly PrometheusReading[], now: Date) {
  const values = new Map<string, PrometheusReading>();
  const timestamps = new Map<string, number>();
  for (const sample of samples) {
    const key = targetKey(sample.metric);
    if (sample.metric.homeplace_signal === "scraped-at") timestamps.set(key, sample.value * 1000);
    else values.set(key, sample);
  }
  return Array.from(values).flatMap(([key, sample]) => {
    const observedAt = timestamps.get(key);
    const name = safeName(sample.metric.instance, "");
    if (observedAt === undefined || !Number.isFinite(observedAt) || !name) return [];
    const age = now.getTime() - observedAt;
    if (age < -30_000 || age >= AVAILABILITY_STALE_MS) return [];
    return [{ resourceId: `exporter:${hash(key)}`, observedAt: new Date(observedAt), label: name, value: sample.value }];
  });
}

export function prometheusReadings(samples: readonly PrometheusReading[], now: Date): AvailabilitySample[] {
  return prometheusTargetSamples(samples, now).flatMap(({ resourceId, observedAt, label, value }) => {
    if (value !== 0 && value !== 1) return [];
    return [{ resourceId, observedAt: observedAt.toISOString(), reading: {
      target: "exporter", label, status: value === 1 ? "online" : "scrape-failed",
    } }];
  });
}
