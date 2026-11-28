import assert from "node:assert/strict";
import test from "node:test";
import { kernelObservation } from "../scripts/monitoring/read-linux-journal.mjs";

test("retains completed kernel OOM kills without process or cgroup details", () => {
  const base = { __CURSOR: "s=123;i=2", __REALTIME_TIMESTAMP: "1795716600000000", _TRANSPORT: "kernel" };
  const entry = (MESSAGE: string) => kernelObservation({ ...base, MESSAGE }, {});
  assert.deepEqual(entry("Out of memory: Killed process 418 (private) total-vm:300000kB"), {
    eventId: base.__CURSOR, observedAt: "2026-11-26T18:10:00.000Z", resourceId: "memory", kind: "host.oom",
  });
  assert.equal(entry("Memory cgroup out of memory: Killed process 418 (private)")?.kind, "host.cgroup-oom");
  assert.equal(entry("oom-kill:constraint=CONSTRAINT_MEMCG,oom_memcg=/private"), null);
  assert.equal(entry("Out of memory: Kill process 418 (private) or sacrifice child"), null);
});

test("extracts only typed, mapped disk evidence from kernel records", () => {
  const base = { __CURSOR: "s=123;i=1", __REALTIME_TIMESTAMP: "1795716600000000", _TRANSPORT: "kernel" };
  const map = { ata2: "disk:vault" };
  assert.deepEqual(kernelObservation({ ...base, MESSAGE: "ata2: SATA link down (SStatus 0 SControl 300)" }, map), {
    eventId: base.__CURSOR, resourceId: "disk:vault", observedAt: "2026-11-26T18:10:00.000Z", kind: "disk.link-lost",
  });
  assert.equal(kernelObservation({ ...base, MESSAGE: "ata2: SATA link up 6.0 Gbps" }, map)?.kind, "disk.link-recovered");
  assert.equal(kernelObservation({ ...base, MESSAGE: "ata3: SATA link down" }, map), null);
  assert.equal(kernelObservation({ ...base, _TRANSPORT: "stdout", MESSAGE: "ata2: SATA link down" }, map), null);
});
