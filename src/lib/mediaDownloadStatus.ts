type Peers = { seeders?: number; leechers?: number };

export function releasePeerCount(release: Peers): number | undefined {
  if (release.seeders === undefined && release.leechers === undefined) return;
  return (release.seeders ?? 0) + (release.leechers ?? 0);
}

export function compareReleasePeers(a: Peers, b: Peers) {
  return (releasePeerCount(b) ?? -1) - (releasePeerCount(a) ?? -1) || (b.seeders ?? -1) - (a.seeders ?? -1);
}

export function qbitStreamingAddParams(url: string, category: string, tag: string) {
  return new URLSearchParams({
    urls: url,
    category,
    tags: tag,
    sequentialDownload: "true",
    firstLastPiecePrio: "true",
  });
}

export function qbitAcceptedAdd(status: number, body: string) {
  if (status < 200 || status >= 300) return false;
  const result = body.trim();
  if (/^ok\.?$/i.test(result) || result === "") return true;
  if (!result.startsWith("{")) return false;

  try {
    const { pending_count, success_count } = JSON.parse(result);
    return [pending_count, success_count].some((count) => Number.isSafeInteger(count) && count > 0);
  } catch {
    return false;
  }
}

export function queuedTorrentHash(rows: unknown, tag: string): string | undefined {
  if (!Array.isArray(rows)) return;
  for (const row of rows) {
    if (typeof row?.hash !== "string" || !/^[a-f0-9]{40,64}$/i.test(row.hash) ||
        typeof row.tags !== "string" || !row.tags.split(",").some((value: string) => value.trim() === tag)) continue;
    return row.hash;
  }
}

export function arrSearchState(status: string) {
  switch (status.toLowerCase()) {
    case "queued":
    case "started":
    case "running":
      return "searching";
    case "completed":
      return "searched";
    case "failed":
    case "aborted":
    case "cancelled":
      return "failed";
  }
}

type MediaIdentity = {
  kind: "movie" | "tv";
  tmdbId?: number;
  tvdbId?: number;
  externalServiceId?: number;
  serverId?: number;
  is4k?: boolean;
};

export type MediaDownloadLink = MediaIdentity & { hash?: string };

export type ArrQueueProblem = {
  severity: "warning" | "error";
  message?: string;
};

type RequestMatch = MediaIdentity & {
  title: string;
  originalTitle?: string;
  year?: number;
};

export function isRequestDownload(request: MediaIdentity, link: MediaIdentity) {
  if (request.kind !== link.kind) return false;
  if (request.is4k !== undefined && link.is4k !== undefined && request.is4k !== link.is4k) return false;
  if (request.serverId !== undefined && link.serverId !== undefined && request.serverId !== link.serverId) return false;
  if (request.kind === "tv" && request.tvdbId && link.tvdbId) return request.tvdbId === link.tvdbId;
  if (request.tmdbId && link.tmdbId) return request.tmdbId === link.tmdbId;
  return !!request.externalServiceId && request.externalServiceId === link.externalServiceId &&
    request.serverId !== undefined && request.serverId === link.serverId;
}

export function findRequestQueueProblem<T extends { download?: MediaDownloadLink; problem?: ArrQueueProblem }>(
  request: MediaIdentity,
  tasks: readonly T[],
): T | undefined {
  let warning: T | undefined;
  for (const task of tasks) {
    if (!task.problem || !task.download || !isRequestDownload(request, task.download)) continue;
    if (task.problem.severity === "error") return task;
    warning ??= task;
  }
  return warning;
}

const titleKey = (title: string) =>
  title.normalize("NFKC").toLowerCase().replaceAll("ё", "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function matchesMediaRequestQuery(
  request: Pick<RequestMatch, "title" | "originalTitle" | "year">,
  query: string,
) {
  const terms = titleKey(query).split(" ").filter(Boolean);
  const labels = [titleKey(request.title), titleKey(request.originalTitle ?? "")];
  return terms.every((term) => labels.some((label) => label.includes(term)) ||
    term === String(request.year ?? ""));
}

export function matchRequestDownload<T extends { name: string; hash: string }>(
  request: RequestMatch,
  items: readonly T[],
  links: readonly MediaDownloadLink[],
): T | undefined {
  const knownHashes = new Set<string>();
  const requestHashes = new Set<string>();
  for (const link of links) {
    if (!link.hash) continue;
    const hash = link.hash.toLowerCase();
    knownHashes.add(hash);
    if (isRequestDownload(request, link)) requestHashes.add(hash);
  }
  const exact = items.filter((item) => requestHashes.has(item.hash.toLowerCase()));
  if (requestHashes.size || request.is4k) return exact.length === 1 ? exact[0] : undefined;

  const titles = new Set([request.title, request.originalTitle ?? ""].map(titleKey).filter(Boolean));
  const fallback = items.filter((item) => {
    if (knownHashes.has(item.hash.toLowerCase())) return false;
    const name = titleKey(item.name);
    for (const title of titles) {
      if (!request.year && title === name) return true;
      if (!name.startsWith(`${title} `)) continue;
      const suffix = name.slice(title.length + 1);
      const year = suffix.match(/^(\d{4})(?: |$)/)?.[1];
      if (year && request.year && Number(year) !== request.year) continue;
      if (request.kind === "movie" && year && Number(year) === request.year) return true;
      if (request.kind === "tv" && /^(?:\d{4} )?s\d{1,2}(?:e\d{1,3})?(?: |$)/.test(suffix)) return true;
    }
    return false;
  });
  return fallback.length === 1 ? fallback[0] : undefined;
}

export type RequestLibraryAvailability = "available" | "partial";

export function seerrLibraryAvailability(
  media: { status?: unknown; status4k?: unknown },
  is4k: boolean,
): RequestLibraryAvailability | undefined {
  const status = is4k ? media.status4k : media.status;
  if (status === 5 || status === "5") return "available";
  if (status === 4 || status === "4") return "partial";
}

export function mediaRequestStage({
  availability,
  progress,
  importing,
}: {
  availability?: RequestLibraryAvailability;
  progress?: number;
  importing?: boolean;
}) {
  if (availability === "available") return "available";
  if (progress !== undefined && Number.isFinite(progress) && progress < 100) return "downloading";
  if (importing) return "importing";
  if (progress !== undefined && Number.isFinite(progress) && progress >= 100) return "downloaded";
  return availability ?? "unconfirmed";
}

export function mediaRequestGroup(
  status: string,
  availability: RequestLibraryAvailability | undefined,
  hasQueueProblem: boolean,
) {
  if (status === "failed" || hasQueueProblem) return "attention";
  if (availability) return "library";
  if (status === "approved" || status === "pending") return "active";
}

export function releaseDownloadUrl(release: { downloadUrl?: unknown; magnetUrl?: unknown; link?: unknown }) {
  for (const candidate of [release.downloadUrl, release.magnetUrl, release.link]) {
    if (typeof candidate !== "string" || /[\r\n]/.test(candidate)) continue;
    try {
      const url = new URL(candidate.trim());
      if ((url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password) {
        return url.href;
      }
      if (url.protocol === "magnet:" && url.searchParams.getAll("xt").some(
        (value) => /^urn:(?:btih:(?:[a-f0-9]{40}|[a-z2-7]{32})|btmh:1220[a-f0-9]{64})$/i.test(value),
      )) return url.href;
    } catch {
      // A release may offer another supported link.
    }
  }
}
