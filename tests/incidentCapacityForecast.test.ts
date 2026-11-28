import assert from "node:assert/strict";
import test from "node:test";
import { forecastCapacity, forecastInodes, type CapacitySample } from "../src/lib/incidents/capacityForecast";

const GiB = 1024 ** 3;
const hour = 3_600_000;
const start = Date.parse("2026-11-25T00:00:00Z");
const samples: CapacitySample[] = Array.from({ length: 31 }, (_, i) => ({
  observedAt: start + i * hour,
  reading: {
    path: "/", backingMount: "/", mountState: "matched",
    totalBytes: 100 * GiB, availableBytes: (45 - i / 2) * GiB,
    totalInodes: 100, availableInodes: 50, warnAvailableBytes: 20 * GiB,
    warnUsedPercent: 85, dependents: [], startupDependents: [],
  },
}));

test("predicts the point where both configured capacity limits are reached", () => {
  assert.deepEqual(forecastCapacity(samples), {
    thresholdBytes: 15 * GiB, bytesPerDay: 12 * GiB,
    expectedAt: samples.at(-1)!.observedAt + 30 * hour,
  });
});

test("short, flat or interrupted histories produce no estimate", () => {
  assert.equal(forecastCapacity(samples.slice(-8)), null);
  assert.equal(forecastCapacity(samples.map(sample => ({ ...sample, reading: { ...sample.reading, availableBytes: 30 * GiB } }))), null);
  assert.equal(forecastCapacity(samples.filter((_, i) => i < 12 || i > 17)), null);
});

test("resizing, remounting and cleanup invalidate the previous trend", () => {
  const last = samples.at(-1)!;
  for (const reading of [
    { ...last.reading, totalBytes: 200 * GiB },
    { ...last.reading, mountState: "missing" as const, availableBytes: null },
    { ...last.reading, availableBytes: 80 * GiB },
  ]) assert.equal(forecastCapacity([...samples.slice(0, -1), { ...last, reading }]), null);
});

test("a single drop does not establish a sustained trend", () => {
  const last = samples.at(-1)!;
  const flat = samples.slice(0, -1).map(point => ({ ...point, reading: { ...point.reading, availableBytes: 45 * GiB } }));
  assert.equal(forecastCapacity([...flat, { ...last, reading: { ...last.reading, availableBytes: 16 * GiB } }]), null);
});

test("inode forecasts use inode history and stop at the inode warning threshold", () => {
  const history = samples.map((sample, index) => ({
    ...sample,
    reading: { ...sample.reading, availableBytes: 45 * GiB, totalInodes: 10_000, availableInodes: 1500 - index * 15 },
  }));
  assert.deepEqual(forecastInodes(history), {
    thresholdInodes: 500, inodesPerDay: 360,
    expectedAt: history.at(-1)!.observedAt + Math.round(550 / 360 * 24 * hour),
  });
  assert.equal(forecastCapacity(history), null);
  assert.equal(forecastInodes(history.slice(-8)), null);
  const latest = history.at(-1)!;
  for (const changes of [{ availableInodes: null }, { availableInodes: 500 }, { availableInodes: 2000 }, { totalInodes: 20_000 }]) {
    assert.equal(forecastInodes([...history.slice(0, -1), { ...latest, reading: { ...latest.reading, ...changes } }]), null);
  }
});
