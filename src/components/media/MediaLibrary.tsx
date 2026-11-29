"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import {
  addWatchEntry,
  cancelMediaRequest,
  manageDownload,
  readJellyfinDetails,
  readMediaAutomationTasks,
  readMediaServiceIssues,
  searchMedia,
  searchProwlarrReleases,
} from "@/actions/media";
import type { Dictionary } from "@/i18n";
import type {
  DownloadItem,
  JellyfinDetails,
  JellyfinLibraryItem,
  JellyfinProfile,
  MediaCard,
  MediaAutomationTask,
  MediaDetailsData,
  MediaQualityProfile,
  MediaRequest,
  MediaServiceIssue,
  RawReleaseSearch,
} from "@/lib/media";
import { findRequestQueueProblem, isRequestDownload, matchRequestDownload, matchesMediaRequestQuery, mediaRequestGroup, mediaRequestStage, releasePeerCount, type RequestLibraryAvailability } from "@/lib/mediaDownloadStatus";
import { appendMediaPage, appendRequestPage, mediaLoginHref, mediaRequestsHref, mediaYear, refreshRequestHead } from "@/lib/mediaPagination";
import { Badge, EmptyState, Meter } from "@/components/ui";
import { Button, Input, Select } from "@/components/form";
import { Dialog } from "@/components/Dialog";
import { serviceLogo } from "@/lib/icons";
import {
  isHomeNetworkHost,
  jellyfinNativeLink,
  jellyfinWebBase,
  jellyfinWebLink,
} from "@/lib/jellyfinLinks";
import type { WatchEntryView } from "@/lib/watchHistory";
import { WatchJournal } from "./WatchJournal";
import { FilmIcon, SectionsIcon, SeriesIcon } from "@/components/NavIcons";

type Tab =
  | "discover"
  | "library"
  | "history"
  | "requests"
  | "downloads"
  | "health";
type DiscoverResult = {
  configured: boolean;
  unavailable?: boolean;
  page: number;
  pages: number;
  items: MediaCard[];
};
type MediaDictionary = Dictionary & {
  media: Dictionary["mediaCenter"] & Dictionary["media"];
};

function MediaActionError({ message, d, loginHref }: {
  message: string;
  d: MediaDictionary;
  loginHref: string;
}) {
  return (
    <p role="alert" className="break-words text-sm text-danger">
      {message === "unauthorized" ? (
        <a href={loginHref} className="underline">{d.media.signInAgain}</a>
      ) : message === "qbitNotConfigured" ? (
        <a href="/settings?section=services" className="underline">{d.media.qbitNotConfigured}</a>
      ) : message}
    </p>
  );
}

const statusTone = (status: MediaCard["status"]) =>
  status === "available"
    ? "ok"
    : status === "pending"
      ? "warn"
      : status === "requested" || status === "partially-available"
        ? "accent"
        : "neutral";

const speed = (bytes: number) =>
  bytes > 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MiB/s`
    : `${Math.round(bytes / 1024)} KiB/s`;
const size = (bytes: number) =>
  bytes > 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(1)} GiB`
    : `${(bytes / 1024 ** 2).toFixed(0)} MiB`;
const eta = (seconds: number) =>
  !Number.isFinite(seconds) || seconds > 8640000
    ? "—"
    : seconds > 3600
      ? `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`
      : `${Math.ceil(seconds / 60)}m`;
export function MediaLibrary({
  d: dictionary,
  initialTab,
  initialDiscover,
  library,
  requests: initialRequests,
  initialRequestOffset,
  initialRequestTotal,
  initialRequestView,
  downloads: initialDownloads,
  initialHistory,
  jellyfinProfiles,
  initialServiceIssues,
  initialAutomationTasks,
  jellyfinUserId,
  jellyfin,
  canManage,
}: {
  d: Dictionary;
  initialTab: Tab;
  initialDiscover: DiscoverResult;
  library: { configured: boolean; items: JellyfinLibraryItem[] };
  requests: MediaRequest[];
  initialRequestOffset: number | null;
  initialRequestTotal: number | null;
  initialRequestView: Parameters<typeof mediaRequestsHref>[0];
  downloads: { configured: boolean; items: DownloadItem[]; unavailable?: boolean };
  initialHistory: WatchEntryView[];
  jellyfinProfiles: JellyfinProfile[];
  initialServiceIssues: MediaServiceIssue[];
  initialAutomationTasks: MediaAutomationTask[];
  jellyfinUserId: string;
  jellyfin: { url: string; localUrl: string; appUrl: string };
  canManage: boolean;
}) {
  // The existing `media` dictionary belongs to the Home Assistant player
  // widget. Keep that API stable while this workspace uses its own vocabulary.
  const d = { ...dictionary, media: dictionary.mediaCenter } as MediaDictionary;
  const [tab, setTab] = useState<Tab>(initialTab);
  const [result, setResult] = useState<Omit<DiscoverResult, "items"> & {
    batches: MediaCard[][]; query: string; year?: number; kind: "all" | MediaCard["kind"];
  }>(() => ({
    configured: initialDiscover.configured,
    unavailable: initialDiscover.unavailable,
    page: initialDiscover.page,
    pages: initialDiscover.pages,
    batches: appendMediaPage([], initialDiscover.items),
    query: "",
    kind: "all",
  }));
  const discoveryLock = useRef(false);
  const [searching, setSearching] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [discoveryError, setDiscoveryError] = useState("");
  const [discoverLoaded, setDiscoverLoaded] = useState(initialTab === "discover");
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<"all" | "movie" | "tv">("all");
  const [year, setYear] = useState("");
  const [rating, setRating] = useState("0");
  const [availability, setAvailability] = useState("all");
  const [sort, setSort] = useState("default");
  const [message, setMessage] = useState("");
  const [selected, setSelected] = useState<MediaCard | null>(null);
  const [selectedFromRequest, setSelectedFromRequest] = useState(false);
  const [selectedDetails, setSelectedDetails] =
    useState<MediaDetailsData | null>(null);
  const [selectedProfiles, setSelectedProfiles] = useState<
    MediaQualityProfile[]
  >([]);
  const [selectedDetailsError, setSelectedDetailsError] = useState("");
  const [requestError, setRequestError] = useState("");
  const requestLock = useRef(false);
  const detailsSequence = useRef(0);
  const [librarySelected, setLibrarySelected] =
    useState<JellyfinLibraryItem | null>(null);
  const [libraryDetails, setLibraryDetails] = useState<JellyfinDetails | null>(
    null,
  );
  const [libraryDetailsError, setLibraryDetailsError] = useState("");
  const [requests, setRequests] = useState(initialRequests);
  const [requestOffset, setRequestOffset] = useState(initialRequestOffset);
  const [requestTotal, setRequestTotal] = useState(initialRequestTotal);
  const [requestPageLoading, setRequestPageLoading] = useState(false);
  const [requestPageError, setRequestPageError] = useState(false);
  const requestArchiveLoaded = useRef(false);
  const [{ query: requestQuery, filter: requestFilter }, setRequestView] = useState(initialRequestView);
  const [downloads, setDownloads] = useState(initialDownloads.items);
  const [downloadsUnavailable, setDownloadsUnavailable] = useState(!!initialDownloads.unavailable);
  const downloadRevision = useRef(0);
  const requestRevision = useRef(0);
  const [history, setHistory] = useState(initialHistory);
  const [serviceIssues, setServiceIssues] = useState(initialServiceIssues);
  const [automationTasks, setAutomationTasks] = useState(
    initialAutomationTasks,
  );
  const downloadLinks = useMemo(
    () => automationTasks.flatMap((task) => task.download ? [task.download] : []),
    [automationTasks],
  );
  const requestRows = useMemo(() => requests.map((item) => {
    const availability = item.status === "approved" || item.status === "completed"
      ? item.libraryAvailability : undefined;
    const queueIssue = item.status === "approved" && availability !== "available"
      ? findRequestQueueProblem(item, automationTasks) : undefined;
    return { item, availability, queueIssue, group: mediaRequestGroup(item.status, availability, !!queueIssue) };
  }), [requests, automationTasks]);
  const matchingRequests = requestQuery.trim()
    ? requestRows.filter(({ item }) => matchesMediaRequestQuery(item, requestQuery))
    : requestRows;
  const visibleRequests = requestFilter === "all" ? matchingRequests
    : matchingRequests.filter((row) => row.group === requestFilter);
  const [refreshingIssues, setRefreshingIssues] = useState(false);
  const [showAllServiceIssues, setShowAllServiceIssues] = useState(false);
  const [preferLocal, setPreferLocal] = useState(false);
  const [lanDetected, setLanDetected] = useState(false);
  const [libraryQuery, setLibraryQuery] = useState("");
  const [watchFilter, setWatchFilter] = useState<
    "all" | "unwatched" | "progress" | "played"
  >("all");
  const [librarySort, setLibrarySort] = useState<
    "recent" | "title" | "year" | "progress"
  >("recent");
  const [pending, startTransition] = useTransition();
  const loginHref = mediaLoginHref(tab, { query: requestQuery, filter: requestFilter });

  useEffect(() => {
    const detected = isHomeNetworkHost(window.location.hostname);
    setLanDetected(detected);
    const saved = window.localStorage.getItem("homeplace:jellyfin-local");
    setPreferLocal(saved === null ? detected : saved === "1");
  }, []);

  useEffect(() => {
    let stopped = false;
    const refresh = async () => {
      if (document.visibilityState !== "visible") return;
      const issues = await readMediaServiceIssues();
      if (!stopped) setServiceIssues(issues);
    };
    const timer = window.setInterval(() => void refresh(), 60_000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (tab !== "requests" && tab !== "downloads") return;
    const controller = new AbortController();
    const { signal } = controller;
    const interval = tab === "downloads" ? 10_000 : 20_000;
    let timer: number | undefined;
    let running = false;

    const refreshDownloads = async () => {
      const revision = downloadRevision.current;
      try {
        const response = await fetch("/api/media/downloads", { cache: "no-store", signal });
        if (!response.ok) throw new Error("Downloads unavailable");
        const data = await response.json() as { items: DownloadItem[]; unavailable?: boolean };
        if (signal.aborted || revision !== downloadRevision.current) return;
        setDownloadsUnavailable(!!data.unavailable);
        if (!data.unavailable) setDownloads(data.items);
      } catch {
        if (!signal.aborted && revision === downloadRevision.current) setDownloadsUnavailable(true);
      }
    };

    const refreshRequests = async () => {
      const revision = requestRevision.current;
      const response = await fetch("/api/link/media/requests?offset=0", { cache: "no-store", signal });
      if (!response.ok) return;
      const { requests, nextOffset, total } = await response.json();
      if (signal.aborted || revision !== requestRevision.current) return;
      if (nextOffset === null) requestArchiveLoaded.current = false;
      const keepArchive = requestArchiveLoaded.current;
      setRequests((current) => refreshRequestHead(current, requests, keepArchive));
      setRequestTotal(total ?? null);
      if (!keepArchive) setRequestOffset(nextOffset ?? null);
    };

    const refresh = async () => {
      window.clearTimeout(timer);
      if (running || signal.aborted || document.visibilityState !== "visible") return;
      running = true;
      const work = [];
      if (initialDownloads.configured) work.push(refreshDownloads());
      if (tab === "requests") {
        work.push(
          refreshRequests(),
          readMediaAutomationTasks().then((tasks) => {
            if (!signal.aborted) setAutomationTasks(tasks);
          }),
        );
      }
      await Promise.allSettled(work);
      running = false;
      if (!signal.aborted && document.visibilityState === "visible") {
        timer = window.setTimeout(() => void refresh(), interval);
      }
    };

    const visibilityChanged = () => void refresh();
    document.addEventListener("visibilitychange", visibilityChanged);
    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibilityChanged);
    };
  }, [tab, initialDownloads.configured]);

  async function loadOlderRequests() {
    if (requestOffset === null || requestPageLoading) return;
    setRequestPageLoading(true);
    setRequestPageError(false);
    const revision = requestRevision.current;
    try {
      // Repeat a few entries so recent deletions are less likely to skip an older row.
      const offset = Math.max(0, requestOffset - 10);
      const response = await fetch(`/api/link/media/requests?offset=${offset}`, { cache: "no-store" });
      if (!response.ok) throw new Error("Requests unavailable");
      const { requests, nextOffset, total } = await response.json();
      if (revision !== requestRevision.current) return;
      requestArchiveLoaded.current = true;
      setRequests((current) => appendRequestPage(current, requests));
      setRequestTotal(total ?? null);
      setRequestOffset(nextOffset > requestOffset ? nextOffset : null);
    } catch {
      setRequestPageError(true);
    } finally {
      setRequestPageLoading(false);
    }
  }

  function refreshServiceHealth() {
    setRefreshingIssues(true);
    void readMediaServiceIssues()
      .then(setServiceIssues)
      .finally(() => setRefreshingIssues(false));
  }

  const filtered = useMemo(() => {
    const minRating = Number(rating) || 0;
    return result.batches.flatMap((batch) => batch
      .filter((item) => (item.rating ?? 0) >= minRating)
      .filter((item) => availability === "all" || item.status === availability)
      .sort((a, b) => {
        if (sort === "rating") return (b.rating ?? 0) - (a.rating ?? 0);
        if (sort === "year") return (b.year ?? 0) - (a.year ?? 0);
        if (sort === "title") return a.title.localeCompare(b.title);
        return 0;
      }));
  }, [availability, rating, result.batches, sort]);

  const libraryItems = useMemo(() => {
    const needle = libraryQuery.trim().toLocaleLowerCase();
    return library.items
      .filter((item) => kind === "all" || item.kind === kind)
      .filter(
        (item) => !needle || item.title.toLocaleLowerCase().includes(needle),
      )
      .filter((item) => {
        if (watchFilter === "played") return item.played;
        if (watchFilter === "progress")
          return !item.played && item.progress > 0;
        if (watchFilter === "unwatched")
          return !item.played && item.progress <= 0;
        return true;
      })
      .sort((a, b) => {
        if (librarySort === "title") return a.title.localeCompare(b.title);
        if (librarySort === "year") return (b.year ?? 0) - (a.year ?? 0);
        if (librarySort === "progress") return b.progress - a.progress;
        return 0;
      });
  }, [kind, library.items, libraryQuery, librarySort, watchFilter]);

  const libraryCounts = useMemo(
    () => ({
      all: library.items.length,
      movie: library.items.filter((item) => item.kind === "movie").length,
      tv: library.items.filter((item) => item.kind === "tv").length,
    }),
    [library.items],
  );

  async function runSearch(nextQuery: string, nextKind: typeof kind, nextYear: number | undefined, page = 1) {
    if (discoveryLock.current) return;
    discoveryLock.current = true;
    const append = page > 1;
    setDiscoveryError("");
    (append ? setLoadingMore : setSearching)(true);
    try {
      const { items, ...next } = await searchMedia({ query: nextQuery, kind: nextKind, year: nextYear, page });
      if (next.unavailable || (append && (!next.configured || next.page < page))) {
        setDiscoveryError(append ? d.media.loadMoreFailed : d.media.discoveryUnavailable);
        return;
      }
      setResult(current => ({
        ...next,
        batches: appendMediaPage(append ? current.batches : [], items),
        query: nextQuery,
        year: nextYear,
        kind: nextKind,
      }));
    } catch {
      setDiscoveryError(append ? d.media.loadMoreFailed : d.media.discoveryUnavailable);
    } finally {
      setDiscoverLoaded(true);
      (append ? setLoadingMore : setSearching)(false);
      discoveryLock.current = false;
    }
  }

  function selectKind(nextKind: typeof kind) {
    if (tab === "library") setKind(nextKind);
    else if (nextKind !== result.kind) void runSearch(result.query, nextKind, result.year);
  }

  function selectTab(next: Tab, requestView = { query: requestQuery, filter: requestFilter }) {
    setTab(next);
    const href = next === "requests" ? mediaRequestsHref(requestView)
      : next === "discover" ? "/media" : `/media?tab=${next}`;
    window.history.replaceState(null, "", href);
  }

  function updateRequestView(view: typeof initialRequestView) {
    setRequestView(view);
    window.history.replaceState(null, "", mediaRequestsHref(view));
  }

  function openDownloads() {
    setSelected(null);
    setSelectedDetails(null);
    selectTab("downloads");
  }

  function sendRequest(item: MediaCard, options: { is4k: boolean; seasons?: number[]; profileKey?: string }) {
    if (requestLock.current) return;
    requestLock.current = true;
    setRequestError("");
    startTransition(async () => {
      try {
        const response = await fetch("/api/link/media/requests", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kind: item.kind, mediaId: item.id, ...options }),
        });
        if (response.status === 401) {
          setRequestError("unauthorized");
          return;
        }
        const result = await response.json();
        if (!response.ok || !result.ok) {
          setRequestError(result.error || d.media.requestFailed);
          return;
        }
        setResult(current => ({
          ...current,
          batches: current.batches.map(batch => batch.map(entry =>
            entry.kind === item.kind && entry.id === item.id ? { ...entry, status: "requested" } : entry,
          )),
        }));
        setSelected(null);
        setSelectedDetails(null);
        setMessage(d.media.requestSent);
        const requestView = { query: "", filter: "all" } as const;
        setRequestView(requestView);
        selectTab("requests", requestView);

      } catch {
        setRequestError(d.media.requestUnconfirmed);
      } finally {
        requestLock.current = false;
      }
    });
  }

  function openMediaDetails(item: MediaCard, fromRequest = false) {
    const sequence = ++detailsSequence.current;
    setSelected(item);
    setSelectedFromRequest(fromRequest);
    setSelectedDetails(null);
    setSelectedProfiles([]);
    setSelectedDetailsError("");
    setRequestError("");
    startTransition(async () => {
      try {
        const response = await fetch(`/api/link/media/${item.kind}/${item.id}`, { cache: "no-store" });
        if (sequence !== detailsSequence.current) return;
        if (!response.ok) {
          setSelectedDetailsError(response.status === 401 ? "unauthorized" : d.media.detailsUnavailable);
          return;
        }
        const { details, profiles } = await response.json();
        if (sequence !== detailsSequence.current) return;
        setSelectedDetails(details);
        setSelectedProfiles(profiles ?? []);
      } catch {
        if (sequence === detailsSequence.current) setSelectedDetailsError(d.media.detailsUnavailable);
      }
    });
  }

  function openRequestDetails(request: MediaRequest) {
    if (!request.tmdbId) return;
    openMediaDetails({
      id: request.tmdbId,
      kind: request.kind,
      title: request.title,
      originalTitle: request.originalTitle,
      year: request.year,
      poster: request.poster,
      overview: "",
      status: request.status === "pending" ? "pending" : "requested",
    }, true);
  }

  function openLibraryDetails(item: JellyfinLibraryItem) {
    setLibrarySelected(item);
    setLibraryDetails(null);
    setLibraryDetailsError("");
    startTransition(async () => {
      const response = await readJellyfinDetails(item.id);
      if (response.ok && response.details) setLibraryDetails(response.details);
      else setLibraryDetailsError(response.error ?? d.common.failed);
    });
  }

  function addToHistory(item: JellyfinLibraryItem) {
    startTransition(async () => {
      const response = await addWatchEntry({
        jellyfinId: item.id,
        kind: item.kind,
        title: item.title,
        year: item.year,
        poster: item.poster,
        watchedAt: new Date().toISOString(),
      });
      if (response.ok && response.entry) {
        setHistory((current) => [
          response.entry!,
          ...current.filter((entry) => entry.id !== response.entry!.id),
        ]);
        setMessage(d.media.addedToHistory);
      } else setMessage(response.error ?? d.common.failed);
    });
  }

  const webBase = jellyfinWebBase({
    publicUrl: jellyfin.url,
    localUrl: jellyfin.localUrl,
    preferLocal,
  });
  const webLink = (id: string) => jellyfinWebLink(webBase, id);

  function openApp(id: string) {
    const native = jellyfinNativeLink(jellyfin.appUrl, id);
    if (!native)
      return void window.open(webLink(id), "_blank", "noopener,noreferrer");
    let hidden = false;
    const visibility = () => {
      hidden ||= document.hidden;
    };
    document.addEventListener("visibilitychange", visibility, { once: true });
    const launcher = document.createElement("a");
    launcher.href = native;
    launcher.click();
    window.setTimeout(() => {
      document.removeEventListener("visibilitychange", visibility);
      if (!hidden && document.visibilityState === "visible")
        window.open(webLink(id), "_blank", "noopener,noreferrer");
    }, 1300);
  }

  const tabs: { key: Tab; label: string; count?: number }[] = [
    { key: "discover", label: d.media.discover },
    { key: "library", label: d.media.library, count: library.items.length },
    { key: "history", label: d.media.watchHistory, count: history.length },
    {
      key: "requests",
      label: d.media.requests,
      count: requests.length + automationTasks.length,
    },
    { key: "downloads", label: d.media.downloads, count: downloads.length },
    {
      key: "health",
      label: d.media.serviceHealth,
      count: serviceIssues.length,
    },
  ];

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={serviceLogo("jellyfin")}
            alt=""
            className="h-11 w-11 rounded-xl object-contain"
          />
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">
              {d.media.title}
            </h1>
            <p className="text-sm text-muted">{d.media.subtitle}</p>
          </div>
        </div>
        {jellyfin.localUrl && (
          <label className="flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-2 text-xs text-muted">
            <input
              type="checkbox"
              checked={preferLocal}
              onChange={(event) => {
                setPreferLocal(event.target.checked);
                localStorage.setItem(
                  "homeplace:jellyfin-local",
                  event.target.checked ? "1" : "0",
                );
              }}
            />
            {d.media.preferLocal}
            {(preferLocal || lanDetected) && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-ok"
                title={d.media.localActive}
              />
            )}
          </label>
        )}
      </header>

      <nav
        className="flex gap-1 overflow-x-auto border-b border-line"
        aria-label={d.media.title}
      >
        {tabs.map((item) => (
          <button
            key={item.key}
            onClick={() => {
              selectTab(item.key);
              if (item.key === "discover" && !discoverLoaded) {
                void runSearch(result.query, result.kind, result.year);
              }
            }}
            className={`border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${tab === item.key ? "border-accent text-text" : "border-transparent text-muted hover:text-text"}`}
          >
            {item.label}
            {item.count !== undefined && (
              <span className="ml-2 rounded-full bg-raised px-1.5 py-0.5 text-xs tabular-nums">
                {item.count}
              </span>
            )}
          </button>
        ))}
      </nav>

      {tab === "health" && (
        <ServiceIssuesPanel
          d={d}
          issues={serviceIssues}
          expanded={showAllServiceIssues}
          refreshing={refreshingIssues}
          onRefresh={refreshServiceHealth}
          onToggle={() => setShowAllServiceIssues((value) => !value)}
        />
      )}

      {(tab === "discover" || tab === "library") && (
        <nav
          className="grid grid-cols-3 gap-2 sm:flex"
          aria-label={d.media.contentType}
        >
          {(
            [
              { key: "all", label: d.media.all },
              { key: "movie", label: d.media.movies },
              { key: "tv", label: d.media.series },
            ] as const
          ).map((item) => (
            <button
              key={item.key}
              type="button"
              aria-pressed={(tab === "discover" ? result.kind : kind) === item.key}
              disabled={pending || (tab === "discover" && (searching || loadingMore))}
              onClick={() => selectKind(item.key)}
              className={`flex min-w-0 items-center justify-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-medium transition ${(tab === "discover" ? result.kind : kind) === item.key ? "border-accent bg-accent/10 text-accent shadow-sm" : "border-line bg-surface text-muted hover:border-accent/50 hover:text-text"}`}
            >
              <span aria-hidden>
                {item.key === "all" ? <SectionsIcon className="h-4 w-4" /> : item.key === "movie" ? <FilmIcon className="h-4 w-4" /> : <SeriesIcon className="h-4 w-4" />}
              </span>
              <span className="truncate">{item.label}</span>
              {tab === "library" && (
                <span className="rounded-full bg-raised px-1.5 py-0.5 text-[10px] text-muted">
                  {libraryCounts[item.key]}
                </span>
              )}
            </button>
          ))}
        </nav>
      )}

      {message && (
        <div
          role="status"
          className="rounded-control border border-line bg-raised px-3 py-2 text-sm"
        >
          {message}
        </div>
      )}

      {tab === "library" && library.configured && (
        <div className="grid gap-2 rounded-card border border-line bg-surface p-3 sm:grid-cols-[minmax(12rem,1fr)_auto_auto]">
          <Input
            value={libraryQuery}
            onChange={(event) => setLibraryQuery(event.target.value)}
            placeholder={d.media.librarySearch}
          />
          <Select
            value={watchFilter}
            onChange={(event) =>
              setWatchFilter(event.target.value as typeof watchFilter)
            }
          >
            <option value="all">{d.media.allWatchStates}</option>
            <option value="unwatched">{d.media.unwatched}</option>
            <option value="progress">{d.media.inProgress}</option>
            <option value="played">{d.media.markPlayed}</option>
          </Select>
          <Select
            value={librarySort}
            onChange={(event) =>
              setLibrarySort(event.target.value as typeof librarySort)
            }
          >
            <option value="recent">{d.media.recentlyAdded}</option>
            <option value="title">A–Z</option>
            <option value="year">{d.media.year}</option>
            <option value="progress">{d.media.watchProgress}</option>
          </Select>
        </div>
      )}

      {tab === "discover" && (
        <section className="space-y-4">
          {!result.configured ? (
            <EmptyState title={d.media.configureOverseerr} />
          ) : (
            <>
              <div className="grid gap-2 rounded-card border border-line bg-surface p-3 md:grid-cols-[minmax(20rem,1fr)_auto_auto]">
                <form
                  className="grid min-w-0 grid-cols-[minmax(0,1fr)_5rem_auto] gap-2 max-sm:grid-cols-[5rem_minmax(0,1fr)]"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void runSearch(query.trim(), result.kind, mediaYear(year));
                  }}
                >
                  <Input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={d.media.searchPlaceholder}
                    aria-label={d.media.searchPlaceholder}
                    className="min-w-0 max-sm:col-span-2"
                    maxLength={120}
                  />
                  <Input
                    value={year}
                    onChange={(event) =>
                      setYear(event.target.value.replace(/\D/g, "").slice(0, 4))
                    }
                    aria-label={d.media.year}
                    placeholder={d.media.year}
                    pattern="[0-9]{4}"
                    maxLength={4}
                    inputMode="numeric"
                    className="min-w-0"
                  />
                  <Button type="submit" variant="primary" disabled={searching || loadingMore}>
                    {searching ? d.common.loading : d.common.search}
                  </Button>
                </form>
                <Select
                  value={rating}
                  onChange={(event) => setRating(event.target.value)}
                >
                  <option value="0">
                    {d.media.rating}: {d.media.all}
                  </option>
                  <option value="6">6+</option>
                  <option value="7">7+</option>
                  <option value="8">8+</option>
                </Select>
                <Select
                  aria-label={d.media.sortPage}
                  title={d.media.sortPage}
                  value={sort}
                  onChange={(event) => setSort(event.target.value)}
                >
                  <option value="default">{result.query ? d.media.relevance : d.media.popular}</option>
                  <option value="rating">{d.media.rating}</option>
                  <option value="year">{d.media.year}</option>
                  <option value="title">A–Z</option>
                </Select>
              </div>
              <div className="flex flex-wrap gap-2">
                {["all", "available", "requested", "pending", "missing"].map(
                  (value) => (
                    <button
                      key={value}
                      onClick={() => setAvailability(value)}
                      className={`min-h-9 rounded-full border px-3 py-1.5 text-sm ${availability === value ? "border-accent bg-accent/10 text-accent" : "border-line text-muted hover:bg-raised"}`}
                    >
                      {value === "all"
                        ? d.media.all
                        : value === "available"
                          ? d.media.available
                          : value === "requested"
                            ? d.media.requested
                            : value === "pending"
                              ? d.media.pending
                              : d.media.missing}
                    </button>
                  ),
                )}
              </div>
              {filtered.length ? (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6">
                  {filtered.map((item) => (
                    <MediaPoster
                      key={`${item.kind}-${item.id}`}
                      item={item}
                      d={d}
                      disabled={pending || !canManage}
                      onOpen={() => openMediaDetails(item)}
                      onRequest={() => openMediaDetails(item)}
                    />
                  ))}
                </div>
              ) : !discoveryError && (
                <EmptyState title={searching || !discoverLoaded ? d.common.loading : result.unavailable ? d.media.discoveryUnavailable : d.media.noResults} />
              )}
              {discoveryError && <p role="status" className="text-center text-sm text-muted">{discoveryError}</p>}
              {result.page < result.pages && (
                <div className="text-center">
                  <Button
                    disabled={searching || loadingMore}
                    onClick={() => void runSearch(result.query, result.kind, result.year, result.page + 1)}
                  >
                    {loadingMore ? d.common.loading : d.media.loadMore}
                  </Button>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {tab === "library" &&
        (!library.configured ? (
          <EmptyState title={d.media.configureJellyfin} />
        ) : libraryItems.length ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6">
            {libraryItems.map((item) => (
              <LibraryPoster
                key={item.id}
                item={item}
                d={d}
                webLink={webLink(item.id)}
                watched={history.some((entry) => entry.jellyfinId === item.id)}
                onWatch={() => addToHistory(item)}
                onDetails={() => openLibraryDetails(item)}
                onOpenApp={() => openApp(item.id)}
                hasApp={!!jellyfin.appUrl}
              />
            ))}
          </div>
        ) : (
          <EmptyState title={d.media.noResults} />
        ))}

      {tab === "history" && (
        <WatchJournal
          d={dictionary}
          entries={history}
          onChange={setHistory}
          jellyfinConfigured={library.configured}
          jellyfinProfiles={jellyfinProfiles}
          initialJellyfinUserId={jellyfinUserId}
        />
      )}

      {tab === "requests" &&
        (requests.length || automationTasks.length ? (
          <div className="space-y-5">
            {requests.length > 0 && (
              <section className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">
                    {d.media.overseerrRequests}
                  </h2>
                  <Input
                    type="search"
                    value={requestQuery}
                    onChange={(event) => updateRequestView({ query: event.target.value, filter: requestFilter })}
                    maxLength={120}
                    placeholder={d.media.requestSearchPlaceholder}
                    aria-label={d.media.requestSearch}
                    className="w-full sm:w-64"
                  />
                </div>
                <div className="flex flex-wrap gap-1" role="group" aria-label={d.media.requests}>
                    {([
                      ["all", d.media.all],
                      ["attention", d.media.requestFilterAttention],
                      ["active", d.media.requestFilterActive],
                      ["library", d.media.requestInLibrary],
                    ] as const).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={requestFilter === key}
                        onClick={() => updateRequestView({ query: requestQuery, filter: key })}
                        className={`rounded-control border px-2.5 py-1.5 text-xs font-medium focus-visible:outline focus-visible:outline-accent ${requestFilter === key ? "border-accent text-text" : "border-line text-muted hover:text-text"}`}
                      >
                        {label} <span className="tabular-nums">{key === "all" ? matchingRequests.length : matchingRequests.filter((row) => row.group === key).length}</span>
                      </button>
                    ))}
                </div>
                {visibleRequests.length === 0 && (
                  <EmptyState title={requestOffset === null ? d.media.noResults : d.media.noLoadedRequestMatches} />
                )}
                {visibleRequests.map(({ item, availability, queueIssue }) => (
              <div
                key={item.id}
                className="flex items-center gap-3 rounded-card border border-line bg-surface p-3"
              >
                {item.poster ? (
                  <img
                    src={item.poster}
                    alt=""
                    className="h-16 w-11 rounded-md object-cover"
                  />
                ) : (
                  <div className="h-16 w-11 rounded-md bg-raised" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-baseline gap-2">
                    {item.tmdbId ? (
                      <button
                        type="button"
                        className="min-w-0 truncate rounded-sm text-left font-medium underline decoration-line underline-offset-4 hover:text-accent focus-visible:outline focus-visible:outline-accent"
                        aria-haspopup="dialog"
                        onClick={() => openRequestDetails(item)}
                      >
                        {item.title}
                      </button>
                    ) : (
                      <span className="truncate font-medium">{item.title}</span>
                    )}
                    {item.year && <span className="shrink-0 text-xs tabular-nums text-muted">{item.year}</span>}
                  </div>
                  <p className="text-xs text-muted">
                    {item.requestedBy} ·{" "}
                    {item.createdAt
                      ? new Date(item.createdAt).toLocaleDateString(d.lang)
                      : ""}
                  </p>
                  {item.status === "failed" ? (
                    <p className="mt-2 text-sm text-danger">
                      {item.kind === "movie" ? d.media.movieRequestFailed : d.media.seriesRequestFailed}
                    </p>
                  ) : (
                    <RequestProgress
                      status={item.status}
                      availability={availability}
                      download={item.status === "approved" ? matchRequestDownload(item, downloads, downloadLinks) : undefined}
                      hasQueueIssue={!!queueIssue}
                      importing={item.status === "approved" && automationTasks.some(
                        (task) => task.state === "importing" && task.download && isRequestDownload(item, task.download),
                      )}
                      d={d}
                    />
                  )}
                  {queueIssue?.problem && (
                    <p className={`mt-2 break-words text-xs ${queueIssue.problem.severity === "error" ? "text-danger" : "text-warn"}`}>
                      <span className="font-medium">{queueIssue.server}</span>{" · "}
                      {queueIssue.problem.message || (queueIssue.problem.severity === "error"
                        ? d.media.requestQueueError : d.media.requestQueueWarning)}
                    </p>
                  )}
                  {availability && item.jellyfinItemId && webBase && (
                    <a
                      href={webLink(item.jellyfinItemId)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-2 inline-flex rounded-control border border-line px-2.5 py-1.5 text-xs font-medium hover:border-accent hover:text-accent focus-visible:outline focus-visible:outline-accent"
                    >
                      {d.media.openJellyfin}
                    </a>
                  )}
                </div>
                <Badge
                  tone={
                    availability === "available" || item.status === "approved"
                      ? "ok"
                      : item.status === "pending"
                        ? "warn"
                        : item.status === "failed" ? "danger" : "neutral"
                  }
                >
                  {availability === "available" ? d.media.requestInLibrary
                    : availability === "partial" ? d.media.requestPartlyInLibrary
                    : item.status === "pending" ? d.media.pending
                    : item.status === "approved" ? d.media.approved
                    : item.status === "declined" ? d.media.declined
                    : item.status === "failed" ? d.media.activityFailed
                    : item.status === "completed" ? d.media.activityCompleted
                    : d.common.unknown}
                </Badge>
                {canManage && (
                  <Button
                    variant="quiet"
                    disabled={pending}
                    onClick={() =>
                      startTransition(async () => {
                        const response = await cancelMediaRequest(item.id);
                        if (response.ok) {
                          requestRevision.current += 1;
                          setRequests((current) => current.filter((entry) => entry.id !== item.id));
                        } else {
                          setMessage(response.error ?? d.common.failed);
                        }
                      })
                    }
                  >
                    {d.media.cancelRequest}
                  </Button>
                )}
              </div>
                ))}
                {requestPageError && <p role="alert" className="text-sm text-danger">{d.media.loadMoreFailed}</p>}
                {requestOffset !== null && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <Button variant="ghost" disabled={requestPageLoading} onClick={() => void loadOlderRequests()}>
                      {requestPageLoading ? d.common.loading : d.media.loadMore}
                    </Button>
                    {requestTotal !== null && requestTotal > requests.length && (
                      <span className="text-xs tabular-nums text-muted">
                        {d.media.requestArchiveCount
                          .replace("{loaded}", requests.length.toLocaleString(d.lang))
                          .replace("{total}", requestTotal.toLocaleString(d.lang))}
                      </span>
                    )}
                  </div>
                )}
              </section>
            )}
            {automationTasks.length > 0 && (
              <section className="space-y-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted">
                  {d.media.automationActivity}
                </p>
                {automationTasks.map((task) => (
                  <AutomationTaskRow key={task.id} task={task} d={d} />
                ))}
              </section>
            )}
          </div>
        ) : (
          <EmptyState
            title={
              result.configured
                ? d.media.noRequests
                : d.media.configureOverseerr
            }
          />
        ))}

      {tab === "downloads" &&
        (!initialDownloads.configured ? (
          <EmptyState title={d.media.configureQbit} />
        ) : downloads.length ? (
          <div className="space-y-2">
            {downloadsUnavailable && <p role="status" className="text-sm text-warn">{d.media.downloadListUnavailable}</p>}
            {downloads.map((item) => (
              <DownloadRow
                key={item.hash}
                item={item}
                d={d}
                disabled={pending || !canManage}
                onAction={(action, deleteFiles) =>
                  startTransition(async () => {
                    const response = await manageDownload(
                      item.hash,
                      action,
                      deleteFiles,
                    );
                    if (!response.ok) {
                      setMessage(response.error ?? d.common.failed);
                      return;
                    }
                    downloadRevision.current += 1;
                    if (action === "delete") {
                      setDownloads((current) => current.filter((entry) => entry.hash !== item.hash));
                    }
                  })
                }
              />
            ))}
          </div>
        ) : (
          <EmptyState title={downloadsUnavailable ? d.media.downloadListUnavailable : d.media.noDownloads} />
        ))}
      <Dialog
        open={!!selected}
        onClose={() => {
          setSelected(null);
          setSelectedDetails(null);
        }}
        title={selected?.title ?? d.media.details}
        wide
      >
        {selected && (selectedDetails || selectedDetailsError ? (
          <>
            {selectedDetailsError && <MediaActionError message={selectedDetailsError} d={d} loginHref={loginHref} />}
            <MediaDetails
              key={`${selected.kind}:${selected.id}`}
              item={selectedDetails ?? { ...selected, genres: [], studios: [], seasons: [] }}
              profiles={selectedProfiles}
              d={d}
              disabled={pending || !canManage || selectedDetailsError === "unauthorized"}
              requestError={requestError}
              loginHref={loginHref}
              onClose={() => setSelected(null)}
              onRequest={selectedFromRequest ? undefined : options => sendRequest(selected, options)}
              onOpenDownloads={openDownloads}
            />
          </>
        ) : (
          <div className="py-12 text-center text-sm text-muted">{d.media.loadingDetails}</div>
        ))}
      </Dialog>
      <Dialog
        open={!!librarySelected}
        onClose={() => {
          setLibrarySelected(null);
          setLibraryDetails(null);
        }}
        title={librarySelected?.title ?? d.media.details}
        wide
      >
        {librarySelected &&
          (libraryDetails ? (
            <LibraryDetails
              item={libraryDetails}
              d={d}
              webLink={webLink(libraryDetails.id)}
              onOpenApp={() => openApp(libraryDetails.id)}
              hasApp={!!jellyfin.appUrl}
            />
          ) : libraryDetailsError ? (
            <EmptyState title={libraryDetailsError} />
          ) : (
            <div className="py-12 text-center text-sm text-muted">
              {d.media.loadingDetails}
            </div>
          ))}
      </Dialog>
    </div>
  );
}

function MediaPoster({
  item,
  d,
  disabled,
  onOpen,
  onRequest,
}: {
  item: MediaCard;
  d: MediaDictionary;
  disabled: boolean;
  onOpen: () => void;
  onRequest: () => void;
}) {
  const label =
    item.status === "available"
      ? d.media.available
      : item.status === "partially-available"
        ? d.media.partlyAvailable
        : item.status === "requested"
          ? d.media.requested
          : item.status === "pending"
            ? d.media.pending
            : d.media.missing;
  return (
    <article className="group overflow-hidden rounded-card border border-line bg-surface">
      <button
        type="button"
        onClick={onOpen}
        className="relative block aspect-[2/3] w-full overflow-hidden bg-raised text-left"
      >
        {item.poster ? (
          <img
            src={item.poster}
            alt=""
            loading="lazy"
            className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]"
          />
        ) : (
          <div className="flex h-full items-center justify-center text-4xl text-faint">
            {item.kind === "tv" ? "▣" : "▶"}
          </div>
        )}
        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 to-transparent p-3 pt-10 text-white">
          <p className="line-clamp-2 text-sm font-semibold">{item.title}</p>
          {item.originalTitle && item.originalTitle.toLocaleLowerCase() !== item.title.toLocaleLowerCase() && (
            <p className="mt-0.5 truncate text-xs text-white/65">{item.originalTitle}</p>
          )}
          <p className="mt-1 text-xs text-white/70">
            {item.year ?? "—"}
            {item.rating ? ` · ★ ${item.rating.toFixed(1)}` : ""}
          </p>
        </div>
        <div className="absolute left-2 top-2">
          <Badge tone={statusTone(item.status)}>{label}</Badge>
        </div>
      </button>
      <div className="space-y-2 p-3">
        <p className="line-clamp-3 min-h-[3.75rem] text-xs leading-5 text-muted">
          {item.overview || label}
        </p>
        {item.status === "missing" ? (
          <Button
            size="sm"
            variant="primary"
            disabled={disabled}
            className="w-full"
            onClick={onRequest}
          >
            {d.media.request}
          </Button>
        ) : (
          <Button size="sm" className="w-full" onClick={onOpen}>
            {d.media.details}
          </Button>
        )}
      </div>
    </article>
  );
}

function MediaDetails({
  item,
  profiles,
  d,
  disabled,
  onClose,
  onRequest,
  requestError,
  loginHref,
  onOpenDownloads,
}: {
  item: MediaDetailsData;
  profiles: MediaQualityProfile[];
  d: MediaDictionary;
  disabled: boolean;
  onClose: () => void;
  requestError: string;
  loginHref: string;
  onOpenDownloads: () => void;
  onRequest?: (options: {
    is4k: boolean;
    seasons?: number[];
    profileKey?: string;
  }) => void;
}) {
  const [quality, setQuality] = useState(profiles[0]?.key ?? "standard");
  const [allSeasons, setAllSeasons] = useState(true);
  const [seasons, setSeasons] = useState<number[]>([]);
  const metadata = [
    item.kind === "movie" ? d.media.movies : d.media.series,
    item.year,
    item.runtimeMinutes ? `${item.runtimeMinutes} ${d.media.minutes}` : null,
    item.rating ? `★ ${item.rating.toFixed(1)}` : null,
    item.releaseStatus,
  ].filter(Boolean);
  const toggleSeason = (number: number) =>
    setSeasons((current) =>
      current.includes(number)
        ? current.filter((value) => value !== number)
        : [...current, number],
    );
  const selectedProfile = profiles.find((profile) => profile.key === quality);

  return (
    <div className="space-y-5">
      <div className="relative min-h-36 overflow-hidden rounded-2xl bg-raised">
        {item.backdrop && (
          <img
            src={item.backdrop}
            alt=""
            className="h-52 w-full object-cover opacity-70 sm:h-72"
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-black via-black/20 to-transparent" />
        <div className="absolute inset-x-0 bottom-0 p-5 text-white">
          <p className="text-2xl font-semibold">{item.title}</p>
          {item.originalTitle && item.originalTitle !== item.title && (
            <p className="text-sm text-white/60">{item.originalTitle}</p>
          )}
          <p className="mt-2 text-sm text-white/75">{metadata.join(" · ")}</p>
        </div>
      </div>
      {item.tagline && (
        <p className="text-lg italic text-muted">“{item.tagline}”</p>
      )}
      {item.genres.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {item.genres.map((genre) => (
            <Badge key={genre}>{genre}</Badge>
          ))}
        </div>
      )}
      <p className="whitespace-pre-line text-sm leading-6 text-muted">
        {item.overview || d.media.noResults}
      </p>
      {item.studios.length > 0 && (
        <p className="text-xs text-faint">{item.studios.join(" · ")}</p>
      )}
      {item.status === "missing" && onRequest && (
        <section className="rounded-2xl border border-accent/30 bg-accent/5 p-4">
          <div className="mb-3">
            <p className="font-semibold">{d.media.downloadSetup}</p>
            <p className="text-xs text-muted">{d.media.downloadSetupHint}</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <FieldLabel label={d.media.quality}>
              <Select
                value={quality}
                onChange={(event) => setQuality(event.target.value)}
              >
                {profiles.length ? (
                  profiles.map((profile) => (
                    <option key={profile.key} value={profile.key}>
                      {profile.label}
                    </option>
                  ))
                ) : (
                  <>
                    <option value="standard">{d.media.standardQuality}</option>
                    <option value="4k">4K / UHD</option>
                  </>
                )}
              </Select>
            </FieldLabel>
            {item.kind === "tv" && item.seasons.length > 0 && (
              <FieldLabel label={d.media.seasons}>
                <label className="mb-2 flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={allSeasons}
                    onChange={(event) => setAllSeasons(event.target.checked)}
                  />
                  {d.media.allSeasons}
                </label>
                {!allSeasons && (
                  <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
                    {item.seasons.map((season) => (
                      <button
                        key={season.number}
                        type="button"
                        onClick={() => toggleSeason(season.number)}
                        className={`rounded-full border px-2.5 py-1 text-xs ${seasons.includes(season.number) ? "border-accent bg-accent/10 text-accent" : "border-line text-muted"}`}
                      >
                        {season.name || `${d.media.seasons} ${season.number}`} ·{" "}
                        {season.episodeCount}
                      </button>
                    ))}
                  </div>
                )}
              </FieldLabel>
            )}
          </div>
          <Button
            className="mt-4 w-full"
            variant="primary"
            disabled={
              disabled ||
              (item.kind === "tv" && !allSeasons && seasons.length === 0)
            }
            onClick={() =>
              onRequest({
                is4k: selectedProfile?.is4k ?? quality === "4k",
                profileKey: selectedProfile?.key,
                seasons:
                  item.kind === "tv" && !allSeasons ? seasons : undefined,
              })
            }
          >
            {d.media.confirmRequest}
          </Button>
          {requestError && <MediaActionError message={requestError} d={d} loginHref={loginHref} />}
        </section>
      )}
      {item.status !== "missing" && (
        <div className="rounded-control border border-line bg-raised p-3 text-sm">
          <Badge tone={statusTone(item.status)}>
            {item.status === "available"
              ? d.media.available
              : item.status === "pending"
                ? d.media.pending
                : d.media.requested}
          </Badge>
          <span className="ml-2 text-muted">{d.media.alreadyTracked}</span>
        </div>
      )}
      <ReleaseSearchPanel item={item} d={d} disabled={disabled} onOpenDownloads={onOpenDownloads} loginHref={loginHref} />
      <div className="flex justify-end">
        <Button onClick={onClose}>{d.common.close}</Button>
      </div>
    </div>
  );
}

function ReleaseSearchPanel({
  item,
  d,
  disabled,
  onOpenDownloads,
  loginHref,
}: {
  item: MediaDetailsData;
  d: MediaDictionary;
  disabled: boolean;
  onOpenDownloads: () => void;
  loginHref: string;
}) {
  const [query, setQuery] = useState(item.title || item.originalTitle || "");
  const [season, setSeason] = useState(item.seasons[0]?.number ?? 1);
  const [result, setResult] = useState<RawReleaseSearch | null>(null);
  const [notice, setNotice] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [sending, setSending] = useState<string | null>(null);
  const sendingLock = useRef(false);
  const [sendError, setSendError] = useState<{ id: string; message: string } | null>(null);
  const [sent, setSent] = useState<Map<string, "queued" | "accepted">>(new Map());
  const [releasePending, startReleaseTransition] = useTransition();

  const search = () => {
    const submittedQuery = query.trim();
    if (!submittedQuery) return;
    setNotice("");
    startReleaseTransition(async () => {
      try {
        const next = await searchProwlarrReleases({
          kind: item.kind,
          mediaId: item.id,
          tvdbId: item.tvdbId,
          query: submittedQuery,
          title: item.title,
          originalTitle: item.originalTitle,
          season,
        });
        setResult(next);
        setAppliedQuery(submittedQuery);
        if (next.error)
          setNotice(
            next.error === "prowlarrAuth"
              ? d.media.prowlarrAuth
              : next.error === "prowlarrUnavailable"
                ? d.media.prowlarrUnavailable
                : next.error,
          );
      } catch {
        setNotice(d.media.prowlarrUnavailable);
      }
    });
  };

  const send = async (releaseId: string) => {
    if (sendingLock.current) return;
    sendingLock.current = true;
    setSending(releaseId);
    setSendError(null);
    try {
      const response = await fetch("/api/media/downloads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: item.kind, query: appliedQuery, releaseId }),
      });
      const result = await response.json();
      if (response.ok && result.ok) {
        setSent(current => new Map(current).set(releaseId, result.queued === true ? "queued" : "accepted"));
        return;
      }
      const errors: Record<string, string> = {
        qbitRejectedRelease: d.media.qbitRejectedRelease,
        prowlarrAuth: d.media.prowlarrAuth,
        prowlarrUnavailable: d.media.prowlarrUnavailable,
        prowlarrNotConfigured: d.media.prowlarrNotConfigured,
      };
      setSendError({ id: releaseId, message: response.status === 401 ? "unauthorized" :
        errors[result.error] ?? result.error ?? d.common.failed });
    } catch {
      setSendError({ id: releaseId, message: d.media.downloadUnconfirmed });
    } finally {
      setSending(null);
      sendingLock.current = false;
    }
  };

  return (
    <section className="space-y-3 rounded-2xl border border-line bg-surface p-4">
      <div>
        <p className="font-semibold">{d.media.manualReleaseSearch}</p>
        <p className="mt-1 text-xs leading-5 text-muted">
          {d.media.manualReleaseSearchHint}
        </p>
      </div>
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={d.media.releaseQuery}
          maxLength={160}
        />
        {item.kind === "tv" && item.seasons.length > 0 && (
          <Select
            value={season}
            onChange={(event) => setSeason(Number(event.target.value))}
          >
            {item.seasons.map((entry) => (
              <option key={entry.number} value={entry.number}>
                {entry.name || `${d.media.seasons} ${entry.number}`}
              </option>
            ))}
          </Select>
        )}
        <Button
          type="button"
          variant="primary"
          disabled={releasePending || !query.trim()}
          onClick={search}
        >
          {releasePending ? d.media.loadingDetails : d.media.searchReleases}
        </Button>
      </div>
      {notice && (
        <p role="status" className="text-xs text-muted">
          {notice}
        </p>
      )}
      {result && !result.configured && (
        <p className="rounded-control border border-warn/30 bg-warn/5 p-3 text-sm text-warn">
          {d.media.prowlarrNotConfigured}
        </p>
      )}
      {result?.configured && !result.error && result.releases.length === 0 && (
        <p className="rounded-control bg-raised p-3 text-sm text-muted">
          {d.media.noRawReleases}
        </p>
      )}
      {result && result.releases.length > 0 && (
        <div className="max-h-[32rem] space-y-2 overflow-y-auto pr-1">
          {result.releases.map((release) => (
            <article
              key={release.id}
              className="rounded-xl border border-line bg-raised p-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-medium leading-5">
                    {release.title}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
                    <Badge tone="neutral">{release.indexer}</Badge>
                    {release.size > 0 && <span>{size(release.size)}</span>}
                    {releasePeerCount(release) !== undefined && <span>{d.media.peers} {releasePeerCount(release)}</span>}
                  {release.seeders !== undefined && (
                      <span>
                        {release.seeders} {d.media.seeds}
                      </span>
                    )}
                    {release.leechers !== undefined && (
                      <span>
                        {release.leechers} {d.media.leeches}
                      </span>
                    )}
                    {release.publishedAt && (
                      <span>
                        {new Date(release.publishedAt).toLocaleDateString(d.lang)}
                      </span>
                    )}
                  </div>
                </div>
                <Badge
                  tone={
                    release.approved === true
                      ? "ok"
                      : release.approved === false
                        ? "danger"
                        : "neutral"
                  }
                >
                  {release.approved === true
                    ? d.media.releaseAccepted
                    : release.approved === false
                      ? d.media.releaseRejected
                      : d.media.rawRelease}
                </Badge>
              </div>
              {release.rejections.length > 0 && (
                <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-danger">
                  {release.rejections.map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
              )}
              {release.notReturnedByArr && (
                <p className="mt-2 text-xs leading-5 text-danger">
                  {d.media.releaseNotReturnedByArr}
                </p>
              )}
              <div className="mt-3 flex flex-wrap justify-end gap-2">
                {release.infoUrl && (
                  <a
                    href={release.infoUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="rounded-control border border-line px-3 py-1.5 text-xs font-medium hover:bg-surface"
                  >
                    {d.media.details}
                  </a>
                )}
                <Button
                  size="sm"
                  variant="primary"
                  disabled={disabled || releasePending || !!sending || sent.has(release.id)}
                  onClick={() => void send(release.id)}
                >
                  {sending === release.id ? d.media.sendingToQbit : sent.has(release.id) ? d.media.sentToQbit : d.media.sendToQbit}
                </Button>
              </div>
              {sent.has(release.id) && (
                <div role="status" className="mt-2 flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span className={sent.get(release.id) === "queued" ? "text-ok" : "text-muted"}>
                    {sent.get(release.id) === "queued" ? d.media.qbitQueuedRelease : d.media.qbitAcceptedRelease}
                  </span>
                  <Button size="sm" onClick={onOpenDownloads}>{d.media.openDownloads}</Button>
                </div>
              )}
              {sendError?.id === release.id && <MediaActionError message={sendError.message} d={d} loginHref={loginHref} />}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function FieldLabel({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-medium text-muted">
        {label}
      </span>
      {children}
    </label>
  );
}

function LibraryPoster({
  item,
  d,
  webLink,
  watched,
  onWatch,
  onDetails,
  onOpenApp,
  hasApp,
}: {
  item: JellyfinLibraryItem;
  d: MediaDictionary;
  webLink: string;
  watched: boolean;
  onWatch: () => void;
  onDetails: () => void;
  onOpenApp: () => void;
  hasApp: boolean;
}) {
  return (
    <article className="group overflow-hidden rounded-card border border-line bg-surface">
      <button
        type="button"
        onClick={onDetails}
        className="relative block aspect-[2/3] w-full bg-raised text-left"
      >
        {item.poster ? (
          <img
            src={item.poster}
            alt=""
            loading="lazy"
            className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.02]"
          />
        ) : null}
        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 to-transparent p-3 pt-12 text-white">
          <p className="line-clamp-2 text-sm font-semibold">{item.title}</p>
          <p className="text-xs text-white/70">
            {item.year ?? ""}
            {item.played ? ` · ${d.media.markPlayed}` : ""}
          </p>
        </div>
        {item.progress > 0 && (
          <div className="absolute inset-x-2 bottom-1">
            <Meter value={item.progress} tone="ok" />
          </div>
        )}
      </button>
      <div className="flex flex-col gap-2 p-3">
        <Button size="sm" onClick={onDetails}>
          {d.media.details}
        </Button>
        <Button size="sm" disabled={watched} onClick={onWatch}>
          {watched ? d.media.inWatched : d.media.addWatched}
        </Button>
        {hasApp && (
          <Button size="sm" variant="primary" onClick={onOpenApp}>
            {d.media.openApp}
          </Button>
        )}
        <a
          href={webLink}
          target="_blank"
          rel="noreferrer"
          className="rounded-control border border-line px-2.5 py-1 text-center text-xs font-medium hover:bg-raised"
        >
          {d.media.openWeb}
        </a>
      </div>
    </article>
  );
}

function LibraryDetails({
  item,
  d,
  webLink,
  onOpenApp,
  hasApp,
}: {
  item: JellyfinDetails;
  d: MediaDictionary;
  webLink: string;
  onOpenApp: () => void;
  hasApp: boolean;
}) {
  const [seasonId, setSeasonId] = useState(item.seasons[0]?.id ?? "");
  const episodes = item.episodes.filter(
    (episode) => episode.seasonId === seasonId,
  );
  const metadata = [
    item.kind === "movie" ? d.media.movies : d.media.series,
    item.year ? String(item.year) : "",
    item.runtimeMinutes ? `${item.runtimeMinutes} ${d.media.minutes}` : "",
    item.rating ? `★ ${item.rating.toFixed(1)}` : "",
    item.officialRating ?? "",
  ].filter(Boolean);

  return (
    <div className="space-y-5">
      <div className="grid gap-5 sm:grid-cols-[10rem_1fr]">
        <div className="overflow-hidden rounded-xl bg-raised">
          {item.poster && (
            <img
              src={item.poster}
              alt=""
              className="aspect-[2/3] h-full w-full object-cover"
            />
          )}
        </div>
        <div className="space-y-3">
          <div>
            <p className="text-xl font-semibold">{item.title}</p>
            <p className="mt-1 text-sm text-muted">{metadata.join(" · ")}</p>
          </div>
          {item.genres.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {item.genres.map((genre) => (
                <Badge key={genre}>{genre}</Badge>
              ))}
            </div>
          )}
          <p className="whitespace-pre-line text-sm leading-6 text-muted">
            {item.overview || d.media.noOverview}
          </p>
          {item.studios.length > 0 && (
            <p className="text-xs text-faint">{item.studios.join(" · ")}</p>
          )}
          <div className="flex flex-wrap gap-2">
            {hasApp && (
              <Button variant="primary" onClick={onOpenApp}>
                {d.media.openApp}
              </Button>
            )}
            <a
              href={webLink}
              target="_blank"
              rel="noreferrer"
              className="rounded-control border border-line px-3 py-2 text-sm font-medium hover:bg-raised"
            >
              {d.media.openWeb}
            </a>
          </div>
        </div>
      </div>
      {item.progress > 0 && (
        <div>
          <div className="mb-1 flex justify-between text-xs text-muted">
            <span>{d.media.watchProgress}</span>
            <span>{Math.round(item.progress)}%</span>
          </div>
          <Meter value={item.progress} tone="ok" />
        </div>
      )}
      {item.people.length > 0 && (
        <section>
          <p className="mb-2 text-sm font-semibold">{d.media.cast}</p>
          <div className="flex flex-wrap gap-2">
            {item.people.map((person) => (
              <span
                key={`${person.name}-${person.role}`}
                className="rounded-full border border-line bg-raised px-2.5 py-1 text-xs"
              >
                <span className="font-medium">{person.name}</span>
                {person.role && (
                  <span className="text-muted"> · {person.role}</span>
                )}
              </span>
            ))}
          </div>
        </section>
      )}
      {item.seasons.length > 0 && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-semibold">{d.media.seasons}</p>
            <Select
              value={seasonId}
              onChange={(event) => setSeasonId(event.target.value)}
            >
              {item.seasons.map((season) => (
                <option key={season.id} value={season.id}>
                  {season.title} · {season.episodeCount} {d.media.episodes}
                </option>
              ))}
            </Select>
          </div>
          <div className="max-h-[24rem] space-y-2 overflow-y-auto pr-1">
            {episodes.length ? (
              episodes.map((episode) => (
                <article
                  key={episode.id}
                  className="rounded-xl border border-line bg-surface p-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium">
                        {episode.number ? `${episode.number}. ` : ""}
                        {episode.title}
                      </p>
                      <p className="mt-0.5 text-xs text-muted">
                        {episode.runtimeMinutes
                          ? `${episode.runtimeMinutes} ${d.media.minutes}`
                          : ""}
                        {episode.played ? ` · ${d.media.markPlayed}` : ""}
                      </p>
                    </div>
                    {episode.progress > 0 && (
                      <Badge tone="accent">
                        {Math.round(episode.progress)}%
                      </Badge>
                    )}
                  </div>
                  {episode.overview && (
                    <p className="mt-2 line-clamp-3 text-xs leading-5 text-muted">
                      {episode.overview}
                    </p>
                  )}
                  {episode.progress > 0 && (
                    <div className="mt-2">
                      <Meter value={episode.progress} tone="ok" />
                    </div>
                  )}
                </article>
              ))
            ) : (
              <EmptyState title={d.media.noEpisodes} />
            )}
          </div>
        </section>
      )}
    </div>
  );
}

function RequestProgress({
  status,
  availability,
  importing,
  hasQueueIssue,
  download,
  d,
}: {
  status: string;
  availability?: RequestLibraryAvailability;
  importing?: boolean;
  hasQueueIssue: boolean;
  download?: DownloadItem | null;
  d: MediaDictionary;
}) {
  const percent = download
    ? Math.max(0, Math.min(100, download.progress))
    : 0;
  const stage = mediaRequestStage({ availability, progress: download ? percent : undefined, importing });
  const current = stage === "available" || stage === "downloaded" || stage === "importing" || status === "completed"
    ? 3 : stage === "downloading" ? 2 : status === "approved" ? 1 : 0;
  const note = stage === "importing" ? d.media.activityImporting
    : stage === "downloaded" ? d.media.requestFileDownloaded
    : status === "approved" && stage === "unconfirmed" && !hasQueueIssue ? d.media.requestDownloadUnconfirmed
    : null;
  const steps = [d.media.requested, d.media.approved, d.media.downloading];
  return (
    <div className="mt-2 max-w-xl">
      <div className="flex items-center">
        {steps.map((step, index) => (
          <div
            key={step}
            className="flex min-w-0 flex-1 items-center last:flex-none"
          >
            <span
              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] ${index <= current ? "bg-accent text-white" : "bg-raised text-faint"}`}
            >
              {index < current ? "✓" : index + 1}
            </span>
            <span
              className={`ml-1 truncate text-[10px] ${index <= current ? "text-text" : "text-faint"}`}
            >
              {step}
            </span>
            {index < steps.length - 1 && (
              <span
                className={`mx-2 h-px min-w-3 flex-1 ${index < current ? "bg-accent" : "bg-line"}`}
              />
            )}
          </div>
        ))}
      </div>
      {note && <p className="mt-2 text-xs text-muted">{note}</p>}
      {download && stage !== "available" && (
        <div className="mt-2 rounded-control border border-line bg-raised/60 px-2.5 py-2">
          <div className="mb-1.5 flex items-center justify-between gap-3 text-[11px] text-muted">
            <span className="truncate">{download.name}</span>
            <span className="shrink-0 font-mono tabular-nums text-text">
              {percent >= 10 ? Math.floor(percent) : percent.toFixed(1)}%
            </span>
          </div>
          <Meter value={percent} tone="ok" />
          <p className="mt-1.5 text-[11px] text-faint">
            ↓ {speed(download.downloadSpeed)} · {eta(download.eta)} ·{" "}
            {size(download.size)}
          </p>
        </div>
      )}
    </div>
  );
}

function AutomationTaskRow({
  task,
  d,
}: {
  task: MediaAutomationTask;
  d: MediaDictionary;
}) {
  const stateLabels: Record<MediaAutomationTask["state"], string> = {
    tracked: d.media.activityTracked,
    searching: d.media.activitySearching,
    searched: d.media.activitySearched,
    queued: d.media.activityQueued,
    downloading: d.media.downloading,
    importing: d.media.activityImporting,
    failed: d.media.activityFailed,
    completed: d.media.activityCompleted,
  };
  const tone =
    task.state === "failed"
      ? "danger"
      : task.state === "completed" || task.state === "tracked"
        ? "ok"
        : task.state === "searching" || task.state === "queued"
          ? "warn"
          : "accent";
  return (
    <article className="rounded-card border border-line bg-surface p-3.5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <img
              src={serviceLogo(task.service)}
              alt=""
              className="h-6 w-6 shrink-0 rounded-md object-contain"
            />
            <p className="truncate font-medium">{task.title}</p>
          </div>
          <p className="mt-1 text-xs text-muted">
            {task.server}
            {task.createdAt
              ? ` · ${new Date(task.createdAt).toLocaleString(d.lang)}`
              : ""}
          </p>
          {task.detail && (
            <p className="mt-1 line-clamp-2 text-xs text-faint">
              {task.detail}
            </p>
          )}
        </div>
        <Badge tone={tone}>{stateLabels[task.state]}</Badge>
      </div>
      {task.progress !== undefined && (
        <div className="mt-3">
          <div className="mb-1 flex justify-between text-[11px] text-muted">
            <span>{d.media.downloadProgress}</span>
            <span className="font-mono text-text">{task.progress.toFixed(0)}%</span>
          </div>
          <Meter value={task.progress} tone="ok" />
        </div>
      )}
    </article>
  );
}

function ServiceIssuesPanel({
  d,
  issues,
  expanded,
  refreshing,
  onRefresh,
  onToggle,
}: {
  d: MediaDictionary;
  issues: MediaServiceIssue[];
  expanded: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onToggle: () => void;
}) {
  if (issues.length === 0)
    return (
      <EmptyState
        title={d.media.servicesHealthy}
        hint={d.media.servicesHealthyHint}
        action={
          <Button size="sm" onClick={onRefresh} disabled={refreshing}>
            {d.media.refreshIssues}
          </Button>
        }
      />
    );

  return (
    <section className="overflow-hidden rounded-card border border-warn/35 bg-warn/5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-warn/20 px-4 py-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-warn" aria-hidden />
            <h2 className="font-semibold">{d.media.serviceIssues}</h2>
            <Badge tone="warn">{issues.length}</Badge>
          </div>
          <p className="mt-1 text-xs text-muted">{d.media.serviceIssuesHint}</p>
        </div>
        <Button
          size="sm"
          variant="quiet"
          disabled={refreshing}
          onClick={onRefresh}
        >
          {d.media.refreshIssues}
        </Button>
      </div>
      <div className="divide-y divide-line/70">
        {(expanded ? issues : issues.slice(0, 5)).map((issue) => (
          <div
            key={issue.key}
            className="flex items-start gap-3 px-4 py-3 text-sm"
          >
            <span
              className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${issue.severity === "error" ? "bg-danger" : "bg-warn"}`}
              aria-hidden
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{issue.indexerPause?.name ?? issue.server}</span>
                <Badge tone={issue.severity === "error" ? "danger" : "warn"}>
                  {{ sonarr: "Sonarr", radarr: "Radarr", prowlarr: "Prowlarr" }[issue.service]}
                </Badge>
                {!issue.indexerPause && <span className="text-xs text-faint">{issue.source}</span>}
              </div>
              <p className="mt-1 leading-5 text-muted">
                {issue.indexerPause ? (
                  <>
                    {d.media.indexerPausedUntil}{" "}
                    <time dateTime={issue.indexerPause.until}>
                      {new Date(issue.indexerPause.until).toLocaleString(d.lang, {
                        month: "short",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                        timeZone: "UTC",
                        timeZoneName: "short",
                      })}
                    </time>
                  </>
                ) : issue.message}
              </p>
            </div>
          </div>
        ))}
      </div>
      {issues.length > 5 && (
        <button
          type="button"
          className="w-full border-t border-warn/20 px-4 py-2.5 text-left text-xs font-medium text-muted transition-colors hover:bg-warn/10 hover:text-text"
          onClick={onToggle}
        >
          {expanded
            ? d.media.hideIssues
            : d.media.showAllIssues.replace("{count}", String(issues.length))}
        </button>
      )}
    </section>
  );
}

function DownloadRow({
  item,
  d,
  disabled,
  onAction,
}: {
  item: DownloadItem;
  d: MediaDictionary;
  disabled: boolean;
  onAction: (
    action: "pause" | "resume" | "recheck" | "delete",
    deleteFiles?: boolean,
  ) => void;
}) {
  const active = /downloading|uploading|forced|stalled/i.test(item.state);
  return (
    <article className="rounded-card border border-line bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="truncate font-medium">{item.name}</p>
            <Badge
              tone={
                /error|missing/i.test(item.state)
                  ? "danger"
                  : active
                    ? "accent"
                    : "neutral"
              }
            >
              {item.state}
            </Badge>
          </div>
          <p className="mt-1 text-xs text-muted">
            {size(item.size)} · ↓ {speed(item.downloadSpeed)} · ↑{" "}
            {speed(item.uploadSpeed)} · {eta(item.eta)}
          </p>
        </div>
        <div className="flex flex-wrap gap-1">
          <Button
            size="sm"
            disabled={disabled}
            onClick={() => onAction(active ? "pause" : "resume")}
          >
            {active ? d.media.pause : d.media.resume}
          </Button>
          <Button
            size="sm"
            disabled={disabled}
            onClick={() => onAction("recheck")}
          >
            {d.media.recheck}
          </Button>
          <Button
            size="sm"
            variant="danger"
            disabled={disabled}
            onClick={() => onAction("delete", false)}
          >
            {d.media.remove}
          </Button>
          <Button
            size="sm"
            variant="danger"
            disabled={disabled}
            onClick={() => {
              if (confirm(d.media.destructiveConfirm)) onAction("delete", true);
            }}
          >
            {d.media.removeFiles}
          </Button>
        </div>
      </div>
      <div className="mt-3">
        <Meter
          value={item.progress}
          tone={item.progress >= 100 ? "ok" : undefined}
        />
        <p className="mt-1 text-right font-mono text-[11px] text-muted">
          {item.progress.toFixed(1)}%
        </p>
      </div>
    </article>
  );
}
