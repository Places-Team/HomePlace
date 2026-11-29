import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { seerrJellyfinItemId } from "./jellyfinLinks";
import { mediaYear, mediaYearPath } from "./mediaPagination";
import { createRequestMetadataCache } from "./mediaRequestMetadata";
import { arrSearchState, compareReleasePeers, qbitAcceptedAdd, queuedTorrentHash, releaseDownloadUrl, seerrLibraryAvailability, type ArrQueueProblem, type MediaDownloadLink, type RequestLibraryAvailability } from "./mediaDownloadStatus";
import { limitedBytes, limitedJson } from "./outbound";
import { readCachedJson, writeCachedJson } from "./mediaCache";
import { arrQueueMessage, arrQueueProblem, readMediaServiceHealth, readProwlarrIndexerPauses, type MediaServiceIssue } from "./mediaServiceHealth";
import {
  jellyfinAuthHeaders,
  jellyfinConfig,
  jellyfinServerUrl,
  overseerrConfig,
  prowlarrConfig,
  qbitConfig,
  qbitLogin,
  invalidateQbitLogin,
} from "./services";

export type MediaKind = "movie" | "tv";
export type MediaLocale = "en" | "ru";
export type MediaCard = {
  id: number;
  kind: MediaKind;
  title: string;
  originalTitle?: string;
  overview: string;
  poster?: string;
  backdrop?: string;
  year?: number;
  rating?: number;
  popularity?: number;
  isAnime?: boolean;
  status:
    | "available"
    | "partially-available"
    | "requested"
    | "pending"
    | "missing";
  requestId?: number;
};

export type MediaDetailsData = MediaCard & {
  /** Stable IDs used to match the same title in Sonarr/Radarr. */
  tvdbId?: number;
  imdbId?: string;
  genres: string[];
  runtimeMinutes?: number;
  tagline?: string;
  releaseStatus?: string;
  studios: string[];
  seasons: {
    number: number;
    name: string;
    episodeCount: number;
    airDate?: string;
  }[];
};

export type MediaQualityProfile = {
  key: string;
  label: string;
  serverId: number;
  profileId: number;
  rootFolder?: string;
  is4k: boolean;
};

export type MediaRequest = {
  id: number;
  title: string;
  originalTitle?: string;
  year?: number;
  tmdbId?: number;
  tvdbId?: number;
  externalServiceId?: number;
  serverId?: number;
  is4k?: boolean;
  kind: MediaKind;
  status: string;
  libraryAvailability?: RequestLibraryAvailability;
  jellyfinItemId?: string;
  requestedBy: string;
  createdAt: string;
  poster?: string;
};

export type MediaAutomationTask = {
  id: string;
  title: string;
  kind: MediaKind;
  service: "sonarr" | "radarr";
  server: string;
  state:
    | "tracked"
    | "searching"
    | "searched"
    | "queued"
    | "downloading"
    | "importing"
    | "failed"
    | "completed";
  detail: string;
  download?: MediaDownloadLink;
  problem?: ArrQueueProblem;
  progress?: number;
  createdAt?: string;
};

export type JellyfinLibraryItem = {
  id: string;
  title: string;
  kind: MediaKind;
  year?: number;
  overview: string;
  poster?: string;
  played: boolean;
  progress: number;
  lastPlayedAt?: string;
};

export type JellyfinProfile = { id: string; name: string };

const jellyfinUserQuery = (userId?: string) =>
  userId ? `&UserId=${encodeURIComponent(userId)}` : "";
const jellyfinItemsPath = (userId: string | undefined, query: string) =>
  userId
    ? `/Users/${encodeURIComponent(userId)}/Items?${query}`
    : `/Items?${query}`;

export async function jellyfinProfiles(): Promise<JellyfinProfile[]> {
  const cfg = await jellyfinConfig();
  if (!cfg) return [];
  const serverUrl = await jellyfinServerUrl(cfg);
  try {
    const response = await fetch(`${serverUrl}/Users`, {
      headers: jellyfinAuthHeaders(cfg.apiKey),
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return [];
    const payload = await limitedJson<Record<string, unknown>[]>(response);
    return (Array.isArray(payload) ? payload : [])
      .map((profile) => ({
        id: String(profile.Id ?? ""),
        name: String(profile.Name ?? ""),
      }))
      .filter((profile) => profile.id && profile.name);
  } catch {
    return [];
  }
}

export type JellyfinEpisode = {
  id: string;
  seasonId: string;
  title: string;
  number?: number;
  overview: string;
  runtimeMinutes?: number;
  played: boolean;
  progress: number;
};

export type JellyfinSeason = {
  id: string;
  title: string;
  number?: number;
  played: boolean;
  episodeCount: number;
  unplayedCount: number;
};

export type JellyfinDetails = JellyfinLibraryItem & {
  rating?: number;
  officialRating?: string;
  runtimeMinutes?: number;
  genres: string[];
  studios: string[];
  people: { name: string; role: string }[];
  seasons: JellyfinSeason[];
  episodes: JellyfinEpisode[];
};

export type DownloadItem = {
  hash: string;
  name: string;
  progress: number;
  state: string;
  downloadSpeed: number;
  uploadSpeed: number;
  eta: number;
  size: number;
  category: string;
};

export type { MediaServiceIssue } from "./mediaServiceHealth";

export type RawMediaRelease = {
  id: string;
  title: string;
  indexer: string;
  size: number;
  seeders?: number;
  leechers?: number;
  publishedAt?: string;
  infoUrl?: string;
  categories: string[];
  /** Present when Sonarr/Radarr returned the same release. */
  approved?: boolean;
  /** Sonarr/Radarr search completed but omitted this raw Prowlarr result. */
  notReturnedByArr?: boolean;
  rejections: string[];
};

export type RawReleaseSearch = {
  configured: boolean;
  arrChecked: boolean;
  releases: RawMediaRelease[];
  error?: string;
};

const tmdbImage = (path: unknown, size: "w500" | "original") =>
  typeof path === "string" && path
    ? `/api/media/tmdb-image?size=${size}&path=${encodeURIComponent(path)}`
    : undefined;

function requestStatus(raw: Record<string, any>): MediaCard["status"] {
  const media = raw.mediaInfo ?? raw.media ?? {};
  const status = Number(media.status ?? 1);
  if (status === 5) return "available";
  if (status === 4) return "partially-available";
  if (status === 2 || status === 3) return "requested";
  const request = raw.request ?? raw.requests?.[0] ?? media.requests?.[0];
  if (request) return Number(request.status) === 1 ? "pending" : "requested";
  return "missing";
}

function normalizeMedia(raw: Record<string, any>): MediaCard | null {
  const kind: MediaKind = raw.mediaType === "tv" || raw.name ? "tv" : "movie";
  const id = Number(raw.id ?? raw.mediaId ?? raw.tmdbId);
  const title = String(raw.title ?? raw.name ?? "").trim();
  if (!id || !title) return null;
  const date = String(raw.releaseDate ?? raw.firstAirDate ?? "");
  const request =
    raw.request ?? raw.requests?.[0] ?? raw.mediaInfo?.requests?.[0];
  return {
    id,
    kind,
    title,
    originalTitle: raw.originalTitle ?? raw.originalName ?? undefined,
    overview: String(raw.overview ?? "").slice(0, 1200),
    poster: tmdbImage(raw.posterPath, "w500"),
    backdrop: tmdbImage(raw.backdropPath, "original"),
    year: /^\d{4}/.test(date) ? Number(date.slice(0, 4)) : undefined,
    rating: Number(raw.voteAverage ?? 0) || undefined,
    popularity: Number(raw.popularity ?? 0) || undefined,
    isAnime: (Array.isArray(raw.genreIds) ? raw.genreIds : raw.genres ?? []).some(
      (genre: unknown) => Number(typeof genre === "object" && genre !== null ? (genre as { id?: unknown }).id : genre) === 16,
    ) && String(raw.originalLanguage ?? raw.original_language ?? "").toLowerCase() === "ja",
    status: requestStatus(raw),
    requestId: Number(request?.id) || undefined,
  };
}

async function overseerrGet(
  path: string,
  config?: NonNullable<Awaited<ReturnType<typeof overseerrConfig>>>,
): Promise<Record<string, any> | null> {
  const cfg = config ?? await overseerrConfig();
  if (!cfg) return null;
  try {
    const response = await fetch(`${cfg.url}/api/v1${path}`, {
      headers: { "x-api-key": cfg.apiKey },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return null;
    return await limitedJson<Record<string, any>>(response);
  } catch {
    return null;
  }
}

async function overseerrGetValue(path: string): Promise<any | null> {
  const cfg = await overseerrConfig();
  if (!cfg) return null;
  try {
    const response = await fetch(`${cfg.url}/api/v1${path}`, {
      headers: { "x-api-key": cfg.apiKey },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    });
    return response.ok ? await limitedJson<any>(response) : null;
  } catch {
    return null;
  }
}

export async function mediaQualityProfiles(
  kind: MediaKind,
): Promise<MediaQualityProfile[]> {
  const service = kind === "tv" ? "sonarr" : "radarr";
  const payload = await overseerrGetValue(`/settings/${service}`);
  const servers = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.results)
      ? payload.results
      : [];
  const choices: MediaQualityProfile[] = [];
  for (const server of servers.slice(0, 20)) {
    const serverId = Number(server?.id);
    if (!Number.isInteger(serverId) || serverId < 0) continue;
    const source = server;
    const profiles =
      [source?.profiles, source?.qualityProfiles].find(Array.isArray) ?? [];
    const roots =
      [source?.rootFolders, source?.directories].find(Array.isArray) ?? [];
    const defaultRoot =
      String(
        source?.activeDirectory ?? source?.rootFolder ?? roots[0]?.path ?? "",
      ).trim() || undefined;
    const serverName = String(
      source?.name ?? server?.name ?? (kind === "tv" ? "Sonarr" : "Radarr"),
    );
    const server4k = !!(source?.is4k ?? server?.is4k);
    if (profiles.length) {
      for (const profile of profiles.slice(0, 50)) {
        const profileId = Number(profile?.id ?? profile?.profileId);
        if (!Number.isInteger(profileId) || profileId < 1) continue;
        const profileName = String(
          profile?.name ?? profile?.label ?? `Profile ${profileId}`,
        );
        choices.push({
          key: `${serverId}:${profileId}`,
          label: `${serverName} · ${profileName}${server4k ? " · 4K" : ""}`,
          serverId,
          profileId,
          rootFolder: defaultRoot,
          is4k: server4k,
        });
      }
    } else {
      const profileId = Number(
        source?.activeProfileId ??
          server?.activeProfileId ??
          source?.profileId ??
          server?.profileId,
      );
      if (Number.isInteger(profileId) && profileId > 0) {
        const profileName = String(
          source?.activeProfileName ??
            server?.activeProfileName ??
            `Profile ${profileId}`,
        );
        choices.push({
          key: `${serverId}:${profileId}`,
          label: `${serverName} · ${profileName}${server4k ? " · 4K" : ""}`,
          serverId,
          profileId,
          rootFolder: defaultRoot,
          is4k: server4k,
        });
      }
    }
  }
  return choices.filter(
    (choice, index, all) =>
      all.findIndex((item) => item.key === choice.key) === index,
  );
}

function servarrBase(server: Record<string, any>): string | null {
  const hostname = String(server.hostname ?? "").trim();
  const port = Number(server.port);
  if (!hostname || !Number.isInteger(port) || port < 1 || port > 65535)
    return null;
  try {
    const url = new URL(`${server.useSsl ? "https" : "http"}://${hostname}`);
    if (
      url.username ||
      url.password ||
      !["http:", "https:"].includes(url.protocol)
    )
      return null;
    url.port = String(port);
    const baseUrl = String(server.baseUrl ?? "").trim();
    url.pathname = baseUrl ? `/${baseUrl.replace(/^\/+|\/+$/g, "")}` : "";
    return url.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

/** Read configured media services without exposing API keys to the client. */
export async function mediaServiceIssues(): Promise<MediaServiceIssue[]> {
  const arrServices = ["sonarr", "radarr"] as const;
  const readArr = async (service: (typeof arrServices)[number]) => {
    const payload = await overseerrGetValue(`/settings/${service}`);
    const servers = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.results) ? payload.results : [];
    const groups = await Promise.all(servers.slice(0, 10).map((server: Record<string, any>) => {
      const url = servarrBase(server);
      const apiKey = String(server.apiKey ?? "").trim();
      if (!url || !apiKey) return [];
      return readMediaServiceHealth({
        service,
        id: String(server.id),
        server: String(server.name ?? (service === "sonarr" ? "Sonarr" : "Radarr")).slice(0, 100),
        url,
        apiKey,
      });
    }));
    return groups.flat();
  };
  const readProwlarr = async () => {
    const config = await prowlarrConfig();
    if (!config) return [];
    const [health, pauses] = await Promise.all([
      readMediaServiceHealth({ ...config, service: "prowlarr", id: "default", server: "Prowlarr" }),
      readProwlarrIndexerPauses(config),
    ]);
    return [...health, ...pauses];
  };
  const groups = await Promise.all([...arrServices.map(readArr), readProwlarr()]);
  return groups.flat();
}

const searchCommand = /^(episode|season|series|movie|movies|missingepisode|cutoffunmet).*search$/i;

function taskDate(raw: Record<string, any>): string | undefined {
  const value = String(raw.queued ?? raw.started ?? raw.ended ?? raw.added ?? "");
  return Number.isNaN(Date.parse(value)) ? undefined : value;
}

/** Active and recent work started directly in Sonarr or Radarr. */
export async function mediaAutomationTasks(): Promise<MediaAutomationTask[]> {
  const services = ["sonarr", "radarr"] as const;
  const now = Date.now();
  const groups = await Promise.all(
    services.map(async (service) => {
      const payload = await overseerrGetValue(`/settings/${service}`);
      const servers = Array.isArray(payload)
        ? payload
        : Array.isArray(payload?.results)
          ? payload.results
          : [];
      return Promise.all(
        servers.slice(0, 10).map(async (server: Record<string, any>) => {
          const base = servarrBase(server);
          const apiKey = String(server.apiKey ?? "").trim();
          if (!base || !apiKey) return [];
          const serverName = String(
            server.name ?? (service === "sonarr" ? "Sonarr" : "Radarr"),
          ).slice(0, 100);
          const headers = { "X-Api-Key": apiKey };
          const get = async (path: string): Promise<any | null> => {
            try {
              const response = await fetch(`${base}${path}`, {
                headers,
                cache: "no-store",
                signal: AbortSignal.timeout(4000),
              });
              return response.ok ? await limitedJson<any>(response) : null;
            } catch {
              return null;
            }
          };
          const [queuePayload, commandsPayload, mediaPayload] =
            await Promise.all([
              get(
                "/api/v3/queue/details?page=1&pageSize=200&includeUnknownSeriesItems=true&includeSeries=true&includeEpisode=true&includeMovie=true",
              ),
              get("/api/v3/command"),
              get(service === "sonarr" ? "/api/v3/series" : "/api/v3/movie"),
            ]);
          const media = Array.isArray(mediaPayload) ? mediaPayload : [];
          const titles = new Map<number, string>(
            media.map((item: Record<string, any>) => [
              Number(item.id),
              String(item.title ?? ""),
            ]),
          );
          const tasks: MediaAutomationTask[] = [];
          const queue = Array.isArray(queuePayload?.records)
            ? queuePayload.records
            : Array.isArray(queuePayload)
              ? queuePayload
              : [];
          for (const item of queue.slice(0, 200)) {
            const size = Number(item.size ?? 0);
            const left = Number(item.sizeleft ?? size);
            const progress =
              size > 0 ? Math.max(0, Math.min(100, ((size - left) / size) * 100)) : undefined;
            const problem = arrQueueProblem(item, apiKey);
            const detail = (problem ? problem.message : arrQueueMessage(item, apiKey)) ??
              String(item.episode?.title ?? item.title ?? "").slice(0, 500);
            const rawState = `${item.status ?? ""} ${item.trackedDownloadState ?? ""} ${item.trackedDownloadStatus ?? ""}`;
            const state: MediaAutomationTask["state"] =
              problem
                ? "failed"
                : /import/i.test(rawState)
                  ? "importing"
                  : /download/i.test(rawState)
                    ? "downloading"
                    : "queued";
            const tv = service === "sonarr";
            const resource = tv ? item.series : item.movie;
            const hash = String(item.downloadId ?? "").toLowerCase();
            const download: MediaDownloadLink = {
              kind: tv ? "tv" : "movie",
              hash: /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(hash) ? hash : undefined,
              tmdbId: mediaServiceId(resource?.tmdbId),
              tvdbId: mediaServiceId(resource?.tvdbId),
              externalServiceId: mediaServiceId(tv ? item.seriesId ?? resource?.id : item.movieId ?? resource?.id),
              serverId: mediaServiceId(server.id, 0),
              is4k: typeof server.is4k === "boolean" ? server.is4k : undefined,
            };
            tasks.push({
              id: `${service}:${server.id}:queue:${item.id ?? item.downloadId ?? item.title}`,
              title: String(
                item.series?.title ??
                  item.movie?.title ??
                  item.title ??
                  (service === "sonarr" ? "Series download" : "Movie download"),
              ).slice(0, 240),
              kind: service === "sonarr" ? "tv" : "movie",
              service,
              server: serverName,
              state,
              detail,
              download,
              problem,
              progress,
              createdAt: taskDate(item),
            });
          }

          const commands = Array.isArray(commandsPayload)
            ? commandsPayload
            : Array.isArray(commandsPayload?.records)
              ? commandsPayload.records
              : [];
          for (const command of commands.slice(-100)) {
            const name = String(command.name ?? command.commandName ?? "");
            if (!searchCommand.test(name)) continue;
            const createdAt = taskDate(command);
            const age = createdAt ? now - Date.parse(createdAt) : Infinity;
            const state = arrSearchState(String(command.status ?? ""));
            if (!state) continue;
            if (state === "searched" && age > 30 * 60_000) continue;
            if (state === "failed" && age > 24 * 60 * 60_000) continue;
            const body = command.body ?? command;
            const ids = [
              body.seriesId,
              body.movieId,
              ...(Array.isArray(body.movieIds) ? body.movieIds : []),
            ]
              .map(Number)
              .filter(Number.isInteger);
            const title = ids.map((id) => titles.get(id)).find(Boolean);
            tasks.push({
              id: `${service}:${server.id}:command:${command.id ?? name}:${createdAt ?? "now"}`,
              title:
                title ??
                String(command.title ?? name.replace(/([a-z])([A-Z])/g, "$1 $2")),
              kind: service === "sonarr" ? "tv" : "movie",
              service,
              server: serverName,
              state,
              detail: String(
                command.message ??
                  (state === "searching" ? `${serverName} is searching for releases` : name),
              ).slice(0, 500),
              createdAt,
            });
          }

          for (const item of media.slice(0, 5000)) {
            const createdAt = taskDate(item);
            if (!createdAt || now - Date.parse(createdAt) > 24 * 60 * 60_000)
              continue;
            const title = String(item.title ?? "").trim();
            if (!title || tasks.some((task) => task.title === title)) continue;
            tasks.push({
              id: `${service}:${server.id}:tracked:${item.id}`,
              title: title.slice(0, 240),
              kind: service === "sonarr" ? "tv" : "movie",
              service,
              server: serverName,
              state: "tracked",
              detail: `${title} was added directly to ${serverName}`,
              createdAt,
            });
          }
          return tasks;
        }),
      );
    }),
  );
  return groups
    .flat(2)
    .filter(
      (task, index, all) =>
        all.findIndex((candidate) => candidate.id === task.id) === index,
    )
    .sort((a, b) =>
      String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")),
    );
}

export async function discoverMedia(
  options: {
    query?: string;
    kind?: "all" | MediaKind;
    category?: "all" | "anime";
    page?: number;
    year?: number;
    locale?: MediaLocale;
  } = {},
): Promise<{
  configured: boolean;
  unavailable?: boolean;
  page: number;
  pages: number;
  items: MediaCard[];
}> {
  const configured = !!(await overseerrConfig());
  if (!configured) return { configured: false, page: 1, pages: 1, items: [] };
  const page = Math.max(1, Math.min(100, Math.trunc(Number(options.page)) || 1));
  const query = options.query?.trim().slice(0, 120);
  const kind = options.kind ?? "all";
  const anime = options.category === "anime";
  const locale = options.locale === "ru" ? "ru" : "en";
  const year = mediaYear(options.year);
  if (year && !query) {
    const types: MediaKind[] = kind === "all" ? ["movie", "tv"] : [kind];
    const payloads = await Promise.all(types.map(type => overseerrGet(mediaYearPath(type, year, page, locale, anime))));
    if (payloads.some(payload => !payload)) return { configured: true, unavailable: true, page, pages: page, items: [] };
    const items = payloads.flatMap(payload => Array.isArray(payload?.results) ? payload.results : [])
      .map(normalizeMedia)
      .filter((item): item is MediaCard => !!item && item.year === year)
      .sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0));
    return { configured: true, page, pages: Math.min(100, Math.max(...payloads.map(payload => Number(payload?.totalPages) || page))), items };
  }
  if (anime && !query && kind === "all") {
    const [movies, series] = await Promise.all([
      overseerrGet(`/discover/movies?page=${page}&genre=16&language=ja`),
      overseerrGet(`/discover/tv?page=${page}&genre=16&language=ja`),
    ]);
    if (!movies && !series) return { configured: true, unavailable: true, page, pages: page, items: [] };
    const items = [movies, series]
      .flatMap((payload) => Array.isArray(payload?.results) ? payload.results : [])
      .map(normalizeMedia)
      .filter((item): item is MediaCard => !!item)
      .sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0));
    return {
      configured: true, page,
      pages: Math.min(100, Math.max(Number(movies?.totalPages ?? page), Number(series?.totalPages ?? page))),
      items,
    };
  }
  let path = `/discover/trending?page=${page}&language=${locale}`;
  if (anime && kind === "movie") path = `/discover/movies?page=${page}&genre=16&language=ja`;
  else if (anime && kind === "tv") path = `/discover/tv?page=${page}&genre=16&language=ja`;
  else if (kind !== "all") path += `&mediaType=${kind}`;
  const load = async (requestedPage: number) => {
    const searchPath = query ? `/search?query=${encodeURIComponent(query)}&page=${requestedPage}&language=${locale}` : path;
    let payload = await overseerrGet(searchPath);
    // Use the alternate spelling only for an empty provider result.
    if (query && locale === "ru" && /ё/i.test(query) && !payload?.results?.length) {
      payload = await overseerrGet(`/search?query=${encodeURIComponent(query.replaceAll("ё", "е").replaceAll("Ё", "Е"))}&page=${requestedPage}&language=ru`) ?? payload;
    }
    if (!payload) return null;
    const items = (Array.isArray(payload.results) ? payload.results : [])
      .map(normalizeMedia)
      .filter((item): item is MediaCard => !!item)
      .filter((item) => (kind === "all" || item.kind === kind) && (!anime || !query || item.isAnime) && (!year || item.year === year));
    return { items, pages: Math.min(100, Number(payload.totalPages ?? requestedPage)), page: Number(payload.page ?? requestedPage) };
  };
  const first = await load(page);
  if (!first) return { configured: true, unavailable: true, page, pages: page, items: [] };
  if (!query || !year || first.items.length || first.pages <= page) return { configured: true, ...first };

  // Seerr's title search has no release-year parameter. Look ahead when the
  // first search page has no matching year and retain the last consumed page.
  const end = Math.min(first.pages, page + 4);
  const extra = await Promise.all(Array.from({ length: end - page }, (_, index) => load(page + index + 1)));
  const firstFailure = extra.findIndex((result, index) => !result || result.page !== page + index + 1);
  const scanned = firstFailure < 0 ? extra : extra.slice(0, firstFailure);
  return { configured: true, page: page + scanned.length, pages: first.pages, items: scanned.flatMap(result => result?.items ?? []) };
}

export async function discoverMediaDetails(
  kind: MediaKind,
  id: number,
  locale: MediaLocale = "en",
): Promise<MediaDetailsData | null> {
  const mediaId = Math.floor(Number(id));
  if (!mediaId || mediaId < 1) return null;
  const cfg = await overseerrConfig();
  if (!cfg) return null;
  const cacheKey = `overseerr-${kind}-${mediaId}-${locale}`;
  const jellyfin = await jellyfinConfig();
  if (jellyfin?.cacheLocally) {
    const cached = await readCachedJson<MediaDetailsData>(
      cacheKey,
      24 * 60 * 60_000,
    );
    if (cached && (kind === "movie" || cached.tvdbId)) return cached;
  }
  const raw = await overseerrGet(
    `/${kind === "tv" ? "tv" : "movie"}/${mediaId}?language=${locale === "ru" ? "ru" : "en"}`,
  );
  if (!raw) return null;
  const base = normalizeMedia({ ...raw, id: mediaId, mediaType: kind });
  if (!base) return null;
  const details: MediaDetailsData = {
    ...base,
    tvdbId: Number(raw.externalIds?.tvdbId) || undefined,
    imdbId: String(raw.externalIds?.imdbId ?? "").trim() || undefined,
    overview: String(raw.overview ?? base.overview).slice(0, 5000),
    tagline: String(raw.tagline ?? "").trim() || undefined,
    releaseStatus: String(raw.status ?? "").trim() || undefined,
    runtimeMinutes: Number(raw.runtime ?? raw.episodeRunTime?.[0]) || undefined,
    genres: (Array.isArray(raw.genres) ? raw.genres : [])
      .map((genre: any) => String(genre?.name ?? genre))
      .filter(Boolean)
      .slice(0, 16),
    studios: (Array.isArray(raw.productionCompanies ?? raw.networks)
      ? (raw.productionCompanies ?? raw.networks)
      : []
    )
      .map((studio: any) => String(studio?.name ?? studio))
      .filter(Boolean)
      .slice(0, 10),
    seasons: (Array.isArray(raw.seasons) ? raw.seasons : [])
      .map((season: any) => ({
        number: Number(season.seasonNumber),
        name: String(season.name ?? ""),
        episodeCount: Number(season.episodeCount ?? 0),
        airDate: String(season.airDate ?? "") || undefined,
      }))
      .filter((season) => Number.isInteger(season.number) && season.number > 0),
  };
  if (jellyfin?.cacheLocally)
    await writeCachedJson(cacheKey, details).catch(() => undefined);
  return details;
}

function mediaServiceId(value: unknown, min = 1): number | undefined {
  if (typeof value !== "number" && typeof value !== "string") return;
  if (typeof value === "string" && !/^\d+$/.test(value)) return;
  const id = Number(value);
  if (Number.isSafeInteger(id) && id >= min) return id;
}

const readRequestMetadata = createRequestMetadataCache();

export async function listMediaRequests(): Promise<MediaRequest[]> {
  return (await listMediaRequestPage())?.requests ?? [];
}

export async function listMediaRequestPage(offset = 0): Promise<{
  requests: MediaRequest[];
  nextOffset: number | null;
} | null> {
  const config = await overseerrConfig();
  if (!config) return { requests: [], nextOffset: null };
  const payload = await overseerrGet(`/request?take=50&skip=${offset}&sort=added`, config);
  if (!Array.isArray(payload?.results)) return null;
  const results: Record<string, any>[] = payload.results;
  const end = offset + results.length;
  const total = payload.pageInfo?.results;
  const hasMore = results.length > 0 &&
    (Number.isSafeInteger(total) ? end < total : results.length === 50);
  if (!results.length) return { requests: [], nextOffset: null };

  const origin = createHash("sha256")
    .update(JSON.stringify([config.url, config.apiKey]))
    .digest("hex");
  const serverLists = new Map<MediaKind, Promise<Record<string, any>[]>>();
  const serversFor = (kind: MediaKind) => {
    const existing = serverLists.get(kind);
    if (existing) return existing;
    const service = kind === "tv" ? "sonarr" : "radarr";
    const list = overseerrGet(`/settings/${service}`, config).then((value) =>
      Array.isArray(value) ? value : Array.isArray(value?.results) ? value.results : [],
    );
    serverLists.set(kind, list);
    return list;
  };

  const requests = await Promise.all(results.map(async (raw) => {
    const media = raw.media ?? {};
    const kind: MediaKind = media.mediaType === "tv" ? "tv" : "movie";
    let title = String(media.title ?? media.name ?? raw.title ?? "").trim();
    let originalTitle = String(media.originalTitle ?? media.originalName ?? "").trim();
    let year = mediaYear(media.year) ?? mediaYear(String(media.releaseDate ?? media.firstAirDate ?? "").slice(0, 4));
    let tvdbId = mediaServiceId(media.tvdbId);
    const is4k = raw.is4k === true;
    const externalServiceId = mediaServiceId(is4k ? media.externalServiceId4k : media.externalServiceId);
    const serverId = mediaServiceId((is4k ? media.serviceId4k : media.serviceId) ?? raw.serverId, 0);
    const jellyfinItemId = seerrJellyfinItemId(media, is4k);
    let poster = tmdbImage(media.posterPath, "w500");
    const posterItemId = jellyfinItemId ?? seerrJellyfinItemId(media, false);
    if (!poster && posterItemId) {
      poster = `/api/media/jellyfin-image/${posterItemId}`;
    }

    // Seerr omits TMDB metadata from the request list. Its detail endpoint
    // supplies both the title and poster when TMDB is reachable.
    const tmdbId = mediaServiceId(media.tmdbId);
    if ((!title || !poster) && tmdbId) {
      const details = await readRequestMetadata(`${origin}:${kind}:${tmdbId}`, async () => {
        const raw = await overseerrGet(`/${kind === "tv" ? "tv" : "movie"}/${tmdbId}`, config);
        if (!raw) return null;

        const title = String(raw.title ?? raw.name ?? "").trim().slice(0, 500);
        const poster = tmdbImage(typeof raw.posterPath === "string" ? raw.posterPath.slice(0, 250) : null, "w500");
        if (!title && !poster) return null;
        return {
          title,
          poster,
          originalTitle: String(raw.originalTitle ?? raw.originalName ?? "").trim().slice(0, 500),
          year: mediaYear(String(raw.releaseDate ?? raw.firstAirDate ?? "").slice(0, 4)),
          tvdbId: mediaServiceId(raw.externalIds?.tvdbId),
        };
      });
      title ||= details?.title ?? "";
      originalTitle ||= details?.originalTitle ?? "";
      year ??= details?.year;
      tvdbId ??= details?.tvdbId;
      poster ||= details?.poster;
    }

    // Sonarr and Radarr also know tracked titles locally when TMDB is offline.
    if (!title && externalServiceId) {
      const choices = await serversFor(kind);
      const server = choices.find((item) => Number(item.id) === serverId) ??
        choices.find((item) => item.isDefault) ?? choices[0];
      const base = server && servarrBase(server);
      const apiKey = String(server?.apiKey ?? "").trim();
      if (base && apiKey) {
        try {
          const endpoint = kind === "tv" ? "series" : "movie";
          const response = await fetch(`${base}/api/v3/${endpoint}/${externalServiceId}`, {
            headers: { "X-Api-Key": apiKey },
            cache: "no-store",
            signal: AbortSignal.timeout(2500),
          });
          if (response.ok) {
            const details = await limitedJson<Record<string, any>>(response);
            title = String(details.title ?? "").trim();
            originalTitle ||= String(details.originalTitle ?? "").trim();
            year ??= mediaYear(details.year);
            tvdbId ??= mediaServiceId(details.tvdbId);
          }
        } catch {
          // Keep the request visible even when a local Arr service is offline.
        }
      }
    }
    return {
      id: Number(raw.id),
      title: title || `TMDB #${tmdbId ?? Number(raw.id)}`,
      originalTitle: originalTitle || undefined,
      year,
      tmdbId,
      tvdbId,
      externalServiceId,
      serverId,
      is4k,
      libraryAvailability: seerrLibraryAvailability(media, is4k),
      jellyfinItemId,
      kind,
      status:
        ["pending", "approved", "declined", "failed", "completed"][
          Math.max(0, Number(raw.status ?? 1) - 1)
        ] ?? "unknown",
      requestedBy: String(
        raw.requestedBy?.displayName ?? raw.requestedBy?.email ?? "HomePlace",
      ),
      createdAt: String(raw.createdAt ?? ""),
      poster,
    };
  }));
  return { requests, nextOffset: hasMore ? end : null };
}

export async function createMediaRequest(input: {
  kind: MediaKind;
  mediaId: number;
  seasons?: number[];
  is4k?: boolean;
  serverId?: number;
  profileId?: number;
  rootFolder?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const cfg = await overseerrConfig();
  if (!cfg) return { ok: false, error: "Overseerr is not configured" };
  const mediaId = Math.floor(Number(input.mediaId));
  if (!mediaId || mediaId < 1) return { ok: false, error: "Invalid media id" };
  const body: Record<string, unknown> = {
    mediaType: input.kind,
    mediaId,
    is4k: !!input.is4k,
  };
  if (Number.isInteger(input.serverId) && Number(input.serverId) >= 0)
    body.serverId = Number(input.serverId);
  if (Number.isInteger(input.profileId) && Number(input.profileId) > 0)
    body.profileId = Number(input.profileId);
  if (input.rootFolder?.trim())
    body.rootFolder = input.rootFolder.trim().slice(0, 500);
  if (input.kind === "tv")
    body.seasons =
      input.seasons?.filter((n) => Number.isInteger(n) && n > 0) ?? "all";
  try {
    const response = await fetch(`${cfg.url}/api/v1/request`, {
      method: "POST",
      headers: { "x-api-key": cfg.apiKey, "content-type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    });
    if (response.ok) return { ok: true };
    const detail = await limitedJson<{ message?: string }>(response).catch(
      () => null,
    );
    return {
      ok: false,
      error: detail?.message ?? `Overseerr returned HTTP ${response.status}`,
    };
  } catch {
    return { ok: false, error: "Overseerr did not respond" };
  }
}

export async function deleteMediaRequest(
  id: number,
): Promise<{ ok: boolean; error?: string }> {
  const cfg = await overseerrConfig();
  if (!cfg || !Number.isInteger(id) || id < 1)
    return { ok: false, error: "Invalid request" };
  try {
    const response = await fetch(`${cfg.url}/api/v1/request/${id}`, {
      method: "DELETE",
      headers: { "x-api-key": cfg.apiKey },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    });
    return response.ok
      ? { ok: true }
      : { ok: false, error: `Overseerr returned HTTP ${response.status}` };
  } catch {
    return { ok: false, error: "Overseerr did not respond" };
  }
}

export async function updateMediaRequest(
  id: number,
  decision: "approve" | "decline",
): Promise<{ ok: boolean; error?: string }> {
  const cfg = await overseerrConfig();
  if (!cfg || !Number.isInteger(id) || id < 1)
    return { ok: false, error: "Invalid request" };
  try {
    const response = await fetch(
      `${cfg.url}/api/v1/request/${id}/${decision}`,
      {
        method: "POST",
        headers: { "x-api-key": cfg.apiKey },
        cache: "no-store",
        redirect: "manual",
        signal: AbortSignal.timeout(10000),
      },
    );
    return response.ok
      ? { ok: true }
      : { ok: false, error: `Overseerr returned HTTP ${response.status}` };
  } catch {
    return { ok: false, error: "Overseerr did not respond" };
  }
}

export async function jellyfinLibrary(
  userId?: string,
): Promise<{ configured: boolean; items: JellyfinLibraryItem[] }> {
  const cfg = await jellyfinConfig();
  if (!cfg) return { configured: false, items: [] };
  const serverUrl = await jellyfinServerUrl(cfg);
  try {
    const fields = "Overview,ProductionYear,UserData,PrimaryImageAspectRatio";
    const response = await fetch(
      `${serverUrl}${jellyfinItemsPath(userId, `Recursive=true&IncludeItemTypes=Movie,Series&SortBy=DateCreated&SortOrder=Descending&Limit=100&Fields=${fields}`)}`,
      {
        headers: jellyfinAuthHeaders(cfg.apiKey),
        cache: "no-store",
        signal: AbortSignal.timeout(12000),
      },
    );
    if (!response.ok) return { configured: true, items: [] };
    const payload = await limitedJson<{ Items?: Record<string, any>[] }>(
      response,
    );
    return {
      configured: true,
      items: (payload.Items ?? []).map((raw) => ({
        id: String(raw.Id),
        title: String(raw.Name ?? "Untitled"),
        kind: raw.Type === "Series" ? "tv" : "movie",
        year: Number(raw.ProductionYear) || undefined,
        overview: String(raw.Overview ?? "").slice(0, 1200),
        poster: raw.Id
          ? `/api/media/jellyfin-image/${encodeURIComponent(String(raw.Id))}`
          : undefined,
        played: !!raw.UserData?.Played,
        lastPlayedAt:
          typeof raw.UserData?.LastPlayedDate === "string"
            ? raw.UserData.LastPlayedDate
            : undefined,
        progress:
          raw.RunTimeTicks && raw.UserData?.PlaybackPositionTicks
            ? (Number(raw.UserData.PlaybackPositionTicks) /
                Number(raw.RunTimeTicks)) *
              100
            : 0,
      })),
    };
  } catch {
    return { configured: true, items: [] };
  }
}

export async function jellyfinPlayedItems(
  userId?: string,
): Promise<JellyfinLibraryItem[]> {
  const cfg = await jellyfinConfig();
  if (!cfg) return [];
  const serverUrl = await jellyfinServerUrl(cfg);
  try {
    const fields = "Overview,ProductionYear,UserData,PrimaryImageAspectRatio";
    const response = await fetch(
      `${serverUrl}${jellyfinItemsPath(userId, `Recursive=true&IncludeItemTypes=Movie,Episode&Filters=IsPlayed&SortBy=DatePlayed&SortOrder=Descending&Limit=5000&Fields=${fields}`)}`,
      {
        headers: jellyfinAuthHeaders(cfg.apiKey),
        cache: "no-store",
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!response.ok) return [];
    const payload = await limitedJson<{ Items?: Record<string, any>[] }>(
      response,
    );
    const items = (Array.isArray(payload.Items) ? payload.Items : [])
      .filter((raw) => !!raw.UserData?.Played)
      .map((raw) => ({
        id: String(
          raw.Type === "Episode"
            ? (raw.SeriesId ?? raw.ParentId ?? raw.Id)
            : raw.Id,
        ),
        title: String(
          raw.Type === "Episode"
            ? (raw.SeriesName ?? raw.Name ?? "Untitled")
            : (raw.Name ?? "Untitled"),
        ),
        kind: raw.Type === "Episode" ? ("tv" as const) : ("movie" as const),
        year: Number(raw.ProductionYear) || undefined,
        overview: String(raw.Overview ?? "").slice(0, 1200),
        poster: `/api/media/jellyfin-image/${encodeURIComponent(String(raw.Type === "Episode" ? (raw.SeriesId ?? raw.ParentId ?? raw.Id) : raw.Id))}`,
        played: true,
        progress: 100,
        lastPlayedAt:
          typeof raw.UserData?.LastPlayedDate === "string"
            ? raw.UserData.LastPlayedDate
            : undefined,
      }));
    return [...new Map(items.map((item) => [item.id, item])).values()];
  } catch {
    return [];
  }
}

export async function jellyfinDetails(
  id: string,
  userId?: string,
): Promise<JellyfinDetails | null> {
  const itemId = id.trim();
  if (!/^[a-zA-Z0-9-]{1,128}$/.test(itemId)) return null;
  const cfg = await jellyfinConfig();
  if (!cfg) return null;
  const cacheKey = `jellyfin-details-${userId ?? "shared"}-${itemId}`;
  if (cfg.cacheLocally) {
    const cached = await readCachedJson<JellyfinDetails>(cacheKey, 10 * 60_000);
    if (cached) return cached;
  }
  const serverUrl = await jellyfinServerUrl(cfg);
  const headers = jellyfinAuthHeaders(cfg.apiKey);
  const fields =
    "Overview,ProductionYear,CommunityRating,OfficialRating,RunTimeTicks,Genres,Studios,People,UserData";

  try {
    const itemResponse = await fetch(
      `${serverUrl}/Items?Ids=${encodeURIComponent(itemId)}&Recursive=true&Limit=1&Fields=${fields}${jellyfinUserQuery(userId)}`,
      {
        headers,
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!itemResponse.ok) return null;
    const itemPayload = await limitedJson<{ Items?: Record<string, any>[] }>(
      itemResponse,
    );
    const raw = Array.isArray(itemPayload.Items) ? itemPayload.Items[0] : null;
    if (!raw) return null;
    const isSeries = raw.Type === "Series";

    let seasonRows: Record<string, any>[] = [];
    let episodeRows: Record<string, any>[] = [];
    if (isSeries) {
      const [seasonResponse, episodeResponse] = await Promise.all([
        fetch(
          `${serverUrl}/Shows/${encodeURIComponent(itemId)}/Seasons?Fields=UserData${jellyfinUserQuery(userId)}`,
          {
            headers,
            cache: "no-store",
            signal: AbortSignal.timeout(10000),
          },
        ),
        fetch(
          `${serverUrl}/Shows/${encodeURIComponent(itemId)}/Episodes?Fields=Overview,RunTimeTicks,UserData&Limit=500${jellyfinUserQuery(userId)}`,
          {
            headers,
            cache: "no-store",
            signal: AbortSignal.timeout(12000),
          },
        ),
      ]);
      if (seasonResponse.ok) {
        const payload = await limitedJson<{ Items?: Record<string, any>[] }>(
          seasonResponse,
        );
        seasonRows = Array.isArray(payload.Items) ? payload.Items : [];
      }
      if (episodeResponse.ok) {
        const payload = await limitedJson<{ Items?: Record<string, any>[] }>(
          episodeResponse,
        );
        episodeRows = Array.isArray(payload.Items) ? payload.Items : [];
      }
    }

    const runtime = Number(raw.RunTimeTicks ?? 0);
    const position = Number(raw.UserData?.PlaybackPositionTicks ?? 0);
    const episodes: JellyfinEpisode[] = episodeRows
      .map((episode) => {
        const episodeRuntime = Number(episode.RunTimeTicks ?? 0);
        const episodePosition = Number(
          episode.UserData?.PlaybackPositionTicks ?? 0,
        );
        return {
          id: String(episode.Id ?? ""),
          seasonId: String(episode.SeasonId ?? episode.ParentId ?? ""),
          title: String(episode.Name ?? "").trim(),
          number: Number.isFinite(Number(episode.IndexNumber))
            ? Number(episode.IndexNumber)
            : undefined,
          overview: String(episode.Overview ?? "").slice(0, 1200),
          runtimeMinutes:
            episodeRuntime > 0
              ? Math.round(episodeRuntime / 600_000_000)
              : undefined,
          played: !!episode.UserData?.Played,
          progress:
            episodeRuntime > 0 && episodePosition > 0
              ? (episodePosition / episodeRuntime) * 100
              : 0,
        };
      })
      .filter((episode) => episode.id && episode.title);

    const details: JellyfinDetails = {
      id: String(raw.Id ?? itemId),
      title: String(raw.Name ?? "").trim(),
      kind: isSeries ? "tv" : "movie",
      year: Number(raw.ProductionYear) || undefined,
      overview: String(raw.Overview ?? "").slice(0, 5000),
      poster: `/api/media/jellyfin-image/${encodeURIComponent(String(raw.Id ?? itemId))}`,
      played: !!raw.UserData?.Played,
      progress: runtime > 0 && position > 0 ? (position / runtime) * 100 : 0,
      rating: Number(raw.CommunityRating) || undefined,
      officialRating: String(raw.OfficialRating ?? "").trim() || undefined,
      runtimeMinutes:
        runtime > 0 ? Math.round(runtime / 600_000_000) : undefined,
      genres: (Array.isArray(raw.Genres) ? raw.Genres : [])
        .map(String)
        .filter(Boolean)
        .slice(0, 12),
      studios: (Array.isArray(raw.Studios) ? raw.Studios : [])
        .map((studio: any) => String(studio?.Name ?? studio))
        .filter(Boolean)
        .slice(0, 6),
      people: (Array.isArray(raw.People) ? raw.People : [])
        .filter((person: any) => person?.Name)
        .slice(0, 12)
        .map((person: any) => ({
          name: String(person.Name),
          role: String(person.Role ?? person.Type ?? ""),
        })),
      seasons: seasonRows
        .map((season) => ({
          id: String(season.Id ?? ""),
          title: String(season.Name ?? "").trim(),
          number: Number.isFinite(Number(season.IndexNumber))
            ? Number(season.IndexNumber)
            : undefined,
          played: !!season.UserData?.Played,
          episodeCount:
            Number(season.UserData?.PlayedPercentage) === 100
              ? episodes.filter(
                  (episode) => episode.seasonId === String(season.Id),
                ).length
              : Number(
                  season.ChildCount ??
                    episodes.filter(
                      (episode) => episode.seasonId === String(season.Id),
                    ).length,
                ),
          unplayedCount: Number(season.UserData?.UnplayedItemCount ?? 0),
        }))
        .filter((season) => season.id && season.title),
      episodes,
    };
    if (cfg.cacheLocally)
      await writeCachedJson(cacheKey, details).catch(() => undefined);
    return details;
  } catch {
    return null;
  }
}

type ProwlarrSession = {
  baseUrl: string;
  apiKey: string;
  indexerIds: number[];
};

type InternalRawRelease = RawMediaRelease & { downloadUrl: string };

const normalizedMediaTitle = (value: unknown) =>
  String(value ?? "")
    .normalize("NFKD")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .trim();

const indexerField = (indexer: Record<string, any>, name: string) =>
  (Array.isArray(indexer.fields) ? indexer.fields : []).find(
    (field: Record<string, any>) => field?.name === name,
  )?.value;

async function servarrServers(kind: MediaKind): Promise<Record<string, any>[]> {
  const payload = await overseerrGetValue(
    `/settings/${kind === "tv" ? "sonarr" : "radarr"}`,
  );
  return Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.results)
      ? payload.results
      : [];
}

type ProwlarrDiscovery = {
  configured: boolean;
  session?: ProwlarrSession;
  error?: "prowlarrAuth" | "prowlarrUnavailable";
};

/** Read Prowlarr directly: Sonarr deliberately masks synced Torznab API keys. */
async function prowlarrSession(): Promise<ProwlarrDiscovery> {
  const cfg = await prowlarrConfig();
  if (!cfg) return { configured: false };
  try {
    const response = await fetch(`${cfg.url}/api/v1/indexer`, {
      headers: { "X-Api-Key": cfg.apiKey },
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
    if (response.status === 401 || response.status === 403)
      return { configured: true, error: "prowlarrAuth" };
    if (!response.ok)
      return { configured: true, error: "prowlarrUnavailable" };
    const indexers = await limitedJson<Record<string, any>[]>(response);
    const indexerIds = (Array.isArray(indexers) ? indexers : [])
      .filter(
        (indexer) =>
          indexer.enable !== false && indexer.enableInteractiveSearch !== false,
      )
      .map((indexer) => Number(indexer.id))
      .filter((id) => Number.isInteger(id) && id > 0);
    if (indexerIds.length === 0) return { configured: false };
    return {
      configured: true,
      session: { baseUrl: cfg.url, apiKey: cfg.apiKey, indexerIds },
    };
  } catch {
    return { configured: true, error: "prowlarrUnavailable" };
  }
}

function releaseId(raw: Record<string, any>): string {
  return createHash("sha256")
    .update(
      [raw.indexerId, raw.guid, raw.title].map(String).join("\n"),
    )
    .digest("hex")
    .slice(0, 24);
}

function safeInfoUrl(value: unknown): string | undefined {
  try {
    const url = new URL(String(value ?? ""));
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
      ? url.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

async function rawProwlarrSearch(
  query: string,
): Promise<{ configured: boolean; releases: InternalRawRelease[]; error?: string }> {
  const discovery = await prowlarrSession();
  if (!discovery.session)
    return {
      configured: discovery.configured,
      releases: [],
      error: discovery.error,
    };
  const sessions = [discovery.session];
  const groups = await Promise.all(
    sessions.map(async (session) => {
      const params = new URLSearchParams({
        query,
        type: "search",
        limit: "100",
        offset: "0",
      });
      for (const id of session.indexerIds)
        params.append("indexerIds", String(id));
      try {
        const response = await fetch(
          `${session.baseUrl}/api/v1/search?${params}`,
          {
            headers: { "X-Api-Key": session.apiKey },
            cache: "no-store",
            signal: AbortSignal.timeout(45000),
          },
        );
        if (!response.ok) return [];
        const payload = await limitedJson<Record<string, any>[]>(response);
        return (Array.isArray(payload) ? payload : [])
          .map((raw): InternalRawRelease | null => {
            const title = String(raw.title ?? "").trim();
            const downloadUrl = releaseDownloadUrl(raw);
            if (!title || !downloadUrl) return null;
            const categories = (Array.isArray(raw.categories)
              ? raw.categories
              : []
            )
              .map((category: any) =>
                String(category?.name ?? category?.id ?? category).trim(),
              )
              .filter(Boolean)
              .slice(0, 8);
            return {
              id: releaseId(raw),
              title,
              indexer: String(raw.indexer ?? "Prowlarr").slice(0, 120),
              size: Math.max(0, Number(raw.size ?? 0)),
              seeders: Number.isFinite(Number(raw.seeders))
                ? Number(raw.seeders)
                : undefined,
              leechers: Number.isFinite(Number(raw.leechers))
                ? Number(raw.leechers)
                : undefined,
              publishedAt:
                String(raw.publishDate ?? raw.publishDateUtc ?? "").trim() ||
                undefined,
              infoUrl: safeInfoUrl(raw.infoUrl),
              categories,
              rejections: [],
              downloadUrl,
            };
          })
          .filter((release): release is InternalRawRelease => !!release);
      } catch {
        return [];
      }
    }),
  );
  const unique = new Map<string, InternalRawRelease>();
  for (const release of groups.flat()) unique.set(release.id, release);
  return { configured: true, releases: [...unique.values()] };
}

async function arrReleaseDecisions(input: {
  kind: MediaKind;
  mediaId?: number;
  tvdbId?: number;
  title: string;
  originalTitle?: string;
  season?: number;
}): Promise<{ checked: boolean; releases: Record<string, any>[] }> {
  const candidates = [input.title, input.originalTitle]
    .filter(Boolean)
    .map(normalizedMediaTitle);
  for (const server of await servarrServers(input.kind)) {
    const base = servarrBase(server);
    const apiKey = String(server.apiKey ?? "").trim();
    if (!base || !apiKey) continue;
    const headers = { "X-Api-Key": apiKey };
    try {
      const path = input.kind === "tv" ? "series" : "movie";
      const libraryResponse = await fetch(`${base}/api/v3/${path}`, {
        headers,
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      });
      if (!libraryResponse.ok) continue;
      const library = await limitedJson<Record<string, any>[]>(libraryResponse);
      const item = (Array.isArray(library) ? library : []).find((entry) => {
        const externalMatch =
          input.kind === "tv"
            ? Number(input.tvdbId) > 0 && Number(entry.tvdbId) === Number(input.tvdbId)
            : Number(input.mediaId) > 0 && Number(entry.tmdbId) === Number(input.mediaId);
        if (externalMatch) return true;
        return [entry.title, entry.sortTitle, entry.originalTitle]
          .map(normalizedMediaTitle)
          .some((title) => title && candidates.includes(title));
      });
      if (!item?.id) continue;

      let releasePath = `/api/v3/release?movieId=${encodeURIComponent(item.id)}`;
      if (input.kind === "tv") {
        const episodesResponse = await fetch(
          `${base}/api/v3/episode?seriesId=${encodeURIComponent(item.id)}`,
          {
            headers,
            cache: "no-store",
            signal: AbortSignal.timeout(10000),
          },
        );
        if (!episodesResponse.ok) continue;
        const episodes = await limitedJson<Record<string, any>[]>(episodesResponse);
        const wantedSeason = Math.max(1, Math.floor(input.season ?? 1));
        const episode = (Array.isArray(episodes) ? episodes : [])
          .filter((entry) => Number(entry.seasonNumber) === wantedSeason)
          .sort(
            (a, b) => Number(a.episodeNumber ?? 0) - Number(b.episodeNumber ?? 0),
          )[0];
        if (!episode?.id) continue;
        releasePath = `/api/v3/release?episodeId=${encodeURIComponent(episode.id)}`;
      }
      const response = await fetch(`${base}${releasePath}`, {
        headers,
        cache: "no-store",
        signal: AbortSignal.timeout(55000),
      });
      if (!response.ok) return { checked: false, releases: [] };
      const releases = await limitedJson<Record<string, any>[]>(response);
      return {
        checked: true,
        releases: Array.isArray(releases) ? releases : [],
      };
    } catch {
      // Try another server when this one is unavailable.
    }
  }
  return { checked: false, releases: [] };
}

export async function searchRawMediaReleases(input: {
  kind: MediaKind;
  mediaId?: number;
  tvdbId?: number;
  query: string;
  title: string;
  originalTitle?: string;
  season?: number;
}): Promise<RawReleaseSearch> {
  const query = input.query.trim().slice(0, 160);
  if (!query)
    return { configured: true, arrChecked: false, releases: [], error: "Enter a search phrase" };
  const [raw, decisions] = await Promise.all([
    rawProwlarrSearch(query),
    arrReleaseDecisions({ ...input, season: input.season }),
  ]);
  const byTitle = new Map(
    decisions.releases.map((release) => [normalizedMediaTitle(release.title), release]),
  );
  return {
    configured: raw.configured,
    arrChecked: decisions.checked,
    error: raw.error,
    releases: raw.releases
      .map(({ downloadUrl: _downloadUrl, ...release }) => {
        const decision = byTitle.get(normalizedMediaTitle(release.title));
        return {
          ...release,
          approved: decision ? !decision.rejected : decisions.checked ? false : undefined,
          notReturnedByArr: decisions.checked && !decision,
          rejections: decision
            ? (Array.isArray(decision.rejections) ? decision.rejections : [])
                .map(String)
                .filter(Boolean)
                .slice(0, 8)
            : [],
        };
      })
      .sort(compareReleasePeers),
  };
}

async function arrDownloadCategory(kind: MediaKind): Promise<string> {
  for (const server of await servarrServers(kind)) {
    const base = servarrBase(server);
    const apiKey = String(server.apiKey ?? "").trim();
    if (!base || !apiKey) continue;
    try {
      const response = await fetch(`${base}/api/v3/downloadclient`, {
        headers: { "X-Api-Key": apiKey },
        cache: "no-store",
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) continue;
      const clients = await limitedJson<Record<string, any>[]>(response);
      const qbit = (Array.isArray(clients) ? clients : []).find(
        (client) => /qbittorrent/i.test(String(client.implementation ?? client.name ?? "")),
      );
      const fieldName = kind === "tv" ? "tvCategory" : "movieCategory";
      const category = String(
        indexerField(qbit ?? {}, fieldName) ?? indexerField(qbit ?? {}, "category") ?? "",
      ).trim();
      if (category) return category.slice(0, 100);
    } catch {
      // Fall back to the conventional category below.
    }
  }
  return kind === "tv" ? "tv-sonarr" : "radarr";
}

export async function addRawMediaRelease(input: {
  kind: MediaKind;
  query: string;
  releaseId: string;
}): Promise<{ ok: true; queued: boolean } | { ok: false; error: string }> {
  const query = input.query.trim().slice(0, 160);
  if (!query || !/^[a-f0-9]{24}$/.test(input.releaseId))
    return { ok: false, error: "Invalid release" };
  const config = await qbitConfig();
  if (!config) return { ok: false, error: "qbitNotConfigured" };
  const raw = await rawProwlarrSearch(query);
  if (raw.error) return { ok: false, error: raw.error };
  if (!raw.configured) return { ok: false, error: "prowlarrNotConfigured" };
  const release = raw.releases.find((item) => item.id === input.releaseId);
  if (!release) return { ok: false, error: "Release is no longer available" };
  const session = await qbitSession(config);
  if (!session) return { ok: false, error: "qBittorrent is not available" };
  const category = await arrDownloadCategory(input.kind);
  const tag = `homeplace-${randomUUID()}`;
  try {
    const response = await fetch(`${session.cfg.url}/api/v2/torrents/add`, {
      method: "POST",
      headers: {
        cookie: session.cookie,
        referer: session.cfg.url,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        urls: release.downloadUrl,
        category,
        tags: tag,
      }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) return { ok: false, error: `qBittorrent returned HTTP ${response.status}` };
    const body = new TextDecoder().decode(await limitedBytes(response, 1024));
    if (!qbitAcceptedAdd(response.status, body)) return { ok: false, error: "qbitRejectedRelease" };
  } catch {
    return { ok: false, error: "qBittorrent did not respond" };
  }
  return { ok: true, queued: await confirmQueuedRelease(session, tag) };
}

async function confirmQueuedRelease(
  session: NonNullable<Awaited<ReturnType<typeof qbitSession>>>,
  tag: string,
): Promise<boolean> {
  const base = `${session.cfg.url}/api/v2/torrents`;
  const headers = { cookie: session.cookie, referer: session.cfg.url };
  const params = new URLSearchParams({ tag });
  const deadline = AbortSignal.timeout(4500);

  for (const delay of [0, 700, 1500]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    if (deadline.aborted) break;
    try {
      const response = await fetch(`${base}/info?${params}`, {
        headers, cache: "no-store", redirect: "error", signal: deadline,
      });
      if (!response.ok) return false;
      if (!queuedTorrentHash(await limitedJson<unknown>(response), tag)) continue;
      // The tag only correlates this submission with the queue entry.
      await fetch(`${base}/deleteTags`, {
        method: "POST", headers, body: new URLSearchParams({ tags: tag }),
        redirect: "error", cache: "no-store", signal: AbortSignal.timeout(1000),
      }).catch(() => {});
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

async function qbitSession(config?: NonNullable<Awaited<ReturnType<typeof qbitConfig>>>): Promise<{
  cfg: NonNullable<Awaited<ReturnType<typeof qbitConfig>>>;
  cookie: string;
} | null> {
  const cfg = config ?? await qbitConfig();
  if (!cfg) return null;
  try {
    const login = await fetch(`${cfg.url}/api/v2/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        referer: cfg.url,
      },
      body: new URLSearchParams({
        username: cfg.username,
        password: cfg.password,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
    return login.ok && cookie ? { cfg, cookie } : null;
  } catch {
    return null;
  }
}

export async function listDownloads(): Promise<{
  configured: boolean;
  items: DownloadItem[];
  unavailable?: boolean;
}> {
  const config = await qbitConfig();
  if (!config) return { configured: false, items: [] };
  const unavailable = { configured: true, items: [], unavailable: true };
  const cookie = await qbitLogin(config);
  if (!cookie) return unavailable;
  try {
    const response = await fetch(
      `${config.url}/api/v2/torrents/info?sort=added_on&reverse=true&limit=100`,
      {
        headers: { cookie, referer: config.url },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) invalidateQbitLogin(cookie);
      return unavailable;
    }
    const payload = await limitedJson<Record<string, any>[]>(response);
    return {
      configured: true,
      items: payload.map((raw) => ({
        hash: String(raw.hash ?? ""),
        name: String(raw.name ?? "Untitled"),
        progress: Number(raw.progress ?? 0) * 100,
        state: String(raw.state ?? "unknown"),
        downloadSpeed: Number(raw.dlspeed ?? 0),
        uploadSpeed: Number(raw.upspeed ?? 0),
        eta: Number(raw.eta ?? 0),
        size: Number(raw.size ?? 0),
        category: String(raw.category ?? ""),
      })),
    };
  } catch {
    return unavailable;
  }
}

export async function controlDownload(
  hash: string,
  action: "pause" | "resume" | "recheck" | "delete",
  deleteFiles = false,
): Promise<{ ok: boolean; error?: string }> {
  if (!/^[a-f0-9]{40}$/i.test(hash))
    return { ok: false, error: "Invalid torrent hash" };
  const session = await qbitSession();
  if (!session) return { ok: false, error: "qBittorrent is not available" };
  const endpoint =
    action === "pause" ? "stop" : action === "resume" ? "start" : action;
  const body = new URLSearchParams({ hashes: hash });
  if (action === "delete") body.set("deleteFiles", String(!!deleteFiles));
  try {
    let response = await fetch(
      `${session.cfg.url}/api/v2/torrents/${endpoint}`,
      {
        method: "POST",
        headers: {
          cookie: session.cookie,
          referer: session.cfg.url,
          "content-type": "application/x-www-form-urlencoded",
        },
        body,
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      },
    );
    // qBittorrent 5 renamed pause/resume to stop/start. Home servers often
    // update slowly, so retry the legacy name only when the new route is absent.
    if (
      response.status === 404 &&
      (action === "pause" || action === "resume")
    ) {
      response = await fetch(`${session.cfg.url}/api/v2/torrents/${action}`, {
        method: "POST",
        headers: {
          cookie: session.cookie,
          referer: session.cfg.url,
          "content-type": "application/x-www-form-urlencoded",
        },
        body,
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      });
    }
    return response.ok
      ? { ok: true }
      : { ok: false, error: `qBittorrent returned HTTP ${response.status}` };
  } catch {
    return { ok: false, error: "qBittorrent did not respond" };
  }
}
