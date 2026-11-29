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

type RequestRow = { id: number; createdAt: string };

export function appendRequestPage<T extends RequestRow>(current: readonly T[], page: readonly T[]): T[] {
  const rows = new Map(current.map((row) => [row.id, row]));
  for (const row of page) {
    if (!rows.has(row.id)) rows.set(row.id, row);
  }
  return [...rows.values()];
}

export function refreshRequestHead<T extends RequestRow>(current: readonly T[], head: T[], keepArchive: boolean): T[] {
  if (!keepArchive || head.length === 0) return head;
  const last = head[head.length - 1];
  const boundary = Date.parse(last.createdAt);
  return appendRequestPage(head, current.filter((row) => {
    const date = Date.parse(row.createdAt);
    return date < boundary || ((date === boundary || !Number.isFinite(date + boundary)) && row.id < last.id);
  }));
}

export function mediaRequestPageInfo(offset: number, count: number, reportedTotal: unknown) {
  const end = offset + count;
  const total = typeof reportedTotal === "number" && Number.isSafeInteger(reportedTotal) &&
    reportedTotal >= 0 && (count === 0 || reportedTotal >= end) ? reportedTotal : null;
  const hasMore = count > 0 && (total === null ? count === 50 : end < total);
  return { total, nextOffset: hasMore ? end : null };
}

type RequestView = {
  query: string;
  filter: "all" | "attention" | "active" | "library";
};

export function readMediaRequestView(query: unknown, filter: unknown): RequestView {
  return {
    query: typeof query === "string" ? query.slice(0, 120) : "",
    filter: filter === "attention" || filter === "active" || filter === "library" ? filter : "all",
  };
}

function mediaRequestViewParams({ query, filter }: RequestView) {
  const params = new URLSearchParams({ tab: "requests" });
  if (query.trim()) params.set("q", query);
  if (filter !== "all") params.set("filter", filter);
  return params;
}

export function mediaRequestsHref(view: RequestView): string {
  return `/media?${mediaRequestViewParams(view)}`;
}

export function readMediaTab(tab: unknown) {
  return tab === "requests" || tab === "downloads" || tab === "history" || tab === "library" || tab === "health" ? tab : "discover";
}

export function mediaLoginHref(tab: ReturnType<typeof readMediaTab>, view: RequestView): string {
  const params = tab === "requests" ? mediaRequestViewParams(view) : new URLSearchParams();
  if (tab !== "requests" && tab !== "discover") params.set("tab", tab);
  params.set("next", "media");
  return `/login?${params}`;
}

export function mediaLoginReturnPath(next: unknown, tab: unknown, query: unknown, filter: unknown) {
  if (next !== "media") return;
  const target = readMediaTab(tab);
  if (target === "requests") return mediaRequestsHref(readMediaRequestView(query, filter));
  return target === "discover" ? "/media" : `/media?tab=${target}`;
}
