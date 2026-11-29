import assert from "node:assert/strict";
import test from "node:test";
import { createRequestMetadataCache } from "../src/lib/mediaRequestMetadata";

test("shares pending metadata reads and reuses resolved metadata", async () => {
  const read = createRequestMetadataCache();
  let calls = 0;
  const load = async () => { calls++; return { title: "Example", year: 2025 }; };
  const first = read("server:movie:1", load);
  assert.equal(first, read("server:movie:1", load));
  assert.deepEqual(await first, { title: "Example", year: 2025 });
  assert.deepEqual(await read("server:movie:1", load), { title: "Example", year: 2025 });
  await read("another-server:movie:1", load);
  assert.equal(calls, 2);
});

test("retries missing metadata sooner than a successful result", async () => {
  let now = 0;
  let calls = 0;
  const read = createRequestMetadataCache(() => now);
  const load = async () => ++calls === 1 ? null : { title: "Recovered" };
  assert.equal(await read("movie", load), null);
  now += 20_000;
  assert.equal(await read("movie", load), null);
  now += 20_000;
  assert.deepEqual(await read("movie", load), { title: "Recovered" });
  now += 60_000;
  assert.deepEqual(await read("movie", load), { title: "Recovered" });
  assert.equal(calls, 2);
});
