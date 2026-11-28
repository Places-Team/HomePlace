import { Badge } from "@/components/ui";
import { evaluateBackup, type BackupReading } from "@/lib/incidents/backupPolicy";
import type { incidentCopy } from "./copy";

type Copy = ReturnType<typeof incidentCopy>;

export function BackupState({ reading, stale, copy }: { reading: BackupReading; stale?: boolean; copy: Copy }) {
  const status = evaluateBackup(reading);
  const tone = stale || status === "problem" ? "warn" : status === "ok" ? "ok" : "neutral";
  return <Badge tone={tone}>{stale ? copy.stale : status === "problem" ? copy.warning : status === "unknown" ? copy.backupUnconfirmed : copy.backupStates[reading.snapshotState]}</Badge>;
}

export function BackupEvidence({ reading, copy, time, locale, observedAt }: {
  reading: BackupReading; copy: Copy; time: Intl.DateTimeFormat; locale: string; observedAt: Date;
}) {
  const format = (date: string) => time.format(new Date(date));
  const restore = reading.restoreTest;
  const scope = restore ? reading.components.filter(component => restore.components.includes(component.id)).map(component => component.label) : [];
  const formatHours = new Intl.NumberFormat(locale === "ru" ? "ru-RU" : "en-GB", { style: "unit", unit: "hour" });
  const snapshotHours = reading.lastSnapshotAt ? Math.floor((observedAt.getTime() - Date.parse(reading.lastSnapshotAt)) / 3_600_000) : null;
  const times = [
    [copy.backupSnapshot, reading.lastSnapshotAt ? `${format(reading.lastSnapshotAt)} · ${copy.backupStates[reading.snapshotState]}` : copy.backupStates[reading.snapshotState]],
    ...(snapshotHours !== null ? [[copy.backupAge, formatHours.format(snapshotHours)]] : []),
    [copy.backupCadence, formatHours.format(reading.maxAgeHours)],
    [copy.backupAttempt, reading.lastAttempt ? `${format(reading.lastAttempt.at)} · ${copy.backupAttempts[reading.lastAttempt.outcome]}`
      : reading.attemptSource === "ok" ? copy.missing : copy.backupSources[reading.attemptSource]],
    [copy.backupVerify, reading.verification === "passed" ? copy.passed : reading.verification === "failed" ? copy.failed : copy.missing],
    [copy.backupRestore, restore ? `${format(restore.at)} · ${scope.join(", ")}` : copy.missing],
  ];
  return (
    <div className="space-y-3 text-sm">
      {reading.snapshotSource !== "ok" && <p className="text-muted">PBS · {copy.backupSources[reading.snapshotSource]}</p>}
      {reading.unreadableSnapshots && <p className="text-warn">{copy.backupManifest}</p>}
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {times.map(([label, value]) => <div key={label} className="min-w-0 break-words"><dt className="text-muted">{label}</dt><dd>{value}</dd></div>)}
      </dl>
      <div>
        <p className="mb-1 font-medium">{copy.backupScope}</p>
        <ul className="divide-y divide-line">
          {reading.components.map(component => (
            <li key={component.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
              <span className="min-w-0 break-words">{component.label}</span>
              <span className="text-muted">{copy.backupComponents[component.state]}{component.evidenceAt && ` · ${format(component.evidenceAt)}`}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
