import assert from "node:assert/strict";
import test from "node:test";
import { appendMediaPage, mediaYear, mediaYearPath } from "../src/lib/mediaPagination";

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
