import assert from "node:assert/strict";
import test from "node:test";
import { assessHostPressure, decodeHostPressure } from "../src/lib/incidents/hostPressurePolicy";

const end = Date.parse("2026-11-29T12:00:00Z");
const series = (value: number) => ({
  metric: { homeplace_psi: "memory", job: "node", instance: "dockerhub:9100" },
  points: Array.from({ length: 11 }, (_, index): [number, number] => [end - (10 - index) * 60_000, value]),
});

test("only a complete ten-minute window confirms pressure or recovery", () => {
  assert.equal(assessHostPressure(series(0.08), end)?.state, "problem");
  assert.equal(assessHostPressure(series(0.002), end)?.state, "ok");
  const spike = series(0.002);
  spike.points[5][1] = 0.9;
  assert.equal(assessHostPressure(spike, end)?.state, "unknown");
  const gap = series(0.08);
  gap.points.splice(5, 1);
  assert.equal(assessHostPressure(gap, end), null);
  assert.equal(assessHostPressure(series(0.002), end + 60_000), null);
  assert.equal(assessHostPressure(series(Number.NaN), end), null);
});

test("I/O pressure stays distinct while existing memory pressure keeps its identity", () => {
  const memory = series(0.08);
  const io = { ...memory, metric: { ...memory.metric, homeplace_psi: "io" } };
  assert.equal(assessHostPressure(memory, end)?.resourceId, "memory:2b085f5a02be73c35fc200c71dd9cc5d");
  assert.equal(assessHostPressure(io, end)?.resourceId, "io:2b085f5a02be73c35fc200c71dd9cc5d");
  assert.equal(assessHostPressure(io, end)?.state, "problem");
  assert.equal(assessHostPressure({ ...io, metric: { ...io.metric, homeplace_psi: "other" } }, end), null);
});

test("CPU waiting uses distinct thresholds for opening and recovery", () => {
  const cpu = (value: number) => {
    const reading = series(value);
    return { ...reading, metric: { ...reading.metric, homeplace_psi: "cpu" } };
  };
  assert.equal(assessHostPressure(cpu(0.20), end)?.state, "problem");
  assert.equal(assessHostPressure(cpu(0.19), end)?.state, "unknown");
  assert.equal(assessHostPressure(cpu(0.05), end)?.state, "ok");
  assert.equal(assessHostPressure(cpu(0.051), end)?.state, "unknown");
});

test("swap-out measures page activity and uses a separate recovery threshold", () => {
  const swap = (value: number) => {
    const row = series(value);
    return { ...row, metric: { ...row.metric, homeplace_psi: "swap" } };
  };
  const high = assessHostPressure(swap(128), end);
  assert.equal(high?.state, "problem");
  assert.deepEqual(decodeHostPressure(JSON.stringify(high?.reading)), {
    label: "dockerhub:9100", minimum: 128, maximum: 128,
  });
  assert.equal(assessHostPressure(swap(127), end)?.state, "unknown");
  assert.equal(assessHostPressure(swap(8), end)?.state, "ok");
  assert.equal(assessHostPressure(swap(9), end)?.state, "unknown");
  assert.equal(assessHostPressure(swap(-1), end), null);
  assert.equal(assessHostPressure(series(128), end), null);
  const spike = swap(0);
  spike.points[3][1] = 400;
  assert.equal(assessHostPressure(spike, end)?.state, "unknown");
});
