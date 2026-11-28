import assert from "node:assert/strict";
import test from "node:test";
import { evaluateAvailability, prometheusReadings, proxmoxGuestReadings } from "../src/lib/incidents/availabilityPolicy";

const now = new Date("2026-11-26T18:10:00Z");

test("only an explicitly expected guest opens a stopped-VM incident", () => {
  const guests = proxmoxGuestReadings([
    { type: "qemu", vmid: 100, name: "DockerHub", node: "pve", status: "stopped" },
    { type: "qemu", vmid: 101, name: "QA", node: "pve", status: "stopped" },
  ], new Set(["qemu/100"]));
  assert.equal(evaluateAvailability(guests[0].reading), "problem");
  assert.equal(evaluateAvailability(guests[1].reading), "unknown");
  assert.equal(guests[0].reading.target, "guest");
  assert.equal(evaluateAvailability({ ...guests[0].reading, status: "unknown" }), "unknown");
});

test("Prometheus scrape failure is exporter evidence and expired samples are unknown", () => {
  const matching = { instance: "pve:9100", job: "node" };
  const samples = [
    { metric: matching, value: 0 },
    { metric: { ...matching, homeplace_signal: "scraped-at" }, value: now.getTime() / 1000 - 30 },
  ];
  const [result] = prometheusReadings(samples, now);
  assert.equal(result.reading.target, "exporter");
  assert.equal(result.reading.status, "scrape-failed");
  assert.equal(result.observedAt, new Date(now.getTime() - 30_000).toISOString());
  assert.equal(prometheusReadings(samples, new Date(now.getTime() + 300_000)).length, 0);
  assert.equal(prometheusReadings(samples.slice(0, 1), now).length, 0);
});

test("API access denial is a source problem and unknown never indicates recovery", () => {
  assert.equal(evaluateAvailability({ target: "integration", label: "Proxmox", status: "access-denied" }), "problem");
  assert.equal(evaluateAvailability({ target: "node", label: "pve", status: "unknown" }), "unknown");
});
