import assert from "node:assert/strict";
import test from "node:test";
import { compareReleasePeers, qbitAcceptedAdd, queuedTorrentHash } from "../src/lib/mediaDownloadStatus";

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

test("confirms only a queue entry with the exact submission tag and a torrent hash", () => {
  const tag = "homeplace-fixture";
  const hash = "a".repeat(40);
  assert.equal(queuedTorrentHash([{ hash, tags: "homeplace-fixture-2" }], tag), undefined);
  assert.equal(queuedTorrentHash([{ hash: "invalid", tags: tag }], tag), undefined);
  assert.equal(queuedTorrentHash([{ hash, tags: `existing, ${tag}` }], tag), hash);
  assert.equal(queuedTorrentHash({ hash, tags: tag }, tag), undefined);
});
