import { createHash } from "node:crypto";
import { z } from "zod";
import type { Series } from "../prometheus";

export const pressureSignals = {
  memory: {
    kind: "host.memory-pressure", sampleKind: "host.memory-pressure-sample", sourceId: "internal:memory-pressure",
    metric: "node_pressure_memory_stalled_seconds_total", warning: 0.05, recovery: 0.01,
  },
  io: {
    kind: "host.io-pressure", sampleKind: "host.io-pressure-sample", sourceId: "internal:io-pressure",
    metric: "node_pressure_io_stalled_seconds_total", warning: 0.05, recovery: 0.01,
  },
  cpu: {
    kind: "host.cpu-pressure", sampleKind: "host.cpu-pressure-sample", sourceId: "internal:cpu-pressure",
    metric: "node_pressure_cpu_waiting_seconds_total", warning: 0.20, recovery: 0.05,
  },
  swap: {
    kind: "host.swap-activity", sampleKind: "host.swap-activity-sample", sourceId: "internal:swap-activity",
    metric: "node_vmstat_pswpout", warning: 128, recovery: 8,
  },
  "write-latency": {
    kind: "disk.write-latency", sampleKind: "disk.write-latency-sample", sourceId: "internal:disk-write-latency",
    metric: "node_disk_write_time_seconds_total", operationsMetric: "node_disk_writes_completed_total", warning: 0.05, recovery: 0.02,
  },
  "read-latency": {
    kind: "disk.read-latency", sampleKind: "disk.read-latency-sample", sourceId: "internal:disk-read-latency",
    metric: "node_disk_read_time_seconds_total", operationsMetric: "node_disk_reads_completed_total", warning: 0.05, recovery: 0.02,
  },
} as const;
export type PressureType = keyof typeof pressureSignals;
export const pressureTypes = Object.keys(pressureSignals) as PressureType[];
export const PRESSURE_SERIES_LABEL = "homeplace_psi";
export const PRESSURE_WINDOW_MINUTES = 10;
export const PRESSURE_STALE_MS = 3 * 60_000;
export function pressureSignalForKind(kind: string) {
  return Object.values(pressureSignals).find(signal => signal.kind === kind);
}
const minute = 60_000;
const rate = z.number().finite().nonnegative();
const label = z.string().min(1).max(100).regex(/^[\p{L}\p{N} ._:[\]-]+$/u);
const deviceName = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/;
const evidence = z.object({
  label: z.string().min(1).max(135).regex(/^[\p{L}\p{N} ._:[\]·-]+$/u), minimum: rate, maximum: rate,
}).strict();
export type HostPressure = NonNullable<ReturnType<typeof assessHostPressure>>;

export function assessHostPressure(series: Series, end: number) {
  const type = pressureTypes.find(type => type === series.metric[PRESSURE_SERIES_LABEL]);
  if (!type) return null;
  const instance = label.safeParse(series.metric.instance);
  if (!instance.success || !series.metric.job || series.points.length !== PRESSURE_WINDOW_MINUTES + 1) return null;
  const device = series.metric.device;
  const signal = pressureSignals[type];
  const diskLatency = "operationsMetric" in signal;
  if (diskLatency && (!device || !deviceName.test(device))) return null;
  const displayLabel = diskLatency ? `${instance.data} · ${device}` : instance.data;
  const start = end - PRESSURE_WINDOW_MINUTES * minute;
  const maximumSample = type === "swap" || diskLatency ? Infinity : 1;
  const values: number[] = [];
  for (const [index, [time, value]] of series.points.entries()) {
    if (time !== start + index * minute || !Number.isFinite(value) || value < 0 || value > maximumSample) return null;
    values.push(value);
  }
  const minimum = Math.min(...values);
  const maximum = Math.max(...values);
  const key = JSON.stringify(Object.keys(series.metric)
    .filter(key => key !== "__name__" && key !== PRESSURE_SERIES_LABEL).sort().map(key => [key, series.metric[key]]));
  const resourceId = `${type}:${createHash("sha256").update(key).digest("hex").slice(0, 32)}`;
  const { warning, recovery } = signal;
  return {
    type, resourceId, observedAt: new Date(end), reading: { label: displayLabel, minimum, maximum },
    state: minimum >= warning ? "problem" : maximum <= recovery ? "ok" : "unknown",
  } as const;
}

export function decodeHostPressure(facts: string) {
  try {
    const result = evidence.safeParse(JSON.parse(facts));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
