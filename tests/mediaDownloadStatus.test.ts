import assert from "node:assert/strict";
import test from "node:test";
import { compareReleasePeers, qbitAcceptedAdd } from "../src/lib/mediaDownloadStatus";

test("prioritizes total peers and uses seeders to break ties", () => {
  const releases = [{}, {seeders: 9}, {seeders: 3, leechers: 8}, {seeders: 11}];
  assert.deepEqual(releases.slice().sort(compareReleasePeers), [releases[3], releases[2], releases[1], releases[0]]);
});

test("qBittorrent can reject a download with HTTP 200", () => {
  assert.equal(qbitAcceptedAdd(200, "Fails."), false);
  assert.equal(qbitAcceptedAdd(200, "Ok."), true);
  assert.equal(qbitAcceptedAdd(204, ""), true);
  assert.equal(qbitAcceptedAdd(409, "Ok."), false);
});
