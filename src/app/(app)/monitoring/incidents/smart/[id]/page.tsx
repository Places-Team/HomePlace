import Link from "next/link";
import { notFound } from "next/navigation";
import { Card, CardHeader } from "@/components/ui";
import { canEdit } from "@/lib/auth";
import { readSmartHistory } from "@/lib/incidents/smartHistory";
import { pageUser } from "@/lib/pageUser";
import { incidentCopy, incidentTimeFormat } from "../../copy";
import { SmartMetrics } from "../../SmartReading";

export default async function DiskSmartPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await pageUser();
  if (!canEdit(user)) notFound();
  const id = (await params).id;
  // Standalone Next can pass the encoded colon through to dynamic route params.
  const disk = await readSmartHistory(id.replace(/^disk%3a/i, "disk:"));
  if (!disk) notFound();
  const d = incidentCopy(user.locale);
  const time = incidentTimeFormat(user.locale);
  return (
    <div className="space-y-4">
      <header>
        <Link href="/monitoring?view=incidents" className="inline-flex min-h-11 items-center text-sm text-accent hover:underline">{d.title}</Link>
        <h1 className="break-words text-xl font-semibold tracking-tight">{disk.reading.label} · {disk.reading.node}</h1>
      </header>
      <Card as="section">
        <CardHeader title={d.smart} />
        <div className="space-y-3 p-4">
          <time dateTime={disk.observedAt.toISOString()} className="block text-sm text-muted">{time.format(disk.observedAt)}</time>
          <SmartMetrics reading={disk.reading} copy={d} />
          <p className="break-words text-sm text-muted">{d.smartResource} · {disk.resourceId}</p>
          {disk.linkedResourceId && <p className="break-words text-sm text-muted">{d.smartLink} · {disk.linkedResourceId}</p>}
        </div>
      </Card>
      <Card as="section">
        <CardHeader title={d.smartHistory} />
        <ol className="divide-y divide-line">
          {disk.history.map(sample => (
            <li className="space-y-2 px-4 py-3" key={sample.eventId}>
              <time dateTime={sample.observedAt.toISOString()} className="block text-sm font-medium">{time.format(sample.observedAt)}</time>
              <SmartMetrics reading={sample.reading} copy={d} />
            </li>
          ))}
        </ol>
      </Card>
    </div>
  );
}
