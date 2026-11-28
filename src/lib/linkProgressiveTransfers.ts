import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { LinkUploadSession } from "@prisma/client";
import { prisma } from "./db";
import { encrypt } from "./secretBox";
import { availableFileLimit } from "./fileUploadPolicy";
import { linkDeviceHasCapability, linkDeviceHasPermission } from "./linkDevices";
import { safeFilename } from "./linkShare";
import { PROGRESSIVE_CHUNK_BYTES, readCommittedChunk, writeCommittedChunk, removeUploadChunks } from "./linkUploadChunks";

const unavailable = () => ({ error: "upload unavailable", status: 404 as const });
const terminal = () => ({ error: "upload ended", status: 410 as const });
type Input = { source: { id: string }; targetDeviceId: string; filename: string; mimeType: string; size: number; requestKey?: string; batchFileId?: string };

/** All operations re-read both devices; request-time snapshots are not authority. */
async function endpoints(sourceId: string, targetId: string) {
  const [source, target] = await Promise.all([
    prisma.linkDevice.findFirst({ where: { id: sourceId, revokedAt: null } }),
    prisma.linkDevice.findFirst({ where: { id: targetId, revokedAt: null } }),
  ]);
  if (!source?.userId || !target?.userId || source.id === target.id ||
    !linkDeviceHasPermission(source, "share.relay") || !linkDeviceHasPermission(target, "share.relay") ||
    !linkDeviceHasCapability(source, "share.send") || !linkDeviceHasCapability(target, "file.receive") ||
    !linkDeviceHasCapability(target, "file.progressive.receive") ||
    (source.userId !== target.userId && !target.allowHouseholdShares)) return null;
  return { source, target };
}

async function authorizedSession(id: string, deviceId: string, recipientOnly = false) {
  const row = await prisma.linkUploadSession.findFirst({ where: { id, progressive: true, expiresAt: { gt: new Date() },
    ...(recipientOnly ? { targetDeviceId: deviceId } : { OR: [{ sourceDeviceId: deviceId }, { targetDeviceId: deviceId }] }) } });
  return row && await endpoints(row.sourceDeviceId, row.targetDeviceId) ? row : null;
}
function view(row: LinkUploadSession) {
  return { id: row.id, size: Number(row.size), offset: Number(row.offset), uploadedBytes: Number(row.offset), chunkBytes: PROGRESSIVE_CHUNK_BYTES,
    status: row.status, recipientDecision: row.recipientDecision, sha256: row.status === "complete" || row.status === "received" ? row.sha256 : null,
    expiresAt: row.expiresAt.toISOString() };
}

export async function beginProgressiveUpload(input: Input) {
  if (input.batchFileId || !input.requestKey || !/^[A-Za-z0-9_-]{16,80}$/.test(input.requestKey) ||
    !Number.isSafeInteger(input.size) || input.size < 1) return { error: "invalid progressive upload", status: 400 } as const;
  const devices = await endpoints(input.source.id, input.targetDeviceId);
  if (!devices) return unavailable();
  const filename = safeFilename(input.filename), mimeType = input.mimeType.slice(0, 120);
  const existing = await prisma.linkUploadSession.findUnique({ where: { sourceDeviceId_progressiveRequestKey: {
    sourceDeviceId: input.source.id, progressiveRequestKey: input.requestKey,
  } } });
  if (existing) {
    if (existing.targetDeviceId !== input.targetDeviceId || existing.size !== BigInt(input.size) || existing.filename !== filename || existing.mimeType !== mimeType) {
      return { error: "request key metadata conflict", status: 409 } as const;
    }
    return existing.expiresAt > new Date() ? view(existing) : unavailable();
  }
  const available = await availableFileLimit();
  const encryptedKey = await encrypt(randomBytes(32).toString("base64"));
  try {
    return await prisma.$transaction(async tx => {
      const pending = await tx.linkDeviceEvent.count({ where: { deviceId: devices.target.id, kind: "share.offer", deliveredAt: null } });
      if (pending >= 20) return { error: "too many pending offers", status: 429 } as const;
      const sessions = await tx.linkUploadSession.findMany({ where: { expiresAt: { gt: new Date() }, status: { in: ["uploading", "finalizing"] } }, select: { sourceDeviceId: true, size: true, offset: true } });
      if (sessions.filter(row => row.sourceDeviceId === input.source.id).length >= 3) return { error: "too many active uploads", status: 429 } as const;
      const reserved = sessions.reduce((sum, row) => sum + Number(row.size - row.offset), 0);
      if (input.size > available - reserved) return { error: "file exceeds available storage", status: 413 } as const;
      const row = await tx.linkUploadSession.create({ data: { sourceDeviceId: devices.source.id, targetDeviceId: devices.target.id,
        progressive: true, progressiveRequestKey: input.requestKey, filename, mimeType, size: BigInt(input.size), encryptedKey,
        expiresAt: new Date(Date.now() + 24 * 60 * 60_000) } });
      await tx.linkDeviceEvent.create({ data: { deviceId: devices.target.id, kind: "share.offer", payload: JSON.stringify({
        type: "file.progressive", sessionId: row.id, filename, mimeType, size: input.size, sourceName: devices.source.name,
        sameAccount: devices.source.userId === devices.target.userId,
      }) } });
      return view(row);
    });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") return beginProgressiveUpload(input);
    throw error;
  }
}

export async function progressiveStatus(id: string, deviceId: string) {
  let row = await authorizedSession(id, deviceId);
  if (!row) return null;
  if (row.status === "finalizing" && row.finalizingAt && row.finalizingAt.getTime() < Date.now() - 60 * 60_000) {
    await prisma.linkUploadSession.updateMany({ where: { id, status: "finalizing", finalizingAt: row.finalizingAt }, data: { status: "uploading", finalizingAt: null } });
    row = await authorizedSession(id, deviceId);
  }
  return row ? view(row) : null;
}

async function endSession(row: LinkUploadSession, status: "failed" | "canceled" | "received", decision?: "rejected") {
  const changed = await prisma.linkUploadSession.updateMany({ where: { id: row.id, progressive: true, status: { notIn: ["received", "canceled", "failed"] } },
    data: { status, finalizingAt: null, encryptedKey: "", ...(decision ? { recipientDecision: decision } : {}) } });
  await prisma.linkDeviceEvent.deleteMany({ where: { deviceId: row.targetDeviceId, kind: "share.offer", payload: { contains: `"sessionId":"${row.id}"` } } });
  await removeUploadChunks(row.id).catch(() => undefined);
  return changed.count === 1;
}

export async function decideProgressiveUpload(id: string, deviceId: string, decision: "accept" | "reject", automatic = false) {
  const row = await authorizedSession(id, deviceId, true);
  if (!row || row.status === "received" || row.status === "failed") return false;
  if (automatic) {
    const devices = await endpoints(row.sourceDeviceId, row.targetDeviceId);
    if (!devices || devices.source.userId !== devices.target.userId) return false;
  }
  if (decision === "reject") {
    if (row.status === "canceled") return row.recipientDecision === "rejected";
    await endSession(row, "canceled", "rejected"); return true;
  }
  if (row.status === "canceled" || row.recipientDecision === "rejected") return false;
  return (await prisma.linkUploadSession.updateMany({ where: { id, recipientDecision: { in: ["pending", "accepted"] }, status: { in: ["uploading", "finalizing", "complete"] } }, data: { recipientDecision: "accepted" } })).count === 1;
}

export async function cancelProgressiveUpload(id: string, deviceId: string) {
  const row = await authorizedSession(id, deviceId);
  if (!row || row.status === "received" || row.status === "failed") return false;
  await endSession(row, "canceled"); return true;
}

export async function appendProgressiveChunk(id: string, deviceId: string, offset: number, bytes: Buffer) {
  const row = await authorizedSession(id, deviceId);
  if (!row || row.sourceDeviceId !== deviceId || row.status !== "uploading") return unavailable();
  if (offset !== Number(row.offset)) return { error: "offset mismatch", offset: Number(row.offset), status: 409 } as const;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset % PROGRESSIVE_CHUNK_BYTES !== 0 || bytes.length !== Math.min(PROGRESSIVE_CHUNK_BYTES, Number(row.size) - offset)) {
    return { error: "invalid chunk size or offset", status: 400 } as const;
  }
  try {
    if (!(await writeCommittedChunk(id, row.encryptedKey, offset, bytes))) return { error: "chunk content conflict", status: 409 } as const;
    const current = await authorizedSession(id, deviceId);
    if (!current || current.status !== "uploading") { await removeUploadChunks(id).catch(() => undefined); return unavailable(); }
    const changed = await prisma.linkUploadSession.updateMany({ where: { id, progressive: true, sourceDeviceId: deviceId, status: "uploading", offset: BigInt(offset), expiresAt: { gt: new Date() } }, data: { offset: BigInt(offset + bytes.length) } });
    if (changed.count) return { offset: offset + bytes.length } as const;
    const latest = await progressiveStatus(id, deviceId);
    if (latest?.status === "uploading" && latest.offset === offset + bytes.length) return { offset: latest.offset } as const;
    return { error: "upload state changed", status: 409 } as const;
  } catch {
    await endSession(row, "failed"); return { error: "could not commit chunk", status: 410 } as const;
  }
}

export async function readProgressiveChunk(id: string, deviceId: string, offset: number) {
  const row = await authorizedSession(id, deviceId, true);
  if (!row) return unavailable();
  if (["failed", "canceled", "received"].includes(row.status)) return terminal();
  if (row.recipientDecision !== "accepted") return unavailable();
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > Number(row.size) || (offset !== Number(row.size) && offset % PROGRESSIVE_CHUNK_BYTES !== 0)) {
    return { error: "invalid chunk offset", status: 409 } as const;
  }
  if (offset >= Number(row.offset)) return row.status === "complete" && offset === Number(row.size)
    ? { status: 204 as const } : { status: 202 as const, waiting: true, offset, uploadedBytes: Number(row.offset) };
  try {
    const bytes = await readCommittedChunk(id, row.encryptedKey, offset);
    if (bytes.length !== Math.min(PROGRESSIVE_CHUNK_BYTES, Number(row.size) - offset) || offset + bytes.length > Number(row.offset)) throw new Error("invalid committed chunk");
    const current = await authorizedSession(id, deviceId, true);
    if (!current) return unavailable();
    if (current.recipientDecision !== "accepted" || ["failed", "canceled", "received"].includes(current.status)) return terminal();
    return { status: 200 as const, bytes, nextOffset: offset + bytes.length };
  } catch { await endSession(row, "failed"); return terminal(); }
}

export async function finalizeProgressiveUpload(id: string, deviceId: string) {
  await progressiveStatus(id, deviceId);
  const row = await authorizedSession(id, deviceId);
  if (!row || row.sourceDeviceId !== deviceId) return unavailable();
  if (["failed", "canceled"].includes(row.status)) return terminal();
  if (["complete", "received"].includes(row.status)) return { id, status: "complete", size: Number(row.size), sha256: row.sha256! };
  if (row.status !== "uploading" || row.offset !== row.size) return { error: "upload is incomplete or finalizing", status: 409 } as const;
  const claimed = await prisma.linkUploadSession.updateMany({ where: { id, progressive: true, status: "uploading", offset: row.size }, data: { status: "finalizing", finalizingAt: new Date() } });
  if (!claimed.count) return { error: "upload already finalizing", status: 409 } as const;
  try {
    const hash = createHash("sha256");
    for (let offset = 0; offset < Number(row.size); offset += PROGRESSIVE_CHUNK_BYTES) {
      const current = await authorizedSession(id, deviceId);
      if (!current || current.status !== "finalizing") return unavailable();
      const bytes = await readCommittedChunk(id, row.encryptedKey, offset);
      if (bytes.length !== Math.min(PROGRESSIVE_CHUNK_BYTES, Number(row.size) - offset)) throw new Error("invalid chunk size");
      hash.update(bytes);
    }
    const sha256 = hash.digest("hex");
    const changed = await prisma.linkUploadSession.updateMany({ where: { id, status: "finalizing", expiresAt: { gt: new Date() } }, data: { status: "complete", sha256, finalizingAt: null } });
    return changed.count ? { id, status: "complete", size: Number(row.size), sha256 } : unavailable();
  } catch { await endSession(row, "failed"); return { error: "chunk integrity check failed", status: 410 } as const; }
}

export async function acknowledgeProgressiveReceive(id: string, deviceId: string, size: number, sha256: string) {
  const row = await authorizedSession(id, deviceId, true);
  if (!row || row.recipientDecision !== "accepted" || !["complete", "received"].includes(row.status) ||
    !Number.isSafeInteger(size) || BigInt(size) !== row.size || row.sha256 !== sha256) return false;
  if (row.status === "received") return true;
  if (await endSession(row, "received")) return true;
  const current = await authorizedSession(id, deviceId, true);
  return current?.status === "received" && current.sha256 === sha256 && current.size === BigInt(size);
}
