import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { CheckpointConflict, ingestObservations } from "@/lib/incidents/journal";
import { sourceBatchSchema } from "@/lib/incidents/observations";
import { matchesMonitoringCredential } from "@/lib/incidents/sourceAuth";

const MAX_BYTES = 128 * 1024;

async function readBody(request: Request): Promise<unknown> {
  if (!request.body || Number(request.headers.get("content-length")) > MAX_BYTES) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) {
        void reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!matchesMonitoringCredential(process.env.HOMEPLACE_MONITOR_SOURCES, id, request.headers.get("authorization"))) {
    return NextResponse.json({ error: "invalid monitoring credential" }, { status: 401 });
  }
  const batch = sourceBatchSchema.safeParse(await readBody(request));
  if (!batch.success || batch.data.observations.some(event => event.kind === "availability.sample" || event.kind === "backup.sample" || event.kind === "disk.smart-reading")) {
    return NextResponse.json({ error: "invalid monitoring batch" }, { status: 400 });
  }
  await prisma.monitorSource.upsert({ where: { id }, create: { id }, update: {} });
  try {
    return NextResponse.json(await ingestObservations(id, batch.data, new Date()));
  } catch (error) {
    if (!(error instanceof CheckpointConflict)) throw error;
    return NextResponse.json({ error: "monitoring checkpoint conflict" }, { status: 409 });
  }
}
