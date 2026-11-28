import assert from "node:assert/strict";
import test from "node:test";
import { assessThinPool, parseThinPools } from "../src/lib/incidents/thinPoolPolicy";

test("thin pool metadata and data use independent thresholds and missing values stay unknown", () => {
  const [pool] = parseThinPools("pve", [
    { vg: "pve", lv: "data", lv_size: 100, used: 50, metadata_size: 10, metadata_used: 9 },
    { vg: "private/path", lv: "data", lv_size: 100, used: 99 },
  ]);
  assert.equal(pool.label, "pve · pve/data");
  assert.deepEqual(assessThinPool(pool.data), { state: "ok", severity: "warn" });
  assert.deepEqual(assessThinPool(pool.metadata), { state: "problem", severity: "warn" });
  const [partial] = parseThinPools("pve", [{ vg: "pve", lv: "data", lv_size: 100, used: 96, metadata_size: 0 }]);
  assert.deepEqual(assessThinPool(partial.data), { state: "problem", severity: "error" });
  assert.deepEqual(assessThinPool(partial.metadata), { state: "unknown", severity: "warn" });
  assert.equal(parseThinPools("pve", [{ vg: "pve", lv: "data", lv_size: 100, used: 65 }])[0].resourceId, pool.resourceId);
});
