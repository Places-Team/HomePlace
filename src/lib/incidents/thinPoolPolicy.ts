import { createHash } from "node:crypto";
import { z } from "zod";

export const thinPoolKinds = { data: "storage.thin-pool-data", metadata: "storage.thin-pool-metadata" } as const;
export const THIN_POOL_SAMPLE = "storage.thin-pool-sample";
const name = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.+-]{0,63}$/);
const size = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const bytes = z.object({ total: size, used: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) })
  .refine(value => value.used <= value.total);
const reading = z.object({
  resourceId: z.string().regex(/^thin-pool:[a-f0-9]{32}$/),
  label: z.string().min(1).max(196),
  data: bytes.nullable(), metadata: bytes.nullable(),
});

export type ThinPoolReading = z.infer<typeof reading>;

export function parseThinPools(node: string, rows: readonly Record<string, unknown>[]): ThinPoolReading[] {
  if (!name.safeParse(node).success) return [];
  return rows.flatMap(row => {
    const group = name.safeParse(row.vg);
    const pool = name.safeParse(row.lv);
    if (!group.success || !pool.success) return [];
    const identity = JSON.stringify([node, group.data, pool.data]);
    const data = bytes.safeParse({ total: row.lv_size, used: row.used });
    const metadata = bytes.safeParse({ total: row.metadata_size, used: row.metadata_used });
    return [{
      resourceId: `thin-pool:${createHash("sha256").update(identity).digest("hex").slice(0, 32)}`,
      label: `${node} · ${group.data}/${pool.data}`,
      data: data.success ? data.data : null,
      metadata: metadata.success ? metadata.data : null,
    }];
  });
}

export function assessThinPool(value: ThinPoolReading["data"], dimension: keyof typeof thinPoolKinds = "data") {
  if (!value) return { state: "unknown", severity: "warn" } as const;
  const usage = value.used / value.total;
  return {
    state: usage >= (dimension === "metadata" ? 0.80 : 0.85) ? "problem" : "ok",
    severity: usage >= 0.95 ? "error" : "warn",
  } as const;
}

export function decodeThinPool(facts: string) {
  try {
    const result = reading.safeParse(JSON.parse(facts));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
