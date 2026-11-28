import { smartCounters, type SmartReading } from "@/lib/incidents/smartPolicy";
import type { incidentCopy } from "./copy";

type Copy = ReturnType<typeof incidentCopy>;

export function verdictText(verdict: SmartReading["verdict"], copy: Copy) {
  return verdict === "passed" ? copy.passed : verdict === "failed" ? copy.failed : copy.missing;
}

export function SmartMetrics({ reading, copy }: { reading: SmartReading; copy: Copy }) {
  const metrics = smartCounters.flatMap(key => {
    const value = reading[key];
    if (value === null) return [];
    const suffix = key === "temperature" ? " °C" : key === "wearPercent" ? "%" : "";
    return [[copy.smartMetrics[key], `${value}${suffix}`]];
  });
  return (
    <dl className="grid gap-x-5 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
      {[[copy.smartVerdict, verdictText(reading.verdict, copy)], [copy.smartTest, verdictText(reading.selfTest, copy)], ...metrics].map(([label, value]) => (
        <div key={label} className="min-w-0"><dt className="text-muted">{label}</dt><dd className="tabular-nums">{value}</dd></div>
      ))}
    </dl>
  );
}
