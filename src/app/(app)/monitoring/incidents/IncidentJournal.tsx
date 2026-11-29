import { listThinPools, THIN_POOL_SOURCE } from "@/lib/incidents/thinPools";
import Link from "next/link";
import type { ReactNode } from "react";
import { hostPressureLabels } from "@/lib/incidents/hostPressure";
import { pressureSignalForKind, pressureSignals, PRESSURE_STALE_MS } from "@/lib/incidents/hostPressurePolicy";
import { markIncidentSeen } from "@/actions/incidents";
import { isOomEvent } from "@/lib/incidents/observations";
import { hostBootLabels, HOST_BOOT_SOURCE } from "@/lib/incidents/hostBoots";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Badge, Card, CardHeader } from "@/components/ui";
import { journalCoverage, listIncidents } from "@/lib/incidents/journal";
import { diskMountCoverage } from "@/lib/incidents/relatedIncidents";
import { listFilesystemReadings } from "@/lib/incidents/filesystems";
import { listAvailability } from "@/lib/incidents/availability";
import { listBackupReadings } from "@/lib/incidents/backups";
import { backupSetupStatus, evaluateBackup } from "@/lib/incidents/backupPolicy";
import { pbsConfig } from "@/lib/services";
import { dockerIncidentLabels, DOCKER_SOURCE } from "@/lib/incidents/dockerJournal";
import { httpIncidentLabels, HTTP_SOURCE } from "@/lib/incidents/httpJournal";
import { mediaIncidentLabels, MEDIA_QUEUE_SOURCE, MEDIA_QUEUE_STALE_MS } from "@/lib/incidents/mediaQueue";
import { listSmartReadings } from "@/lib/incidents/smartHistory";
import { maintenanceWindow } from "@/lib/incidents/notificationPolicy";
import { bytes, percent } from "@/lib/format";
import { incidentCategories, incidentReviewStatuses, type incidentFilters, type IncidentCursor } from "@/lib/incidents/filters";
import { incidentCopy, incidentTimeFormat, incidentTitle, mountStateLabel } from "./copy";
import { BackupEvidence, BackupState } from "./BackupEvidence";
import { verdictText } from "./SmartReading";

function ReadingGroup({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <details className="rounded-card border border-line bg-surface">
      <summary className="min-h-11 cursor-pointer rounded-card px-4 py-3 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
        {title}
      </summary>
      <div id={id} className="scroll-mt-24 border-t border-line">{children}</div>
    </details>
  );
}

const HISTORY_PAGE_SIZE = 50;

export async function IncidentJournal({ locale, filters, before }: {
  locale: string;
  filters: ReturnType<typeof incidentFilters>;
  before?: IncidentCursor;
}) {
  const d = incidentCopy(locale);
  const time = incidentTimeFormat(locale);
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const now = new Date();
  const [active, history, coverage, filesystems, availability, backups, smart, pbs, pools] = await Promise.all([
    listIncidents({ ...filters, state: "active" }), listIncidents({ ...filters, state: "recovered", before, limit: HISTORY_PAGE_SIZE + 1 }), journalCoverage(now), listFilesystemReadings(now),
    listAvailability(now), listBackupReadings(now), listSmartReadings(now), pbsConfig().catch(() => null), listThinPools(now),
  ]);
  const recovered = history.slice(0, HISTORY_PAGE_SIZE);
  const last = recovered.at(-1);
  const historyParams = new URLSearchParams({ view: "incidents" });
  if (filters.category) historyParams.set("category", filters.category);
  if (filters.review) historyParams.set("review", filters.review);
  const recentHistoryUrl = `/monitoring?${historyParams}#history`;
  if (last) historyParams.set("before", `${last.lastObservedAt.getTime()}:${last.id}`);
  const olderHistoryUrl = history.length > HISTORY_PAGE_SIZE ? `/monitoring?${historyParams}#history` : null;
  const labels = new Map([...availability, ...backups, ...smart].map(row => [`${row.sourceId}/${row.resourceId}`, row.reading.label]));
  for (const pool of pools) labels.set(`${THIN_POOL_SOURCE}/${pool.resourceId}`, pool.label);
  const incidents = [...active, ...recovered];
  const [dockerLabels, httpLabels, mediaLabels, pressureLabels, bootLabels] = await Promise.all([
    dockerIncidentLabels(incidents.filter(row => row.sourceId === DOCKER_SOURCE).map(row => row.openingEventId)),
    httpIncidentLabels(incidents.filter(row => row.sourceId === HTTP_SOURCE).map(row => row.openingEventId)),
    mediaIncidentLabels(incidents.filter(row => row.sourceId === MEDIA_QUEUE_SOURCE).map(row => row.openingEventId)),
    hostPressureLabels(incidents.filter(row => pressureSignalForKind(row.kind)).map(row => row.openingEventId)),
    hostBootLabels(incidents.filter(row => row.sourceId === HOST_BOOT_SOURCE).map(row => row.openingEventId)),
  ]);
  const forecastCount = filesystems.filter(({ forecast, inodeForecast }) =>
    (forecast && forecast.expectedAt > now.getTime()) || (inodeForecast && inodeForecast.expectedAt > now.getTime())
  ).length;
  const backupRiskCount = backups.filter(({ reading, stale }) =>
    stale || evaluateBackup(reading) !== "ok" || reading.failureDomain !== "independent" || !reading.restoreTest
  ).length;
  const staleSourceCount = coverage.filter(source => source.stale).length;
  const backupSetup = backupSetupStatus(!!pbs?.tokenSecret, process.env.HOMEPLACE_PBS_BACKUPS, backups.map(row => row.resourceId));
  const mountCoverage = diskMountCoverage(filesystems);
  const mountCoverageGaps = mountCoverage.unlinked.length + mountCoverage.unobserved.length;
  const risks = [
    ...(forecastCount ? [{ id: "filesystems", label: d.capacityOutlook, count: forecastCount }] : []),
    ...(backupSetup || backupRiskCount ? [{ id: "backups", label: backupSetup ? d.backupSetup[backupSetup] : d.backupIssue, count: backupRiskCount }] : []),
    ...(mountCoverage.invalid || mountCoverageGaps ? [{
      id: "mount-coverage",
      label: mountCoverage.invalid ? d.invalidDiskMountConfig : d.diskMountCoverageGap,
      count: mountCoverageGaps,
    }] : []),
    ...(staleSourceCount || !coverage.length ? [{ id: "coverage", label: coverage.length ? d.sourceWarning : d.noSource, count: staleSourceCount }] : []),
  ];
  const orderedActive = [...active.filter(row => row.severity !== "warn"), ...active.filter(row => row.severity === "warn")];
  const filtered = filters.category !== undefined || filters.review !== undefined;
  const selectClass = "min-h-11 rounded-control border border-line bg-surface px-3 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent";
  function renderIncidents(rows: typeof active, empty: string) {
    if (!rows.length) return <p className="px-4 py-3 text-sm text-muted">{empty}</p>;

    return (
      <ul className="divide-y divide-line">
        {rows.map(incident => {
          const eventId = incident.openingEventId;
          const observed = incident.status === "observed";
          const label = isOomEvent(incident.kind) ? incident.sourceId : dockerLabels.get(eventId) ?? httpLabels.get(eventId) ?? mediaLabels.get(eventId) ?? pressureLabels.get(eventId) ?? bootLabels.get(eventId)
            ?? labels.get(`${incident.sourceId}/${incident.resourceId}`) ?? incident.resourceId;
          const unconfirmed = incident.kind === "media.queue" && now.getTime() - incident.lastObservedAt.getTime() >= MEDIA_QUEUE_STALE_MS;
          const pressureStale = pressureSignalForKind(incident.kind) && now.getTime() - incident.lastObservedAt.getTime() >= PRESSURE_STALE_MS;
          const pressureUnconfirmed = incident.kind === pressureSignals.swap.kind ? d.swapUnconfirmed
            : incident.kind === pressureSignals["write-latency"].kind ? d.diskWriteUnconfirmed
            : incident.kind === pressureSignals["read-latency"].kind ? d.diskReadUnconfirmed : d.pressureUnconfirmed;
          const warning = incident.severity === "warn";
          const restart = incident.kind === "docker.restart";
          const observedAt = incident.recoveredAt ?? incident.lastObservedAt;
          return (
            <li key={incident.id} className="flex flex-wrap items-center">
              <Link href={`/monitoring/incidents/${incident.id}`} className="flex min-h-11 min-w-0 flex-1 flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-raised focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                <div className="min-w-0">
                  <div className="break-words text-sm font-medium">{incidentTitle(incident.kind, d)} · {label}</div>
                  <time dateTime={observedAt.toISOString()} className="text-sm text-muted">{time.format(observedAt)}</time>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {observed && <Badge tone={warning ? "warn" : "danger"}>{d.observed}</Badge>}
                  {!observed && incident.status !== "recovered" && <Badge tone={warning || unconfirmed ? "warn" : "danger"}>{pressureStale ? pressureUnconfirmed : unconfirmed ? d.mediaQueueUnconfirmed : warning ? d.warning : d.critical}</Badge>}
                  {incident.status === "recurring" && <Badge>{d.recurring} · {incident.occurrences}</Badge>}
                  {incident.status === "recovered" && !restart && <Badge tone="ok">{incident.kind === "disk.smart" ? d.smartSettled : d.restored}</Badge>}
                  {restart && <Badge>{d.restarted}</Badge>}
                  {incident.mutedUntil && incident.mutedUntil > now && <Badge>{d.mutedUntil} · {time.format(incident.mutedUntil)}</Badge>}
                  {maintenanceWindow(process.env.HOMEPLACE_INCIDENT_MAINTENANCE, incident, now) && <Badge>{d.maintenance}</Badge>}
                </div>
              </Link>
              {incident.seenAt ? <span className="mx-4 text-xs text-muted">{d.seen}</span> : (
                <form action={markIncidentSeen.bind(null, incident.id)} className="px-4">
                  <button type="submit" className="min-h-11 text-sm text-accent hover:underline">{d.markSeen}</button>
                </form>
              )}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <div className="space-y-5">
      {!before && <AutoRefresh seconds={30} />}
      <nav aria-label={d.title} className="flex flex-wrap gap-x-4 border-b border-line">
        {[["active", d.active], ["risks", d.risks], ["history", d.history], ["readings", d.readings]].map(([id, title]) => (
          <a key={id} href={`#${id}`} className="inline-flex min-h-11 items-center text-sm text-accent hover:underline">{title}</a>
        ))}
      </nav>
      <form key={`${filters.category ?? ""}:${filters.review ?? ""}`} action="/monitoring" method="get"
        className="flex flex-wrap items-end gap-3 rounded-card border border-line bg-surface p-3">
        <input type="hidden" name="view" value="incidents" />
        <div className="grid gap-1 text-xs font-medium text-muted">
          <label htmlFor="incident-category">{d.filterCategory}</label>
          <select id="incident-category" name="category" defaultValue={filters.category ?? ""} className={selectClass}>
            <option value="">{d.allCategories}</option>
            {incidentCategories.map(category => <option key={category} value={category}>{d.categories[category]}</option>)}
          </select>
        </div>
        <div className="grid gap-1 text-xs font-medium text-muted">
          <label htmlFor="incident-review-status">{d.filterReview}</label>
          <select id="incident-review-status" name="review" defaultValue={filters.review ?? ""} className={selectClass}>
            <option value="">{d.allReviews}</option>
            {incidentReviewStatuses.map(review => <option key={review} value={review}>{d.reviewStatuses[review]}</option>)}
          </select>
        </div>
        <button type="submit" className="min-h-11 rounded-control bg-raised px-3 text-sm font-medium hover:underline">{d.applyFilters}</button>
        {filtered && <Link href="/monitoring?view=incidents" className="inline-flex min-h-11 items-center px-2 text-sm text-accent hover:underline">{d.clearFilters}</Link>}
      </form>
      <div id="active" className="scroll-mt-24">
        <Card as="section">
          <CardHeader title={d.active} />
          {renderIncidents(orderedActive, filtered ? d.noIncidentMatches : d.noneActive)}
        </Card>
      </div>
      <div id="risks" className="scroll-mt-24">
        <Card as="section">
          <CardHeader title={d.risks} />
          {risks.length ? (
            <ul className="divide-y divide-line">
              {risks.map(({ id, label, count }) => (
                <li key={id}>
                  <a href={`#${id}`} className="flex min-h-11 items-center justify-between gap-2 px-4 py-3 text-sm text-accent hover:bg-raised hover:underline">
                    {label}
                    {count > 0 && <Badge tone="warn">{count}</Badge>}
                  </a>
                </li>
              ))}
            </ul>
          ) : <p className="px-4 py-3 text-sm text-muted">{d.noneRisks}</p>}
        </Card>
      </div>
      <div id="history" className="scroll-mt-24">
        <Card as="section">
          <CardHeader title={before ? d.olderHistory : d.history} />
          {renderIncidents(before ? recovered : recovered.slice(0, 5), before ? d.noOlderHistory : filtered ? d.noIncidentMatches : d.noneRecovered)}
          {!before && recovered.length > 5 && (
            <details className="border-t border-line">
              <summary className="min-h-11 cursor-pointer px-4 py-3 text-sm text-accent">{d.moreHistory}</summary>
              {renderIncidents(recovered.slice(5), d.noneRecovered)}
            </details>
          )}
          {(before || olderHistoryUrl) && (
            <nav aria-label={d.history} className="flex flex-wrap gap-x-5 border-t border-line px-4">
              {before && <Link className="inline-flex min-h-11 items-center text-sm text-accent hover:underline" href={recentHistoryUrl}>{d.latestHistory}</Link>}
              {olderHistoryUrl && <Link className="inline-flex min-h-11 items-center text-sm text-accent hover:underline" href={olderHistoryUrl}>{d.olderHistory}</Link>}
            </nav>
          )}
        </Card>
      </div>
      <section id="readings" aria-labelledby="reading-heading" className="space-y-2 scroll-mt-24">
        <h2 id="reading-heading" className="text-base font-semibold">{d.readings}</h2>
        <ReadingGroup id="smart" title={d.smartDisks}>
          {smart.length ? (
            <ul className="divide-y divide-line">
              {smart.map(({ resourceId, reading, observedAt, stale }) => (
                <li key={resourceId}>
                  <Link href={`/monitoring/incidents/smart/${encodeURIComponent(resourceId)}`} className="flex min-h-11 flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm hover:bg-raised focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                    <div className="min-w-0 break-words">
                      <p className="font-medium">{reading.label} · {reading.node}</p>
                      <time dateTime={observedAt.toISOString()} className="text-muted">{time.format(observedAt)}</time>
                    </div>
                    <Badge tone={stale ? "warn" : reading.verdict === "failed" ? "danger" : "neutral"}>
                      {stale ? d.stale : `${d.smartVerdict} · ${verdictText(reading.verdict, d)}`}
                    </Badge>
                  </Link>
                </li>
              ))}
            </ul>
          ) : <p className="px-4 py-3 text-sm text-muted">{d.noSmart}</p>}
        </ReadingGroup>
        <ReadingGroup id="backups" title={d.backups}>
          {backupSetup && (
            <div className="px-4 py-3 text-sm">
              <p className="text-warn">{d.backupSetup[backupSetup]}</p>
              {backupSetup === "no-source" && <Link href="/settings?section=services" className="inline-flex min-h-11 items-center text-accent hover:underline">{d.openBackupSettings}</Link>}
            </div>
          )}
          {backups.length ? (
            <div className="divide-y divide-line">
              {backups.map(({ sourceId, resourceId, observedAt, stale, reading }) => (
                <details key={`${sourceId}/${resourceId}`}>
                  <summary className="min-h-11 cursor-pointer px-4 py-3 text-sm">
                    <span className="break-words font-medium">{reading.label}</span>{" · "}
                    <span className="text-muted">{d.backupDomains[reading.failureDomain]}</span>{" · "}
                    <BackupState reading={reading} stale={stale} copy={d} />
                    {!reading.restoreTest && <span className="ms-2 text-warn">{d.backupRestoreMissing}</span>}
                  </summary>
                  <div className="space-y-3 px-4 pb-4">
                    <p className="text-sm text-muted">{d.last} · <time dateTime={observedAt.toISOString()}>{time.format(observedAt)}</time></p>
                    <BackupEvidence reading={reading} copy={d} time={time} locale={locale} observedAt={observedAt} />
                  </div>
                </details>
              ))}
            </div>
          ) : !backupSetup && <p className="px-4 py-3 text-sm text-muted">{d.noBackups}</p>}
        </ReadingGroup>
        <ReadingGroup id="availability" title={d.availability}>
          {availability.length ? (
            <ul className="divide-y divide-line">
              {availability.map(({ sourceId, resourceId, reading, observedAt, stale }) => {
                const status = reading.status;
                const tone = stale ? "warn" : status === "online" || status === "running" ? "ok"
                  : status === "unknown" || (status === "stopped" && reading.target === "guest" && !reading.expected) ? "neutral" : "warn";
                return (
                  <li key={`${sourceId}/${resourceId}`} className="flex flex-wrap items-start justify-between gap-2 px-4 py-3 text-sm">
                    <div className="min-w-0 break-words">
                      <p className="font-medium">{reading.label}</p>
                      <p className="text-muted">
                        {d.availabilityKinds[reading.target]}
                        {reading.target === "guest" && reading.node ? ` · ${reading.node}` : ""}
                        {" · "}<time dateTime={observedAt.toISOString()}>{time.format(observedAt)}</time>
                      </p>
                    </div>
                    <Badge tone={tone}>{stale ? d.stale : d.availabilityStates[status]}</Badge>
                  </li>
                );
              })}
            </ul>
          ) : <p className="px-4 py-3 text-sm text-muted">{d.noAvailability}</p>}
        </ReadingGroup>
        {filesystems.length > 0 && (
          <ReadingGroup id="filesystems" title={d.filesystems}>
            <ul className="divide-y divide-line">
              {filesystems.map(({ sourceId, resourceId, observedAt, reading, stale, capacity, usedPercent, inodeUsedPercent, forecast, inodeForecast }) => (
                <li key={`${sourceId}:${resourceId}`} className="flex flex-wrap items-start justify-between gap-x-5 gap-y-2 px-4 py-3 text-sm">
                  <div className="min-w-0 break-words">
                    <p className="font-medium">{reading.path} · {sourceId}</p>
                    <time dateTime={observedAt.toISOString()} className="text-muted">{time.format(observedAt)}</time>
                    {reading.backingMount && reading.backingMount !== reading.path && (
                      <p className="text-muted">{d.backing} · {reading.backingMount}</p>
                    )}
                  </div>
                  <div className="min-w-0 text-muted">
                    {reading.availableBytes !== null && reading.totalBytes !== null ? (
                      <p>{d.available} {bytes(reading.availableBytes)} / {bytes(reading.totalBytes)}{usedPercent !== null && ` · ${d.used} ${percent(usedPercent)}`}</p>
                    ) : <p>{d.available} · {d.missing}</p>}
                    {inodeUsedPercent !== null && <p>{d.inodeUsed} · {percent(inodeUsedPercent)}</p>}
                    {forecast && forecast.expectedAt > now.getTime() && (
                      <div className="mt-1">
                        <p className="text-warn">{d.capacityForecast} <time dateTime={new Date(forecast.expectedAt).toISOString()}>{time.format(forecast.expectedAt)}</time></p>
                        <p>{d.capacityTrend} {bytes(forecast.bytesPerDay)} {d.perDay}</p>
                      </div>
                    )}
                    {inodeForecast && inodeForecast.expectedAt > now.getTime() && (
                      <div className="mt-1">
                        <p className="text-warn">{d.inodeForecast} <time dateTime={new Date(inodeForecast.expectedAt).toISOString()}>{time.format(inodeForecast.expectedAt)}</time></p>
                        <p>{d.inodeTrend} {number.format(inodeForecast.inodesPerDay)} {d.perDay}</p>
                      </div>
                    )}
                  </div>
                  <Badge tone={stale || capacity === "low" || reading.mountState !== "matched" ? "warn" : "ok"}>
                    {stale ? d.stale : capacity === "low" ? d.warning : mountStateLabel(reading.mountState, d)}
                  </Badge>
                </li>
              ))}
            </ul>
          </ReadingGroup>
        )}
        <ReadingGroup id="thin-pools" title={d.thinPools}>
          {pools.length ? <ul className="divide-y divide-line">
            {pools.map(pool => (
              <li key={pool.resourceId} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
                <div className="min-w-0 break-words">
                  <p className="font-medium">{pool.label}</p>
                  <time className="text-muted" dateTime={pool.observedAt.toISOString()}>{time.format(pool.observedAt)}</time>
                </div>
                <dl className="flex flex-wrap gap-x-5 gap-y-2">
                  {([["data", d.poolData], ["metadata", d.poolMetadata]] as const).map(([dimension, title]) => {
                    const value = pool[dimension];
                    return <div key={dimension}>
                      <dt className="text-muted">{title}</dt>
                      <dd>{value ? `${percent(value.used / value.total * 100, 1)} · ${bytes(value.used)} / ${bytes(value.total)}` : d.missing}</dd>
                    </div>;
                  })}
                </dl>
                {pool.stale && <Badge tone="warn">{d.stale}</Badge>}
              </li>
            ))}
          </ul> : <p className="px-4 py-3 text-sm text-muted">{d.noThinPools}</p>}
        </ReadingGroup>
        {(mountCoverage.invalid || mountCoverageGaps > 0) && (
          <ReadingGroup id="mount-coverage" title={d.diskMountCoverageGap}>
            {mountCoverage.invalid && <p className="px-4 py-3 text-sm text-warn">{d.invalidDiskMountConfig}</p>}
            <ul className="divide-y divide-line">
              {mountCoverage.unlinked.map(({ sourceId, resourceId, reading }) => (
                <li key={JSON.stringify([sourceId, resourceId])} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                  <span className="break-words font-medium">{reading.path} · {sourceId}</span>
                  <Badge tone="warn">{d.diskMountUnlinked}</Badge>
                </li>
              ))}
              {mountCoverage.unobserved.map(({ sourceId, resourceId }) => (
                <li key={JSON.stringify([sourceId, resourceId])} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                  <span className="break-words font-medium">{resourceId} · {sourceId}</span>
                  <Badge tone="warn">{d.diskMountNoReadings}</Badge>
                </li>
              ))}
            </ul>
          </ReadingGroup>
        )}
        <ReadingGroup id="coverage" title={d.coverage}>
          {coverage.length ? (
            <ul className="divide-y divide-line">
              {coverage.map(source => (
                <li key={source.id} className="flex flex-wrap items-start justify-between gap-2 px-4 py-3 text-sm">
                  <div className="min-w-0 break-words">
                    <p className="font-medium">{source.id}</p>
                    {source.lastSuccess && <p className="text-muted">{d.lastSuccess} · {time.format(source.lastSuccess)}</p>}
                    {source.lastGap && <p className="text-muted">{d.lastGap} · {time.format(source.lastGap)}</p>}
                  </div>
                  <Badge tone={source.stale ? "warn" : "ok"}>{!source.lastSuccess ? d.missing : source.stale ? d.stale : d.current}</Badge>
                </li>
              ))}
            </ul>
          ) : (
            <div className="space-y-1 px-4 py-3 text-sm">
              <p>{d.noSource}</p>
              <p className="text-muted">{d.noSourceHint}</p>
            </div>
          )}
        </ReadingGroup>
      </section>
    </div>
  );
}
