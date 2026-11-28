import assert from "node:assert/strict";
import test from "node:test";
import { readSmartCounters, smartStatus, stableDiskId, type SmartReading } from "../src/lib/incidents/smartPolicy";

const counters = readSmartCounters({ attributes: [
  { id: 5, raw: "8", value: 100 }, { id: 197, raw: "0" }, { id: 198, raw: "0" },
  { id: 194, raw: "33 (Min/Max 20/40)" }, { id: 199, raw: "3" },
] });
const baseline: SmartReading = { ...counters, node: "pve", label: "Vault", verdict: "passed" };
const flags = { reallocated: true, pending: true, uncorrectable: true, health: true };

test("parses raw SATA counts and never treats normalized SMART values as counts", () => {
  assert.equal(counters.reallocated, 8);
  assert.equal(counters.temperature, 33);
  assert.equal(counters.interfaceErrors, 3);
  assert.equal(readSmartCounters({ attributes: [{ id: 5, value: 100 }] }).reallocated, null);
});

test("separates NVMe wear and media errors from SATA interface errors", () => {
  const sample = readSmartCounters({ text: "Percentage Used: 96%\nMedia and Data Integrity Errors: 1,204\nError Information Log Entries: 12\n" });
  assert.equal(sample.wearPercent, 96);
  assert.equal(sample.mediaErrors, 1204);
  assert.equal(sample.errorLogEntries, 12);
  assert.equal(sample.interfaceErrors, null);
  assert.equal(sample.selfTest, "unknown");
});

test("existing remaps establish a baseline, then new pending sectors are critical", () => {
  assert.equal(smartStatus(baseline, null, flags).state, "ok");
  assert.deepEqual(smartStatus({ ...baseline, reallocated: 9 }, baseline, flags), { state: "problem", severity: "warn" });
  assert.deepEqual(smartStatus({ ...baseline, pending: 1 }, baseline, flags), { state: "problem", severity: "error" });
  assert.equal(smartStatus({ ...baseline, pending: null }, { ...baseline, pending: 1 }, flags).state, "unknown");
  assert.equal(smartStatus({ ...baseline, verdict: "unknown" }, baseline, flags).state, "unknown");
});

test("disk fingerprints separate replacements and identical serials on different nodes", () => {
  assert.notEqual(stableDiskId("a", "original"), stableDiskId("a", "replacement"));
  assert.notEqual(stableDiskId("a", "original"), stableDiskId("b", "original"));
  assert.equal(stableDiskId("a", ""), null);
  assert.equal(stableDiskId("a", "original")?.includes("original"), false);
});
