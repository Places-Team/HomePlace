import { z } from "zod";

export const HOST_BOOT_KIND = "host.boot";
const evidence = z.object({
  label: z.string().min(1).max(100),
  seenAt: z.number().int().positive(),
  bootAt: z.number().int().positive(),
}).strict();

export function decodeHostBoot(facts: string) {
  try {
    const result = evidence.safeParse(JSON.parse(facts));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
