import assert from "node:assert/strict";
import test from "node:test";
import { appendMediaPage, appendRequestPage, mediaRequestPageInfo, mediaRequestsHref, mediaLoginHref, mediaLoginReturnPath, readMediaRequestView, refreshRequestHead, mediaYear, mediaYearPath } from "../src/lib/mediaPagination";

test("appending a media page preserves earlier batches and removes duplicate titles by type and ID", () => {
  const movie = { kind: "movie", id: 1, title: "First", rating: 5 };
  const tv = { kind: "tv", id: 1, title: "Series", rating: 9 };
  const previous = [[movie]];
  assert.deepEqual(appendMediaPage(previous, [{ ...movie, rating: 10 }, tv, tv]), [[movie], [tv]]);
  assert.deepEqual(previous, [[movie]]);
});

test("a catalog year uses release dates for movies and premiere dates for TV", () => {
  assert.equal(mediaYear("2022"), 2022);
  assert.equal(mediaYear("202"), undefined);
  assert.equal(mediaYear(2022.5), undefined);
  assert.equal(mediaYearPath("movie", 2022, 2, "ru"),
    "/discover/movies?page=2&language=ru&primaryReleaseDateGte=2022-01-01&primaryReleaseDateLte=2022-12-31");
  assert.equal(mediaYearPath("tv", 2022, 1, "en"),
    "/discover/tv?page=1&language=en&firstAirDateGte=2022-01-01&firstAirDateLte=2022-12-31");
});

test("appends overlapping request pages without replacing fresher rows", () => {
  const first = [{ id: 3, createdAt: "2026-11-29", status: "approved" }];
  const older = [{ id: 3, createdAt: "2026-11-29", status: "pending" }, { id: 2, createdAt: "2026-11-28", status: "pending" }];
  assert.deepEqual(appendRequestPage(first, older), [...first, older[1]]);
});

test("refreshes the newest requests and preserves loaded archive rows", () => {
  const current = [4, 3, 2, 1].map(id => ({ id, createdAt: "2026-11-29" }));
  assert.deepEqual(refreshRequestHead(current, [{ id: 5, createdAt: "2026-11-29" }, current[1]], true)
    .map(row => row.id), [5, 3, 2, 1]);
  assert.deepEqual(refreshRequestHead(current, [], false), []);
});

test("uses a trustworthy Seerr total and handles integrations that omit it", () => {
  assert.deepEqual(mediaRequestPageInfo(0, 50, 51), { total: 51, nextOffset: 50 });
  assert.deepEqual(mediaRequestPageInfo(40, 11, 51), { total: 51, nextOffset: null });
  assert.deepEqual(mediaRequestPageInfo(0, 50, undefined), { total: null, nextOffset: 50 });
  assert.deepEqual(mediaRequestPageInfo(0, 12, -1), { total: null, nextOffset: null });
  assert.deepEqual(mediaRequestPageInfo(90, 0, 82), { total: 82, nextOffset: null });
});

test("request view links preserve localized searches and recognized filters", () => {
  const view = readMediaRequestView("Балерина & 2025", "library");
  const href = mediaRequestsHref(view);
  const url = new URL(href, "https://homeplace.example");
  assert.equal(url.pathname, "/media");
  assert.equal(url.searchParams.get("tab"), "requests");
  assert.equal(url.searchParams.get("q"), "Балерина & 2025");
  assert.equal(url.searchParams.get("filter"), "library");
  assert.deepEqual(readMediaRequestView(["first", "second"], "unsupported"), { query: "", filter: "all" });
  assert.equal(readMediaRequestView("x".repeat(121), "all").query.length, 120);
  assert.equal(mediaRequestsHref({ query: "   ", filter: "all" }), "/media?tab=requests");
});

test("media login returns only to the known local request view", () => {
  const view = readMediaRequestView("Балерина & 2025", "library");
  const login = new URL(mediaLoginHref("requests", view), "https://homeplace.example");
  assert.equal(login.pathname, "/login");
  const params = login.searchParams;
  assert.equal(mediaLoginReturnPath(params.get("next"), params.get("tab"), params.get("q"), params.get("filter")), mediaRequestsHref(view));
  assert.equal(mediaLoginReturnPath("media", "//outside.example", "query", "library"), "/media");
  assert.equal(mediaLoginReturnPath("https://outside.example", "requests", "query", "library"), undefined);
  assert.equal(mediaLoginReturnPath("media", "requests", "//outside.example", "https://outside.example"), "/media?tab=requests&q=%2F%2Foutside.example");
});

test("login preserves each supported Media tab", () => {
  for (const tab of ["downloads", "history", "library", "health"] as const) {
    const auth = new URL(mediaLoginHref(tab, { query: "ignored", filter: "attention" }), "https://homeplace.example");
    assert.equal(auth.searchParams.get("tab"), tab);
    assert.equal(auth.searchParams.has("q"), false);
    assert.equal(mediaLoginReturnPath("media", tab, "ignored", "attention"), "/media?tab=" + tab);
  }
  assert.equal(mediaLoginReturnPath("media", "discover", undefined, undefined), "/media");
});
