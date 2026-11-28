import assert from "node:assert/strict";
import test from "node:test";
import { assessMemoryPressure } from "../src/lib/incidents/memoryPressurePolicy";

const end = Date.parse("2026-11-29T12:00:00Z");
const series = (value: number) => ({
  metric: { job: "node", instance: "dockerhub:9100" },
  points: Array.from({ length: 11 }, (_, index): [number, number] => [end - (10 - index) * 60_000, value]),
});

test("only a complete ten-minute window confirms pressure or recovery", () => {
  assert.equal(assessMemoryPressure(series(0.08), end)?.state, "problem");
  assert.equal(assessMemoryPressure(series(0.002), end)?.state, "ok");
  const spike = series(0.002);
  spike.points[5][1] = 0.9;
  assert.equal(assessMemoryPressure(spike, end)?.state, "unknown");
  const gap = series(0.08);
  gap.points.splice(5, 1);
  assert.equal(assessMemoryPressure(gap, end), null);
  assert.equal(assessMemoryPressure(series(0.002), end + 60_000), null);
  assert.equal(assessMemoryPressure(series(Number.NaN), end), null);
});
