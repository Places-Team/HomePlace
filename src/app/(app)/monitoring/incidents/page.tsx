import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Badge, Card, CardHeader } from "@/components/ui";
import { canEdit } from "@/lib/auth";
import { journalCoverage, listIncidents } from "@/lib/incidents/journal";
import { pageUser } from "@/lib/pageUser";
import { dict } from "@/i18n";
import { incidentCopy, incidentTimeFormat } from "./copy";

export default async function IncidentJournalPage() {
  const user = await pageUser();
  if (!canEdit(user)) notFound();
  const d = incidentCopy(user.locale);
  const time = incidentTimeFormat(user.locale);
  const [active, recovered, coverage] = await Promise.all([
    listIncidents({ state: "active" }), listIncidents({ state: "recovered", limit: 50 }), journalCoverage(new Date()),
  ]);
  const sections = [
    { title: d.active, empty: d.noneActive, incidents: active },
    { title: d.recovered, empty: d.noneRecovered, incidents: recovered },
  ];
  return (
    <div className="space-y-4">
      <AutoRefresh seconds={30} />
      <header>
        <Link href="/monitoring" className="inline-flex min-h-11 items-center text-sm text-accent hover:underline">{dict(user.locale).monitoring.title}</Link>
        <h1 className="text-xl font-semibold tracking-tight">{d.title}</h1>
      </header>
      {sections.map(({ title, empty, incidents }) => (
        <Card key={title} as="section">
          <CardHeader title={title} />
          {incidents.length ? (
            <ul className="divide-y divide-line">
              {incidents.map(incident => (
                <li key={incident.id}>
                  <Link href={`/monitoring/incidents/${incident.id}`} className="flex min-h-11 flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-raised focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                    <div className="min-w-0">
                      <div className="break-words text-sm font-medium">{d.loss} · {incident.resourceId}</div>
                      <time dateTime={incident.lastObservedAt.toISOString()} className="text-sm text-muted">{time.format(incident.lastObservedAt)}</time>
                    </div>
                    {incident.status === "recurring" && <Badge tone="warn">{d.recurring} · {incident.occurrences}</Badge>}
                    {incident.status === "active" && <Badge tone="danger">{d.critical}</Badge>}
                    {incident.status === "recovered" && <Badge tone="ok">{d.restored}</Badge>}
                  </Link>
                </li>
              ))}
            </ul>
          ) : <p className="px-4 py-3 text-sm text-muted">{empty}</p>}
        </Card>
      ))}
      <Card as="section">
        <CardHeader title={d.coverage} />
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
      </Card>
    </div>
  );
}
