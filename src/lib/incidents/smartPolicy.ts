import { createHash } from "node:crypto";
import { z } from "zod";

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable();
const verdict = z.enum(["passed", "failed", "unknown"]);
export const smartReadingSchema = z.object({
  node: z.string().min(1).max(64).regex(/^[A-Za-z0-9._-]+$/),
  label: z.string().min(1).max(100).regex(/^[\p{L}\p{N} ._()+-]+$/u),
  verdict,
  reallocated: count, pending: count, uncorrectable: count, interfaceErrors: count, mediaErrors: count, errorLogEntries: count,
  temperature: z.number().int().min(1).max(120).nullable(),
  wearPercent: z.number().nonnegative().max(1_000).nullable(), selfTest: verdict,
}).strict();
export type SmartReading = z.infer<typeof smartReadingSchema>;
type SmartFlags = { reallocated: boolean; pending: boolean; uncorrectable: boolean; health: boolean };
export const smartFlagsSchema = z.object({ reallocated: z.boolean(), pending: z.boolean(), uncorrectable: z.boolean(), health: z.boolean() }).strict();

export function stableDiskId(node: string, identity: string) {
  const hardwareId = identity.trim().toLowerCase();
  if (!hardwareId || /^0x0+$|^0+$|^unknown$|^n\/a$|^none$/.test(hardwareId)) return null;
  return `disk:${createHash("sha256").update(JSON.stringify([node, hardwareId])).digest("hex").slice(0, 24)}`;
}

export function smartHealthVerdict(reported: unknown, inventory: unknown): SmartReading["verdict"] {
  if (reported === "unknown" || reported === "passed" || reported === "failed") return reported;
  return smartVerdict(inventory);
}

export function smartVerdict(value: unknown): SmartReading["verdict"] {
  if (typeof value !== "string") return "unknown";
  if (/^(?:PASSED|OK)\b/i.test(value.trim())) return "passed";
  return /^(?:FAILED|BAD)\b/i.test(value.trim()) ? "failed" : "unknown";
}

function safeCount(value: string | number | undefined) {
  if (typeof value === "string" && !/^\d+(?:,\d{3})*$/.test(value.trim())) return null;
  const number = typeof value === "string" ? Number(value.replaceAll(",", "")) : value;
  return number !== undefined && Number.isSafeInteger(number) && number >= 0 ? number : null;
}

export function readSmartCounters(data: { attributes?: Record<string, unknown>[]; text?: string } | null) {
  const attributes = Array.isArray(data?.attributes) ? data.attributes : [];
  const raw = (id: number) => {
    const value = attributes.find(row => row && Number(row.id) === id)?.raw;
    return typeof value === "string" || typeof value === "number" ? value : undefined;
  };
  const text = typeof data?.text === "string" ? data.text.slice(0, 32_768) : "";
  const nvmeCount = (label: RegExp) => safeCount(label.exec(text)?.[1]);
  const temperature = [raw(194), raw(190), /^Temperature:\s*(\d+)/im.exec(text)?.[1]]
    .map(value => Number(/^\s*(\d+)\b/.exec(String(value))?.[1]))
    .find(value => value > 0 && value <= 120) ?? null;
  const wear = Number(/^Percentage Used(?: endurance indicator)?:\s*(\d+(?:\.\d+)?)%/im.exec(text)?.[1]);
  return {
    reallocated: safeCount(raw(5)), pending: safeCount(raw(197)), uncorrectable: safeCount(raw(198)),
    interfaceErrors: safeCount(raw(199)), temperature,
    mediaErrors: nvmeCount(/^Media and Data Integrity Errors:\s*([\d,]+)/im),
    errorLogEntries: nvmeCount(/^Error Information Log Entries:\s*([\d,]+)/im),
    wearPercent: Number.isFinite(wear) && wear <= 1_000 ? wear : null,
    // Proxmox normally exposes attributes and the health verdict, without a test log.
    selfTest: "unknown" as const,
  };
}

export const smartCounters = ["reallocated", "pending", "uncorrectable", "interfaceErrors", "mediaErrors", "errorLogEntries", "temperature", "wearPercent"] as const;

export function smartStatus(reading: SmartReading, previous: SmartReading | null, flags: SmartFlags): { state: "ok" | "problem" | "unknown"; severity: "warn" | "error" } {
  const grew = (key: "reallocated" | "interfaceErrors" | "mediaErrors") => {
    const before = previous?.[key];
    const after = reading[key];
    return before != null && after != null && after > before;
  };
  if ((flags.health && reading.verdict === "failed") || (flags.pending && (reading.pending ?? 0) > 0) ||
      (flags.uncorrectable && ((reading.uncorrectable ?? 0) > 0 || grew("mediaErrors"))) || (reading.wearPercent ?? 0) >= 100) {
    return { state: "problem", severity: "error" };
  }
  if ((flags.reallocated && grew("reallocated")) || grew("interfaceErrors") || (reading.wearPercent ?? 0) >= 90) {
    return { state: "problem", severity: "warn" };
  }
  const watched = [flags.reallocated ? "reallocated" : null, flags.pending ? "pending" : null,
    ...(flags.uncorrectable ? ["uncorrectable", "mediaErrors"] as const : []), "interfaceErrors", "wearPercent"] as const;
  const available = watched.some(key => key !== null && reading[key] !== null) || (flags.health && reading.verdict !== "unknown");
  const lostEvidence = watched.some(key => key !== null && previous?.[key] != null && reading[key] === null) ||
    (flags.health && previous?.verdict !== undefined && previous.verdict !== "unknown" && reading.verdict === "unknown");
  return { state: available && !lostEvidence ? "ok" : "unknown", severity: "warn" };
}
