import type { FilesystemReading } from "./hostSources";

export const CAPACITY_HOUR_MS = 3_600_000;
export const CAPACITY_HISTORY_HOURS = 48;
const DAY_MS = 24 * CAPACITY_HOUR_MS;

export type CapacitySample = { observedAt: number; reading: FilesystemReading };

export function forecastCapacity(samples: readonly CapacitySample[]) {
  const latest = samples.at(-1);
  if (!latest) return null;
  const { path, mountState, totalBytes, availableBytes, warnAvailableBytes, warnUsedPercent } = latest.reading;
  if (mountState !== "matched" || !totalBytes || availableBytes === null) return null;
  const thresholdBytes = Math.min(warnAvailableBytes, Math.floor(totalBytes * (100 - warnUsedPercent) / 100));
  if (availableBytes <= thresholdBytes) return null;

  const rates: number[] = [];
  let falling = 0;
  let previous = latest;
  const resetBytes = Math.max(1024 ** 3, totalBytes / 100);
  for (let i = samples.length - 2; i >= 0; i--) {
    const sample = samples[i];
    const reading = sample.reading;
    const elapsed = previous.observedAt - sample.observedAt;
    const nextAvailable = previous.reading.availableBytes;
    if (elapsed <= 0) continue;
    if (elapsed > 3 * CAPACITY_HOUR_MS || latest.observedAt - sample.observedAt > CAPACITY_HISTORY_HOURS * CAPACITY_HOUR_MS ||
        reading.mountState !== "matched" || reading.path !== path || reading.totalBytes !== totalBytes ||
        reading.availableBytes === null || nextAvailable === null || nextAvailable - reading.availableBytes >= resetBytes) break;
    const used = reading.availableBytes - nextAvailable;
    if (used > 0) falling++;
    rates.push(used * DAY_MS / elapsed);
    previous = sample;
  }
  if (latest.observedAt - previous.observedAt < DAY_MS || rates.length < 12 || falling < rates.length * 2 / 3) return null;
  const recent = samples.find(sample => sample.observedAt >= latest.observedAt - 6 * CAPACITY_HOUR_MS);
  if (!recent || recent.reading.availableBytes === null || recent.reading.availableBytes <= availableBytes) return null;
  rates.sort((a, b) => a - b);
  const middle = Math.floor(rates.length / 2);
  const bytesPerDay = rates.length % 2 ? rates[middle] : (rates[middle - 1] + rates[middle]) / 2;
  if (bytesPerDay <= 0) return null;
  const days = (availableBytes - thresholdBytes) / bytesPerDay;
  if (days > 14) return null;
  return { thresholdBytes, bytesPerDay, expectedAt: latest.observedAt + Math.round(days * DAY_MS) };
}
