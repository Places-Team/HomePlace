import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, Card, CardHeader } from "@/components/ui";
import { canEdit } from "@/lib/auth";
import { readIncident } from "@/lib/incidents/journal";
import { pageUser } from "@/lib/pageUser";
import { incidentCopy, incidentTimeFormat } from "../copy";

export default async function IncidentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await pageUser();
  if (!canEdit(user)) notFound();
  const incident = await readIncident((await params).id);
  if (!incident) notFound();
  const d = incidentCopy(user.locale);
  const time = incidentTimeFormat(user.locale);
  const metadata = [
    [d.source, incident.sourceId], [d.severity, d.critical], [d.impact, d.unknown],
    [d.started, time.format(incident.startedAt)], [d.last, time.format(incident.lastObservedAt)],
    ...(incident.recoveredAt ? [[d.restored, time.format(incident.recoveredAt)]] : []),
    ...(incident.occurrences > 1 ? [[d.repeat, incident.occurrences]] : []),
  ];
  const verdict = incident.currentSmart ? JSON.parse(incident.currentSmart.facts).verdict : null;
  return (
    <div className="space-y-4">
      <header>
        <Link href="/monitoring/incidents" className="inline-flex min-h-11 items-center text-sm text-accent hover:underline">{d.title}</Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="min-w-0 break-words text-xl font-semibold tracking-tight">{d.loss} · {incident.resourceId}</h1>
          <Badge tone={incident.recoveredAt ? "ok" : "danger"}>{incident.recoveredAt ? d.restored : incident.status === "recurring" ? d.recurring : d.active}</Badge>
        </div>
      </header>
      <Card as="section">
        <dl className="grid gap-3 p-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
          {metadata.map(([label, value]) => <div key={label} className="min-w-0 break-words"><dt className="text-muted">{label}</dt><dd>{value}</dd></div>)}
        </dl>
      </Card>
      <Card as="section">
        <CardHeader title={d.timeline} />
        <ol className="divide-y divide-line">
          {incident.timeline.map(event => (
            <li key={event.eventId} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3 text-sm">
              <span>{d.events[event.kind as keyof typeof d.events] ?? d.unknown}</span>
              <time dateTime={event.observedAt.toISOString()} className="text-muted">{time.format(event.observedAt)}</time>
            </li>
          ))}
        </ol>
        {incident.currentSmart && (
          <p className="border-t border-line px-4 py-3 text-sm text-muted">
            {d.smart} · {verdict === "passed" ? d.passed : verdict === "failed" ? d.failed : d.unknown} · {time.format(incident.currentSmart.observedAt)}
          </p>
        )}
      </Card>
      <Card as="section">
        <CardHeader title={d.nextAction} />
        <p className="px-4 py-3 text-sm">{d.check}</p>
      </Card>
    </div>
  );
}
