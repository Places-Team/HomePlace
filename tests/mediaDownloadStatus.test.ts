import assert from "node:assert/strict";
import test from "node:test";
import { arrSearchState, compareReleasePeers, findRequestQueueProblem, matchRequestDownload, matchesMediaRequestQuery, mediaRequestGroup, mediaRequestStage, seerrLibraryAvailability, qbitAcceptedAdd, qbitStreamingAddParams, queuedTorrentHash, releaseDownloadUrl } from "../src/lib/mediaDownloadStatus";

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

test("matches the Arr torrent hash even when a release uses an unrelated title", () => {
  const hash = "a".repeat(40);
  const queued = { name: "Another-language-release", hash };
  const request = { kind: "movie" as const, title: "Балерина", tmdbId: 541671, year: 2025 };
  assert.equal(matchRequestDownload(request, [queued], [
    { kind: "movie", tmdbId: 541671, hash: hash.toUpperCase() },
  ]), queued);
});

test("uses full movie titles and the release year when matching a manual download", () => {
  const request = { kind: "movie" as const, title: "Оно", originalTitle: "It", year: 2017 };
  const correct = { name: "It.2017.1080p", hash: "a" };
  assert.equal(matchRequestDownload(request, [
    { name: "It.Comes.at.Night.2017", hash: "b" },
    { name: "It.1990.1080p", hash: "c" },
    { name: "Spirited.Away.2017", hash: "d" },
    { name: "It", hash: "e" },
    correct,
  ], []), correct);
});

test("does not pick between ambiguous releases or reuse a torrent assigned to another movie", () => {
  const request = { kind: "movie" as const, title: "Ballerina", year: 2025, tmdbId: 541671 };
  const one = { name: "Ballerina.2025.1080p", hash: "a" };
  const two = { name: "Ballerina.2025.720p", hash: "b" };
  assert.equal(matchRequestDownload(request, [one, two], []), undefined);
  assert.equal(matchRequestDownload(request, [one], [
    { kind: "movie", tmdbId: 99999, hash: "a" },
  ]), undefined);
});

test("matches an entire series title before an episode marker", () => {
  const request = { kind: "tv" as const, title: "Lost", year: 2004 };
  const right = { name: "Lost.S01E01.1080p", hash: "a" };
  assert.equal(matchRequestDownload(request, [
    { name: "Lost.In.Space.S01E01", hash: "b" },
    { name: "Lost.2021.S01E01", hash: "c" },
    right,
  ], []), right);
});

test("keeps 4K progress on the matching Arr instance", () => {
  const request = { kind: "tv" as const, title: "Show", tvdbId: 123, serverId: 0, is4k: true };
  const standard = { name: "Show.S01E01.1080p", hash: "a" };
  const ultraHd = { name: "Show.S01E01.2160p", hash: "b" };
  assert.equal(matchRequestDownload(request, [standard, ultraHd], [
    { kind: "tv", tvdbId: 123, serverId: 1, is4k: false, hash: "a" },
    { kind: "tv", tvdbId: 123, serverId: 0, is4k: true, hash: "b" },
  ]), ultraHd);
  assert.equal(matchRequestDownload(request, [standard], []), undefined);
});

test("Seerr reports partial and full availability separately for standard and 4K releases", () => {
  assert.equal(seerrLibraryAvailability({ status: 5, status4k: 4 }, false), "available");
  assert.equal(seerrLibraryAvailability({ status: 5, status4k: 4 }, true), "partial");
  assert.equal(seerrLibraryAvailability({ status: 5, status4k: 3 }, true), undefined);
  assert.equal(seerrLibraryAvailability({ status: 5 }, true), undefined);
});

test("a completed download waits for library confirmation", () => {
  assert.equal(mediaRequestStage({ progress: 99.96 }), "downloading");
  assert.equal(mediaRequestStage({ progress: 100 }), "downloaded");
  assert.equal(mediaRequestStage({ progress: 100, importing: true }), "importing");
  assert.equal(mediaRequestStage({ importing: true }), "importing");
  assert.equal(mediaRequestStage({ availability: "available", progress: 100 }), "available");
  assert.equal(mediaRequestStage({ availability: "partial" }), "partial");
});

test("ties an import warning or download error to the matching request", () => {
  const request = { kind: "movie" as const, tmdbId: 11, serverId: 0, title: "Fixture" };
  const unrelated = { download: { kind: "movie" as const, tmdbId: 12 }, problem: { severity: "error" as const } };
  const warning = { download: { kind: "movie" as const, tmdbId: 11, serverId: 0 }, problem: { severity: "warning" as const } };
  const failure = { download: { kind: "movie" as const, tmdbId: 11, serverId: 0, hash: "a" }, problem: { severity: "error" as const } };
  assert.equal(findRequestQueueProblem(request, [unrelated]), undefined);
  assert.equal(findRequestQueueProblem(request, [unrelated, warning]), warning);
  assert.equal(findRequestQueueProblem(request, [warning, unrelated, failure]), failure);
  assert.equal(matchRequestDownload(request, [], [warning.download]), undefined);
});

test("groups requests by attention, ongoing work, and confirmed availability", () => {
  assert.equal(mediaRequestGroup("approved", "available", false), "library");
  assert.equal(mediaRequestGroup("approved", "partial", false), "library");
  assert.equal(mediaRequestGroup("approved", "partial", true), "attention");
  assert.equal(mediaRequestGroup("failed", undefined, false), "attention");
  assert.equal(mediaRequestGroup("approved", undefined, false), "active");
  assert.equal(mediaRequestGroup("pending", undefined, false), "active");
  assert.equal(mediaRequestGroup("declined", undefined, false), undefined);
  assert.equal(mediaRequestGroup("completed", undefined, false), undefined);
});

test("keeps the indexer download link and accepts a standalone magnet", () => {
  const magnet = "magnet:?xt=urn:btih:" + "a".repeat(40);
  const torrent = "https://indexer.example/download?guid=fixture";
  assert.equal(releaseDownloadUrl({ downloadUrl: torrent, magnetUrl: magnet }), torrent);
  assert.equal(releaseDownloadUrl({ downloadUrl: "", magnetUrl: magnet }), magnet);
  assert.equal(releaseDownloadUrl({ downloadUrl: magnet }), magnet);
  assert.equal(releaseDownloadUrl({ link: "javascript:alert(1)", magnetUrl: "magnet:?dn=missing-hash" }), undefined);
  assert.equal(releaseDownloadUrl({ downloadUrl: "file:///tmp/fixture" }), undefined);
});

test("searches request titles, original titles and release years together", () => {
  const request = { title: "Ёлки", originalTitle: "Six Degrees of Celebration", year: 2010 };
  assert.equal(matchesMediaRequestQuery(request, "елки 2010"), true);
  assert.equal(matchesMediaRequestQuery(request, "celebration 2010"), true);
  assert.equal(matchesMediaRequestQuery(request, "ёлки 2011"), false);
  assert.equal(matchesMediaRequestQuery(request, "   "), true);
});

test("direct downloads request sequential pieces and prioritize the first and last pieces", () => {
  const request = qbitStreamingAddParams("magnet:?xt=urn:btih:example", "movies", "homeplace-test");
  assert.deepEqual(Object.fromEntries(request), {
    urls: "magnet:?xt=urn:btih:example",
    category: "movies",
    tags: "homeplace-test",
    sequentialDownload: "true",
    firstLastPiecePrio: "true",
  });
});
