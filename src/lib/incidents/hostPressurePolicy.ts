import { createHash } from "node:crypto";
import { z } from "zod";
import type { Series } from "../prometheus";

export const pressureSignals = {
  memory: { kind: "host.memory-pressure", sampleKind: "host.memory-pressure-sample", sourceId: "internal:memory-pressure" },
  io: { kind: "host.io-pressure", sampleKind: "host.io-pressure-sample", sourceId: "internal:io-pressure" },
} as const;
export type PressureType = keyof typeof pressureSignals;
export const PRESSURE_SERIES_LABEL = "homeplace_psi";
export const PRESSURE_WINDOW_MINUTES = 10;
export const PRESSURE_STALE_MS = 3 * 60_000;
export function pressureSignalForKind(kind: string) {
  return Object.values(pressureSignals).find(signal => signal.kind === kind);
}
const minute = 60_000;
const rate = z.number().min(0).max(1);
const label = z.string().min(1).max(100).regex(/^[\p{L}\p{N} ._:[\]-]+$/u);
const evidence = z.object({ label, minimum: rate, maximum: rate }).strict();
export type HostPressure = NonNullable<ReturnType<typeof assessHostPressure>>;

export function assessHostPressure(series: Series, end: number) {
  const type = series.metric[PRESSURE_SERIES_LABEL];
  if (type !== "memory" && type !== "io") return null;
  const instance = label.safeParse(series.metric.instance);
  if (!instance.success || !series.metric.job || series.points.length !== PRESSURE_WINDOW_MINUTES + 1) return null;
  const start = end - PRESSURE_WINDOW_MINUTES * minute;
  const values: number[] = [];
  for (const [index, [time, value]] of series.points.entries()) {
    if (time !== start + index * minute || !Number.isFinite(value) || value < 0 || value > 1) return null;
    values.push(value);
  }
  const minimum = Math.min(...values);
  const maximum = Math.max(...values);
  const key = JSON.stringify(Object.keys(series.metric)
    .filter(key => key !== "__name__" && key !== PRESSURE_SERIES_LABEL).sort().map(key => [key, series.metric[key]]));
  const resourceId = `${type}:${createHash("sha256").update(key).digest("hex").slice(0, 32)}`;
  return {
    type, resourceId, observedAt: new Date(end), reading: { label: instance.data, minimum, maximum },
    state: minimum >= 0.05 ? "problem" : maximum <= 0.01 ? "ok" : "unknown",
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
