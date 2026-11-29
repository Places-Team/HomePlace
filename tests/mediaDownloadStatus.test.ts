import assert from "node:assert/strict";
import test from "node:test";
import { arrSearchState, compareReleasePeers, qbitAcceptedAdd, queuedTorrentHash } from "../src/lib/mediaDownloadStatus";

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

test("accepts pending and successful qBittorrent JSON responses", () => {
  assert.equal(qbitAcceptedAdd(200, '{"added_torrent_ids":[],"failure_count":0,"pending_count":1,"success_count":0}'), true);
  assert.equal(qbitAcceptedAdd(200, '{"failure_count":0,"pending_count":0,"success_count":1}'), true);
});

test("rejects failed, empty and malformed qBittorrent JSON results", () => {
  assert.equal(qbitAcceptedAdd(200, '{"failure_count":1,"pending_count":0,"success_count":0}'), false);
  assert.equal(qbitAcceptedAdd(200, '{"failure_count":0,"pending_count":0,"success_count":0}'), false);
  assert.equal(qbitAcceptedAdd(200, '{"pending_count":"1"}'), false);
  assert.equal(qbitAcceptedAdd(200, '{"pending_count":1'), false);
  assert.equal(qbitAcceptedAdd(500, '{"pending_count":1}'), false);
});

test("a completed Arr search is distinct from a completed download", () => {
  assert.equal(arrSearchState("started"), "searching");
  assert.equal(arrSearchState("completed"), "searched");
  assert.equal(arrSearchState("failed"), "failed");
  assert.equal(arrSearchState("aborted"), "failed");
  assert.equal(arrSearchState("unknown"), undefined);
});
