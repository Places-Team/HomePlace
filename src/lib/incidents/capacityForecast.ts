import { INODE_WARN_USED_PERCENT, type FilesystemReading } from "./hostSources";

export const CAPACITY_HOUR_MS = 3_600_000;
export const CAPACITY_HISTORY_HOURS = 48;
const DAY_MS = 24 * CAPACITY_HOUR_MS;

export type CapacitySample = { observedAt: number; reading: FilesystemReading };

function forecastExhaustion(
  samples: readonly CapacitySample[],
  totalField: "totalBytes" | "totalInodes",
  availableField: "availableBytes" | "availableInodes",
  threshold: number,
  reset: number,
) {
  const latest = samples.at(-1);
  if (!latest) return null;
  const { path, mountState } = latest.reading;
  const total = latest.reading[totalField];
  const available = latest.reading[availableField];
  if (mountState !== "matched" || !total || available === null || available <= threshold) return null;

  const rates: number[] = [];
  let falling = 0;
  let previous = latest;
  for (let i = samples.length - 2; i >= 0; i--) {
    const sample = samples[i];
    const reading = sample.reading;
    const elapsed = previous.observedAt - sample.observedAt;
    const before = reading[availableField];
    const nextAvailable = previous.reading[availableField];
    if (elapsed <= 0) continue;
    if (elapsed > 3 * CAPACITY_HOUR_MS || latest.observedAt - sample.observedAt > CAPACITY_HISTORY_HOURS * CAPACITY_HOUR_MS ||
        reading.mountState !== "matched" || reading.path !== path || reading[totalField] !== total ||
        before === null || nextAvailable === null || nextAvailable - before >= reset) break;
    const used = before - nextAvailable;
    if (used > 0) falling++;
    rates.push(used * DAY_MS / elapsed);
    previous = sample;
  }
  if (latest.observedAt - previous.observedAt < DAY_MS || rates.length < 12 || falling < rates.length * 2 / 3) return null;
  const recent = samples.find(sample => sample.observedAt >= latest.observedAt - 6 * CAPACITY_HOUR_MS);
  const recentAvailable = recent?.reading[availableField];
  if (recentAvailable == null || recentAvailable <= available) return null;
  rates.sort((a, b) => a - b);
  const middle = Math.floor(rates.length / 2);
  const perDay = rates.length % 2 ? rates[middle] : (rates[middle - 1] + rates[middle]) / 2;
  if (perDay <= 0) return null;
  const days = (available - threshold) / perDay;
  if (days > 14) return null;
  return { perDay, expectedAt: latest.observedAt + Math.round(days * DAY_MS) };
}

export function forecastCapacity(samples: readonly CapacitySample[]) {
  const reading = samples.at(-1)?.reading;
  if (!reading?.totalBytes) return null;
  const { totalBytes, warnAvailableBytes, warnUsedPercent } = reading;
  const thresholdBytes = Math.min(warnAvailableBytes, Math.floor(totalBytes * (100 - warnUsedPercent) / 100));
  const result = forecastExhaustion(samples, "totalBytes", "availableBytes", thresholdBytes, Math.max(1024 ** 3, totalBytes / 100));
  return result && { thresholdBytes, bytesPerDay: result.perDay, expectedAt: result.expectedAt };
}

export function forecastInodes(samples: readonly CapacitySample[]) {
  const total = samples.at(-1)?.reading.totalInodes;
  if (!total) return null;
  const thresholdInodes = Math.floor(total * (100 - INODE_WARN_USED_PERCENT) / 100);
  const result = forecastExhaustion(samples, "totalInodes", "availableInodes", thresholdInodes, Math.max(1, total / 100));
  return result && { thresholdInodes, inodesPerDay: result.perDay, expectedAt: result.expectedAt };
}
