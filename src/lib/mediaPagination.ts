type MediaIdentity = { kind: string; id: number };

export function appendMediaPage<T extends MediaIdentity>(pages: T[][], items: T[]): T[][] {
  const key = (item: T) => `${item.kind}:${item.id}`;
  const seen = new Set(pages.flatMap(page => page.map(key)));
  const unique = items.filter(item => {
    const id = key(item);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return [...pages, unique];
}

export function mediaYear(value: unknown): number | undefined {
  if (typeof value !== "string" && typeof value !== "number") return;
  const year = Number(value);
  return Number.isInteger(year) && year >= 1870 && year <= 9999 ? year : undefined;
}

export function mediaYearPath(kind: "movie" | "tv", year: number, page: number, locale: string, anime = false) {
  const date = kind === "movie" ? "primaryReleaseDate" : "firstAirDate";
  const params = new URLSearchParams({
    page: String(page),
    language: anime ? "ja" : locale,
    ...(anime ? { genre: "16" } : {}),
    [`${date}Gte`]: `${year}-01-01`,
    [`${date}Lte`]: `${year}-12-31`,
  });
  return `/discover/${kind === "movie" ? "movies" : "tv"}?${params}`;
}
