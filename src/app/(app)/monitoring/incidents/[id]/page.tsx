import { decodeThinPool, THIN_POOL_SAMPLE } from "@/lib/incidents/thinPoolPolicy";
import { decodeHostBoot, HOST_BOOT_KIND } from "@/lib/incidents/hostBootEvidence";
import { isDiskErrorEvent, isOomEvent } from "@/lib/incidents/observations";
import { decodeSourceHeartbeat, SOURCE_HEARTBEAT_KIND } from "@/lib/incidents/sourceHeartbeat";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, Card, CardHeader } from "@/components/ui";
import { canEdit } from "@/lib/auth";
import { readIncident } from "@/lib/incidents/journal";
import { decodeFilesystemReading } from "@/lib/incidents/filesystems";
import { decodeAvailability } from "@/lib/incidents/availability";
import { decodeBackup } from "@/lib/incidents/backups";
import { decodeDockerEvidence, DOCKER_LOOP_OBSERVATION } from "@/lib/incidents/dockerJournal";
import { decodeHttpEvidence } from "@/lib/incidents/httpJournal";
import { decodeMediaQueueEvidence } from "@/lib/incidents/mediaQueuePolicy";
import { MEDIA_QUEUE_STALE_MS } from "@/lib/incidents/mediaQueue";
import { decodeSmartReading } from "@/lib/incidents/smartHistory";
import { evaluateFilesystem } from "@/lib/incidents/hostSources";
import { bytes, latency, percent } from "@/lib/format";
import { pageUser } from "@/lib/pageUser";
import { incidentCopy, incidentTimeFormat, incidentTitle, mountStateLabel } from "../copy";
import { BackupEvidence } from "../BackupEvidence";
import { SmartMetrics, verdictText } from "../SmartReading";
import { markIncidentSeen, muteIncident } from "@/actions/incidents";
import { decodeHostPressure, pressureSignalForKind, pressureSignals, PRESSURE_STALE_MS } from "@/lib/incidents/hostPressurePolicy";
import { maintenanceWindow } from "@/lib/incidents/notificationPolicy";

export default async function IncidentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await pageUser();
  if (!canEdit(user)) notFound();
  const incident = await readIncident((await params).id);
  if (!incident) notFound();
  const d = incidentCopy(user.locale);
  const time = incidentTimeFormat(user.locale);
  const now = new Date();
  const muted = !!incident.mutedUntil && incident.mutedUntil > now;
  const maintenance = maintenanceWindow(process.env.HOMEPLACE_INCIDENT_MAINTENANCE, incident, now);
  const openingReading = incident.openingObservation?.kind === "filesystem.sample" ? decodeFilesystemReading(incident.openingObservation.facts) : null;
  const openingAvailability = incident.openingObservation?.kind === "availability.sample" ? decodeAvailability(incident.openingObservation.facts) : null;
  const openingBackup = incident.openingObservation?.kind === "backup.sample" ? decodeBackup(incident.openingObservation.facts) : null;
  const openingSmart = incident.openingObservation?.kind === "disk.smart-reading" ? decodeSmartReading(incident.openingObservation.facts) : null;
  const docker = incident.openingObservation && ["docker.observation", DOCKER_LOOP_OBSERVATION].includes(incident.openingObservation.kind)
    ? decodeDockerEvidence(incident.openingObservation.facts) : null;
  const http = incident.openingObservation?.kind === "network.observation" ? decodeHttpEvidence(incident.openingObservation.facts) : null;
  const media = incident.openingObservation?.kind === "media.queue-observation" ? decodeMediaQueueEvidence(incident.openingObservation.facts) : null;
  const pressureSignal = pressureSignalForKind(incident.kind);
  const pressureCheck = pressureSignal === pressureSignals.cpu ? d.cpuPressureCheck
    : pressureSignal === pressureSignals.swap ? d.swapActivityCheck
    : pressureSignal === pressureSignals["read-latency"] ? d.diskReadCheck
    : pressureSignal === pressureSignals["write-latency"] ? d.diskWriteCheck
    : pressureSignal === pressureSignals.io ? d.ioPressureCheck : d.pressureCheck;
  const pressure = pressureSignal && incident.openingObservation?.kind === pressureSignal.sampleKind
    ? decodeHostPressure(incident.openingObservation.facts) : null;
  const pressureStale = pressure && now.getTime() - incident.lastObservedAt.getTime() >= PRESSURE_STALE_MS;
  const pressureUnconfirmed = pressureSignal === pressureSignals.swap ? d.swapUnconfirmed
    : pressureSignal === pressureSignals["write-latency"] ? d.diskWriteUnconfirmed
    : pressureSignal === pressureSignals["read-latency"] ? d.diskReadUnconfirmed : d.pressureUnconfirmed;
  const mediaStale = media && !incident.recoveredAt && now.getTime() - incident.lastObservedAt.getTime() >= MEDIA_QUEUE_STALE_MS;
  const restart = incident.kind === "docker.restart";
  const observed = incident.status === "observed";
  const boot = incident.openingObservation?.kind === HOST_BOOT_KIND ? decodeHostBoot(incident.openingObservation.facts) : null;
  const pool = incident.openingObservation?.kind.startsWith(THIN_POOL_SAMPLE + ":") ? decodeThinPool(incident.openingObservation.facts) : null;
  const heartbeat = incident.openingObservation?.kind === SOURCE_HEARTBEAT_KIND ? decodeSourceHeartbeat(incident.openingObservation.facts) : null;
  const nextAction = isOomEvent(incident.kind) ? incident.kind === "host.cgroup-oom" ? d.cgroupOomCheck : d.oomCheck
    : isDiskErrorEvent(incident.kind) ? d.diskErrorCheck
    : pool ? d.poolCheck : boot ? d.hostBootCheck : heartbeat ? d.sourceSilenceCheck
    : pressure ? pressureCheck : media ? d.mediaQueueCheck : http ? d.httpCheck : docker ? d.dockerCheck : openingSmart ? d.smartCheck : openingBackup ? d.backupCheck : openingAvailability ? openingAvailability.target === "guest" ? d.guestCheck : d.availabilityCheck
    : incident.kind === "filesystem.mount" ? d.mountCheck : incident.kind === "filesystem.capacity" ? d.capacityCheck : d.check;
  const metadata = [
    ...(heartbeat ? [[d.lastSuccess, time.format(heartbeat.lastSuccessAt)]] : []),
    http ? [d.probeLocation, d.homeplaceServer] : [d.source, pressure || boot ? "Prometheus" : pool ? "Proxmox" : media?.instance ?? docker?.host ?? incident.sourceId], ...(restart ? [] : [[d.severity, incident.severity === "warn" ? d.warning : d.critical]]), [d.impact, d.unknown],
    ...(observed ? [[d.last, time.format(incident.lastObservedAt)]] : [[d.started, time.format(incident.startedAt)], [d.last, time.format(incident.lastObservedAt)]]),
    ...(incident.recoveredAt && !restart && !observed ? [[d.restored, time.format(incident.recoveredAt)]] : []),
    ...(incident.occurrences > 1 ? [[d.repeat, incident.occurrences]] : []),
    ...(openingReading?.backingMount && openingReading.path !== openingReading.backingMount ? [[d.backing, openingReading.backingMount]] : []),
    ...(openingReading?.dependents.length ? [[d.possibleImpact, openingReading.dependents.join(", ")]] : []),
    ...(openingReading?.startupDependents.length ? [[d.startupRisk, openingReading.startupDependents.join(", ")]] : []),
  ];
  const verdict = incident.currentSmart ? JSON.parse(incident.currentSmart.facts).verdict : null;
  const timeline = [
    ...incident.timeline.map(event => ({
      key: `observation:${event.eventId}`,
      at: event.observedAt,
      content: event.kind === "disk.smart-reading"
        ? <SmartTimelineReading facts={event.facts} copy={d} /> : <span>{eventLabel(event, d)}</span>,
    })),
    ...incident.relatedIncidents.flatMap(related => {
      const title = `${incidentTitle(related.kind, d)} · ${related.label}`;
      const entries = [{ key: "opened", at: related.startedAt, label: title }];
      if (related.recoveredAt) entries.push({ key: "restored", at: related.recoveredAt, label: `${d.restored} · ${related.label}` });
      return entries.map(({ key, at, label }) => ({
        key: `related:${related.id}:${key}`,
        at,
        content: (
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <Link href={`/monitoring/incidents/${related.id}`} className="break-words text-accent hover:underline">{label}</Link>
            <Badge>{d.temporalLink}</Badge>
          </div>
        ),
      }));
    }),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
  return (
    <div className="space-y-4">
      <header>
        <Link href="/monitoring?view=incidents" className="inline-flex min-h-11 items-center text-sm text-accent hover:underline">{d.title}</Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="min-w-0 break-words text-xl font-semibold tracking-tight">{incidentTitle(incident.kind, d)} · {pool?.label ?? boot?.label ?? pressure?.label ?? media?.label ?? http?.label ?? docker?.label ?? openingReading?.path ?? openingAvailability?.label ?? openingBackup?.label ?? openingSmart?.label ?? (isOomEvent(incident.kind) ? incident.sourceId : incident.resourceId)}</h1>
          {observed && <Badge tone={incident.severity === "warn" ? "warn" : "danger"}>{d.observed}</Badge>}
          {!observed && !restart && <Badge tone={incident.recoveredAt ? "ok" : media || pressure ? "warn" : "danger"}>{incident.recoveredAt ? openingSmart ? d.smartSettled : d.restored : pressureStale ? pressureUnconfirmed : mediaStale ? d.mediaQueueUnconfirmed : incident.status === "recurring" ? d.recurring : d.active}</Badge>}
        </div>
      </header>
      <div id="incident-review" className="flex scroll-mt-24 flex-wrap items-center gap-3">
        {incident.seenAt ? <Badge>{d.seen}</Badge> : (
          <form action={markIncidentSeen.bind(null, incident.id)}>
            <button type="submit" className="min-h-11 rounded-control border border-line px-3 text-sm hover:bg-raised">{d.markSeen}</button>
          </form>
        )}
        {(!incident.recoveredAt || muted) && (
          <form action={muteIncident.bind(null, incident.id, !muted)}>
            <button type="submit" className="min-h-11 rounded-control border border-line px-3 text-sm hover:bg-raised">{muted ? d.unmute : d.muteHour}</button>
          </form>
        )}
        {muted && incident.mutedUntil && <span className="text-sm text-muted">{d.mutedUntil} · {time.format(incident.mutedUntil)}</span>}
        {maintenance && <Badge tone="warn">{d.maintenance} · {time.format(new Date(maintenance.until))}</Badge>}
      </div>
      <Card as="section">
        <CardHeader title={d.nextAction} />
        <p className="px-4 py-3 text-sm">{nextAction}</p>
        {media && <Link href="/media?tab=downloads" className="mx-4 mb-2 inline-flex min-h-11 items-center text-sm text-accent hover:underline">{d.mediaQueueLink}</Link>}
      </Card>
      <Card as="section">
        <dl className="grid gap-3 p-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
          {metadata.map(([label, value]) => <div key={label} className="min-w-0 break-words"><dt className="text-muted">{label}</dt><dd>{value}</dd></div>)}
        </dl>
      </Card>
      {incident.mountChecks.length > 0 && (
        <Card as="section">
          <CardHeader title={d.mountChecksDuringIncident} />
          <ul className="divide-y divide-line">
            {incident.mountChecks.map(({ sourceId, resourceId, path, state, at, backingMount }) => (
              <li key={JSON.stringify([sourceId, resourceId])} className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 px-4 py-3 text-sm">
                <span className="min-w-0 break-words font-mono">{path}</span>
                <div className="space-y-1 text-muted">
                  {at ? <p>{mountStateLabel(state, d)} · <time dateTime={at.toISOString()}>{time.format(at)}</time></p> : <p>{d.serviceCheckUnknown}</p>}
                  {backingMount && backingMount !== path && <p>{d.backing} · {backingMount}</p>}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {incident.serviceChecks.length > 0 && (
        <Card as="section">
          <CardHeader title={d.serviceChecksDuringIncident} />
          <ul className="divide-y divide-line">
            {incident.serviceChecks.map(({ targetId, label, success, failure }) => (
              <li key={targetId} className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 px-4 py-3 text-sm">
                <span className="min-w-0 break-words font-medium">{label}</span>
                <div className="space-y-1 text-muted">
                  {success && <p>{d.serviceResponded} · HTTP {success.status} · <time dateTime={success.at.toISOString()}>{time.format(success.at)}</time></p>}
                  {failure && <p>{d.serviceProbeFailed} · <time dateTime={failure.at.toISOString()}>{time.format(failure.at)}</time></p>}
                  {!success && !failure && <p>{d.serviceCheckUnknown}</p>}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {openingBackup && (
        <Card as="section">
          <CardHeader title={d.backups} />
          <div className="space-y-3 p-4">
            <p className="text-sm text-muted">{d.backupDomains[openingBackup.failureDomain]} · {time.format(incident.startedAt)}</p>
            <BackupEvidence reading={openingBackup} copy={d} time={time} locale={user.locale} observedAt={incident.startedAt} />
          </div>
        </Card>
      )}
      <Card as="section">
        <CardHeader title={d.timeline} />
        {incident.relatedIncidents.length > 0 && <p className="border-b border-line px-4 py-2 text-sm text-muted">{d.temporalNote}</p>}
        <ol className="divide-y divide-line">
          {timeline.map(({ key, at, content }) => (
            <li key={key} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3 text-sm">
              {content}
              <time dateTime={at.toISOString()} className="text-muted">{time.format(at)}</time>
            </li>
          ))}
        </ol>
        {incident.currentSmart && (
          <p className="border-t border-line px-4 py-3 text-sm text-muted">
            {d.smart} · {verdict === "passed" ? d.passed : verdict === "failed" ? d.failed : d.unknown} · {time.format(incident.currentSmart.observedAt)}
            {incident.linkedSmart && <> · <Link className="text-accent hover:underline" href={`/monitoring/incidents/smart/${encodeURIComponent(incident.linkedSmart.resourceId)}`}>{d.smartHistory}</Link></>}
          </p>
        )}
      </Card>
    </div>
  );
}

function SmartTimelineReading({ facts, copy }: { facts: string; copy: ReturnType<typeof incidentCopy> }) {
  const reading = decodeSmartReading(facts);
  return reading ? <div className="w-full space-y-2"><p>{copy.smartVerdict} · {verdictText(reading.verdict, copy)}</p><SmartMetrics reading={reading} copy={copy} /></div> : <span>{copy.missing}</span>;
}

function eventLabel(event: { kind: string; facts: string }, copy: ReturnType<typeof incidentCopy>) {
  if (event.kind === `${THIN_POOL_SAMPLE}:data` || event.kind === `${THIN_POOL_SAMPLE}:metadata`) {
    const pool = decodeThinPool(event.facts);
    const metadata = event.kind.endsWith(":metadata");
    const value = metadata ? pool?.metadata : pool?.data;
    return value ? `${metadata ? copy.poolMetadata : copy.poolData} · ${percent(value.used / value.total * 100, 1)} · ${bytes(value.used)} / ${bytes(value.total)}` : copy.missing;
  }
  if (event.kind === HOST_BOOT_KIND) return copy.hostBoot;
  if (event.kind === SOURCE_HEARTBEAT_KIND) {
    const reading = decodeSourceHeartbeat(event.facts);
    return !reading ? copy.missing : reading.status === "missing" ? copy.sourceSilence : copy.current;
  }
  const pressureWindows: Record<string, string> = {
    [pressureSignals["read-latency"].sampleKind]: copy.diskReadWindow,
    [pressureSignals["write-latency"].sampleKind]: copy.diskWriteWindow,
    [pressureSignals.swap.sampleKind]: copy.swapActivityWindow,
    [pressureSignals.cpu.sampleKind]: copy.cpuPressureWindow,
    [pressureSignals.io.sampleKind]: copy.ioPressureWindow,
    [pressureSignals.memory.sampleKind]: copy.pressureWindow,
  };
  const pressureWindow = pressureWindows[event.kind];
  if (pressureWindow) {
    const reading = decodeHostPressure(event.facts);
    if (!reading) return copy.missing;
    if (event.kind === pressureSignals["read-latency"].sampleKind || event.kind === pressureSignals["write-latency"].sampleKind) {
      return `${pressureWindow} · ${latency(reading.minimum * 1000)} – ${latency(reading.maximum * 1000)}`;
    }
    if (event.kind === pressureSignals.swap.sampleKind) {
      return `${pressureWindow} · ${reading.minimum.toFixed(1)} – ${reading.maximum.toFixed(1)} ${copy.pagesPerSecond}`;
    }
    return `${pressureWindow} · ${percent(reading.minimum * 100, 1)} – ${percent(reading.maximum * 100, 1)}`;
  }
  if (event.kind === "host.oom" || event.kind === "host.cgroup-oom") return incidentTitle(event.kind, copy);
  if (event.kind === "media.queue-observation") {
    const reading = decodeMediaQueueEvidence(event.facts);
    if (!reading) return copy.unknown;
    const status = copy.mediaQueueStates[reading.state];
    return reading.reason ? `${status} · ${copy.mediaQueueReasons[reading.reason]}` : status;
  }
  if (event.kind === "network.observation") {
    const reading = decodeHttpEvidence(event.facts);
    if (!reading) return copy.unknown;
    return reading.status ? `${copy.httpStates[reading.kind]} · HTTP ${reading.status}` : copy.httpStates[reading.kind];
  }
  if (event.kind === "docker.observation" || event.kind === DOCKER_LOOP_OBSERVATION) {
    const reading = decodeDockerEvidence(event.facts);
    if (!reading) return copy.unknown;
    const status = copy.dockerStates[reading.status];
    return reading.restartCount ? `${status} · ${reading.restartCount}` : status;
  }
  if (event.kind === "filesystem.sample") return formatReading(event.facts, copy);
  if (event.kind === "availability.sample") {
    const reading = decodeAvailability(event.facts);
    return reading ? copy.availabilityStates[reading.status] : copy.unknown;
  }
  if (event.kind === "backup.sample") {
    const reading = decodeBackup(event.facts);
    if (!reading) return copy.unknown;
    const issues = reading.components.filter(component => component.state === "missing" || component.state === "overdue");
    return [copy.backupStates[reading.snapshotState], ...issues.map(component => component.label),
      ...(reading.lastAttempt?.outcome === "failed" ? [copy.backupAttempts.failed] : []),
      ...(reading.verification === "failed" ? [`${copy.backupVerify} · ${copy.failed}`] : []),
    ].join(" · ");
  }
  return copy.events[event.kind as keyof typeof copy.events] ?? copy.unknown;
}

function formatReading(facts: string, copy: ReturnType<typeof incidentCopy>) {
  const reading = decodeFilesystemReading(facts);
  if (!reading) return copy.missing;
  const { capacity, inodeUsedPercent } = evaluateFilesystem(reading);
  return [
    mountStateLabel(reading.mountState, copy),
    reading.availableBytes !== null ? `${copy.available} ${bytes(reading.availableBytes)}` : null,
    capacity === "low" && inodeUsedPercent !== null ? `${copy.inodeUsed} ${percent(inodeUsedPercent)}` : null,
  ].filter(Boolean).join(" · ");
}
