import { createHash } from "node:crypto";
import { z } from "zod";
import type { Series } from "../prometheus";

export const MEMORY_PRESSURE_KIND = "host.memory-pressure";
export const MEMORY_PRESSURE_WINDOW_MINUTES = 10;
export const MEMORY_PRESSURE_STALE_MS = 3 * 60_000;
const minute = 60_000;
const rate = z.number().min(0).max(1);
const label = z.string().min(1).max(100).regex(/^[\p{L}\p{N} ._:[\]-]+$/u);
const evidence = z.object({ label, minimum: rate, maximum: rate }).strict();
export type MemoryPressure = NonNullable<ReturnType<typeof assessMemoryPressure>>;

export function assessMemoryPressure(series: Series, end: number) {
  const instance = label.safeParse(series.metric.instance);
  if (!instance.success || !series.metric.job || series.points.length !== MEMORY_PRESSURE_WINDOW_MINUTES + 1) return null;
  const start = end - MEMORY_PRESSURE_WINDOW_MINUTES * minute;
  const values: number[] = [];
  for (const [index, [time, value]] of series.points.entries()) {
    if (time !== start + index * minute || !Number.isFinite(value) || value < 0 || value > 1) return null;
    values.push(value);
  }
  const minimum = Math.min(...values);
  const maximum = Math.max(...values);
  const key = JSON.stringify(Object.keys(series.metric).filter(key => key !== "__name__").sort().map(key => [key, series.metric[key]]));
  const resourceId = `memory:${createHash("sha256").update(key).digest("hex").slice(0, 32)}`;
  return {
    resourceId, observedAt: new Date(end), reading: { label: instance.data, minimum, maximum },
    state: minimum >= 0.05 ? "problem" as const : maximum <= 0.01 ? "ok" as const : "unknown" as const,
  };
}

export function decodeMemoryPressure(facts: string) {
  try {
    const result = evidence.safeParse(JSON.parse(facts));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
