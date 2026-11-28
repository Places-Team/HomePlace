import "server-only";
import { createHash, randomBytes, randomInt } from "node:crypto";
import { prisma } from "./db";
import { decrypt, encrypt } from "./secretBox";
import type { LinkCapability, LinkPairRequest } from "./linkProtocol";
import { LINK_PROTOCOL_MAX } from "./linkProtocol";
import { linkServerId } from "./linkServer";
import { secretsEqual } from "./security";
import { activeApprovedCapabilities, withinApprovedCapabilities } from "./linkCapabilityPolicy";
import { migrateLegacyLinkCapabilities, reconcileLegacyLinkDevices } from "./linkCapabilityMigration";
import { discardFileTransfer, pruneExpiredFileTransfers } from "./linkFiles";
import { SHARE_LIFETIME_MS } from "./linkShare";
import { chooseLinkNotificationAction, type LinkNotificationMessage } from "./linkNotificationQueue";

const PAIRING_LIFETIME_MS = 5 * 60_000;
const MAX_PENDING_EVENTS = 50;
const DELIVERED_NOTIFICATION_RETENTION_MS = 30 * 24 * 60 * 60_000;
const NOTIFICATION_PRUNE_INTERVAL_MS = 60 * 60_000;
let lastNotificationPruneAt = 0;
export class UnapprovedCapabilitiesError extends Error {}

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const secret = () => randomBytes(32).toString("base64url");

export async function createLinkPairing(input: LinkPairRequest) {
  const claimSecret = secret();
  const expiresAt = new Date(Date.now() + PAIRING_LIFETIME_MS);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
    try {
      const pairing = await prisma.linkPairing.create({
        data: {
          code,
          claimSecretHash: digest(claimSecret),
          name: input.device.name,
          platform: input.device.platform,
          platformVersion: input.device.platformVersion,
          appVersion: input.device.appVersion,
          publicKey: input.publicKey,
          capabilities: JSON.stringify(input.capabilities),
          permissions: JSON.stringify(input.permissions),
          expiresAt,
        },
      });
      return { id: pairing.id, code, claimSecret, expiresAt: expiresAt.toISOString(), pollAfterSeconds: 2 };
    } catch (error) {
      if (!isUniqueConstraint(error) || attempt === 4) throw error;
    }
  }
  throw new Error("could not allocate pairing code");
}

export async function claimLinkPairing(id: string, claimSecret: string) {
  const pairing = await prisma.linkPairing.findUnique({ where: { id } });
  if (!pairing || !secretsEqual(pairing.claimSecretHash, digest(claimSecret))) return null;
  if (pairing.expiresAt.getTime() <= Date.now() && (pairing.status === "pending" || pairing.status === "approved")) {
    const now = new Date();
    await prisma.$transaction(async (tx) => {
      await tx.linkPairing.updateMany({
        where: { id, status: { in: ["pending", "approved"] } },
        data: { status: "expired", code: null, encryptedCredential: null },
      });
      if (pairing.deviceId) {
        await tx.linkDevice.updateMany({
          where: { id: pairing.deviceId, revokedAt: null },
          data: { revokedAt: now },
        });
      }
    });
    return { status: "expired" as const };
  }
  if (pairing.status !== "approved" || !pairing.deviceId || !pairing.encryptedCredential) {
    return { status: pairing.status as "pending" | "rejected" | "expired" | "claimed" };
  }
  const credential = await decrypt(pairing.encryptedCredential);
  if (!credential) return { status: "expired" as const };
  const claimed = await prisma.linkPairing.updateMany({
    where: { id, status: "approved", encryptedCredential: pairing.encryptedCredential },
    data: { status: "claimed", code: null, claimedAt: new Date(), encryptedCredential: null },
  });
  if (claimed.count !== 1) return { status: "claimed" as const };
  return {
    status: "approved" as const,
    serverId: await linkServerId(),
    deviceId: pairing.deviceId,
    credential,
  };
}

export async function approveLinkPairing(id: string, userId: string) {
  const pairing = await prisma.linkPairing.findUnique({ where: { id } });
  if (!pairing || pairing.status !== "pending" || pairing.expiresAt.getTime() <= Date.now()) return false;
  const credential = secret();
  const encryptedCredential = await encrypt(credential);
  return prisma.$transaction(async (tx) => {
    const reserved = await tx.linkPairing.updateMany({
      where: { id, status: "pending", expiresAt: { gt: new Date() } },
      data: { status: "approving" },
    });
    if (reserved.count !== 1) return false;
    const previous = await tx.linkDevice.findMany({
      where: { userId, publicKey: pairing.publicKey },
      select: { id: true, revokedAt: true, lastSeenAt: true, updatedAt: true },
      orderBy: [{ lastSeenAt: "desc" }, { updatedAt: "desc" }],
    });
    const deviceData = {
      name: pairing.name,
      platform: pairing.platform,
      platformVersion: pairing.platformVersion,
      appVersion: pairing.appVersion,
      publicKey: pairing.publicKey,
      credentialHash: digest(credential),
    capabilities: pairing.capabilities,
    approvedCapabilities: pairing.capabilities,
      permissions: pairing.permissions,
      userId,
      revokedAt: null,
      lastSeenAt: null,
    };
    const canonical = previous.find((item) => item.revokedAt === null) ?? previous[0];
    const device = canonical
      ? await tx.linkDevice.update({ where: { id: canonical.id }, data: deviceData })
      : await tx.linkDevice.create({ data: deviceData });
    const duplicateIds = previous.filter((item) => item.id !== device.id).map((item) => item.id);
    if (duplicateIds.length > 0) {
      await tx.linkDevice.updateMany({
        where: { id: { in: duplicateIds } },
        data: { revokedAt: new Date() },
      });
    }
    await tx.linkPairing.update({
      where: { id },
      data: {
        status: "approved",
        approvedById: userId,
        deviceId: device.id,
        encryptedCredential,
        code: null,
      },
    });
    return true;
  });
}

export async function rejectLinkPairing(id: string) {
  const result = await prisma.linkPairing.updateMany({
    where: { id, status: "pending" },
    data: { status: "rejected", code: null },
  });
  return result.count > 0;
}

export async function authenticateLinkDevice(request: Request) {
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return null;
  const token = header.slice(7);
  if (!/^[A-Za-z0-9_-]{40,80}$/.test(token)) return null;
  const credentialHash = digest(token);
  const device = await prisma.linkDevice.findFirst({ where: { credentialHash, revokedAt: null } });
  if (!device || device.approvedCapabilities !== null) return device;
  if (!await migrateLegacyLinkCapabilities(prisma, device.id, credentialHash)) return null;
  return prisma.linkDevice.findFirst({ where: { credentialHash, revokedAt: null, approvedCapabilities: { not: null } } });
}

export function linkDeviceHasPermission(device: { permissions: string }, permission: string): boolean {
  try {
    const permissions = JSON.parse(device.permissions) as unknown;
    return Array.isArray(permissions) && permissions.includes(permission);
  } catch {
    return false;
  }
}

export function linkDeviceHasCapability(device: { capabilities: string; approvedCapabilities: string | null }, capability: string): boolean {
  return activeApprovedCapabilities(device.capabilities, device.approvedCapabilities).has(capability);
}

export async function heartbeatLinkDevice(deviceId: string, acknowledgedEventIds: string[], capabilities?: LinkCapability[]) {
  await pruneExpiredFileTransfers();
  await prisma.linkCommand.updateMany({
    where: { deviceId, status: "pending", expiresAt: { lte: new Date() } },
    data: { status: "expired", completedAt: new Date() },
  });
  const queuedCommands = await prisma.linkDeviceEvent.findMany({
    where: { deviceId, kind: "command.execute", deliveredAt: null },
    select: { id: true, payload: true }, take: 100,
  });
  if (queuedCommands.length) {
    const liveCommands = await prisma.linkCommand.findMany({
      where: { deviceId, status: "pending", expiresAt: { gt: new Date() } }, select: { id: true },
    });
    const liveIds = new Set(liveCommands.map((command) => command.id));
    const staleIds = queuedCommands.flatMap((event) => {
      try { return liveIds.has((JSON.parse(event.payload) as { commandId?: string }).commandId ?? "") ? [] : [event.id]; }
      catch { return [event.id]; }
    });
    if (staleIds.length) await prisma.linkDeviceEvent.deleteMany({ where: { deviceId, id: { in: staleIds } } });
  }
  await pruneDeliveredLinkNotifications().catch((error) => console.error("Link notification cleanup failed:", error));
  const now = new Date();
  const clipboardCutoff = new Date(now.getTime() - 5 * 60_000);
  const shareCutoff = new Date(now.getTime() - SHARE_LIFETIME_MS);
  const declinedTransfers = acknowledgedEventIds.length ? await prisma.linkDeviceEvent.findMany({
    where: { deviceId, id: { in: acknowledgedEventIds }, kind: "share.offer" },
    select: { payload: true },
  }) : [];
  const events = await prisma.$transaction(async (tx) => {
    if (capabilities) {
      const device = await tx.linkDevice.findUniqueOrThrow({
        where: { id: deviceId }, select: { capabilities: true, approvedCapabilities: true },
      });
      const baseline = device.approvedCapabilities;
      if (baseline === null) throw new UnapprovedCapabilitiesError();
      if (!withinApprovedCapabilities(baseline, capabilities)) throw new UnapprovedCapabilitiesError();
    }
    await tx.linkDevice.update({
      where: { id: deviceId },
      data: { lastSeenAt: now, ...(capabilities ? { capabilities: JSON.stringify(capabilities) } : {}) },
    });
    await tx.linkDeviceEvent.deleteMany({
      where: {
        deviceId,
        OR: [
          { kind: "clipboard.offer", createdAt: { lt: clipboardCutoff } },
          { kind: "share.offer", createdAt: { lt: shareCutoff } },
        ],
      },
    });
    if (acknowledgedEventIds.length) {
      await tx.linkDeviceEvent.deleteMany({
        where: { deviceId, id: { in: acknowledgedEventIds }, kind: { in: ["clipboard.offer", "share.offer"] } },
      });
      await tx.linkDeviceEvent.updateMany({
        where: { deviceId, id: { in: acknowledgedEventIds }, kind: { notIn: ["clipboard.offer", "share.offer"] }, deliveredAt: null },
        data: { deliveredAt: now },
      });
    }
    const queued = await tx.linkDeviceEvent.findMany({
      where: { deviceId, deliveredAt: null },
      orderBy: { createdAt: "asc" },
      take: MAX_PENDING_EVENTS,
    });
    return queued;
  });
  await Promise.all(declinedTransfers.flatMap((event) => {
    try {
      const payload = JSON.parse(event.payload) as { transferId?: unknown };
      return typeof payload.transferId === "string" ? [discardFileTransfer(payload.transferId, deviceId)] : [];
    } catch {
      return [];
    }
  }));
  const commandEvents = events.filter((event) => event.kind === "command.execute");
  const validCommands = commandEvents.length ? await prisma.linkCommand.findMany({
    where: { deviceId, status: "pending", expiresAt: { gt: new Date() } },
    select: { id: true },
  }) : [];
  const validCommandIds = new Set(validCommands.map((command) => command.id));
  const deliverable = events.filter((event) => {
    if (event.kind !== "command.execute") return true;
    try { return validCommandIds.has((JSON.parse(event.payload) as { commandId?: string }).commandId ?? ""); }
    catch { return false; }
  });
  return {
    protocol: LINK_PROTOCOL_MAX,
    serverId: await linkServerId(),
    serverTime: now.toISOString(),
    events: deliverable.map((event) => ({
      protocol: LINK_PROTOCOL_MAX,
      id: event.id,
      type: event.kind,
      deviceId,
      sentAt: event.createdAt.toISOString(),
      payload: JSON.parse(event.payload) as unknown,
    })),
  };
}

async function pruneDeliveredLinkNotifications(): Promise<void> {
  const now = Date.now();
  if (now - lastNotificationPruneAt < NOTIFICATION_PRUNE_INTERVAL_MS) return;
  lastNotificationPruneAt = now;
  await prisma.linkDeviceEvent.deleteMany({
    where: {
      kind: "notification.deliver",
      deliveredAt: { lt: new Date(now - DELIVERED_NOTIFICATION_RETENTION_MS) },
    },
  });
}

export async function revokeLinkDevice(deviceId: string) {
  const result = await prisma.linkDevice.updateMany({
    where: { id: deviceId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  const { purgeRevokedLinkDevices } = await import("./linkDeviceRemoval");
  const removed = await purgeRevokedLinkDevices([deviceId]);
  return result.count > 0 || removed > 0;
}

export async function queueTestNotification(deviceId: string) {
  await reconcileLegacyLinkDevices(prisma, [deviceId]);
  const device = await prisma.linkDevice.findFirst({ where: { id: deviceId, revokedAt: null } });
  if (!device) return false;
  if (!linkDeviceHasCapability(device, "notification.receive")) return false;
  await prisma.linkDeviceEvent.create({
    data: {
      deviceId,
      kind: "notification.deliver",
      payload: JSON.stringify({ title: "HomePlace", body: "Test notification — connection is working." }),
    },
  });
  return true;
}

/** Queue an alert for every paired, capable device owned by these users. */
export async function queueLinkNotifications(
  userIds: string[],
  message: LinkNotificationMessage,
): Promise<number> {
  if (userIds.length === 0) return 0;
  const legacy = await prisma.linkDevice.findMany({
    where: { userId: { in: userIds }, revokedAt: null, approvedCapabilities: null },
    select: { id: true }, take: 100,
  });
  await reconcileLegacyLinkDevices(prisma, legacy.map((device) => device.id));
  const devices = await prisma.linkDevice.findMany({
    where: { userId: { in: userIds }, revokedAt: null },
    select: { id: true, capabilities: true, approvedCapabilities: true },
  });
  const capable = devices.filter((device) => linkDeviceHasCapability(device, "notification.receive"));
  let queued = 0;
  const payload = JSON.stringify(message);
  for (const device of capable) {
    const accepted = await prisma.$transaction(async (tx) => {
      const pending = await tx.linkDeviceEvent.findMany({
        where: { deviceId: device.id, kind: "notification.deliver", deliveredAt: null },
        orderBy: { createdAt: "asc" },
        take: MAX_PENDING_EVENTS,
        select: { id: true, payload: true },
      });
      const action = chooseLinkNotificationAction(pending, message, MAX_PENDING_EVENTS);
      if (action.kind === "skip") return false;
      if (action.kind === "replace" || action.kind === "evict") {
        await tx.linkDeviceEvent.delete({ where: { id: action.id } });
      }
      await tx.linkDeviceEvent.create({
        data: { deviceId: device.id, kind: "notification.deliver", payload },
      });
      return true;
    });
    if (accepted) queued += 1;
  }
  return queued;
}

/** Relay clipboard text only to the same user's explicitly capable devices. */
export async function relayClipboard(source: { id: string; userId: string | null; name: string }, text: string) {
  if (!source.userId) return 0;
  const legacy = await prisma.linkDevice.findMany({
    where: { userId: source.userId, revokedAt: null, approvedCapabilities: null },
    select: { id: true }, take: 100,
  });
  await reconcileLegacyLinkDevices(prisma, legacy.map((device) => device.id));
  const devices = await prisma.linkDevice.findMany({
    where: { userId: source.userId, id: { not: source.id }, revokedAt: null },
    select: { id: true, capabilities: true, approvedCapabilities: true },
  });
  const targets = devices.filter((device) => linkDeviceHasCapability(device, "clipboard.receive"));
  if (targets.length === 0) return 0;
  await prisma.$transaction(targets.map((device) => prisma.linkDeviceEvent.create({
    data: {
      deviceId: device.id,
      kind: "clipboard.offer",
      payload: JSON.stringify({ text, sourceName: source.name, sameAccount: true }),
    },
  })));
  return targets.length;
}

export async function shareTargets(source: { id: string; userId: string | null }) {
  if (!source.userId) return [];
  const legacy = await prisma.linkDevice.findMany({
    where: { revokedAt: null, approvedCapabilities: null, OR: [
      { userId: source.userId }, { allowHouseholdShares: true },
    ] }, select: { id: true }, take: 100,
  });
  await reconcileLegacyLinkDevices(prisma, legacy.map((device) => device.id));
  const devices = await prisma.linkDevice.findMany({
    where: {
      id: { not: source.id },
      revokedAt: null,
      OR: [{ userId: source.userId }, { allowHouseholdShares: true }],
    },
    select: {
      id: true,
      name: true,
      platform: true,
      capabilities: true,
      approvedCapabilities: true,
      lastSeenAt: true,
      permissions: true,
      userId: true,
      user: { select: { name: true } },
    },
    orderBy: { name: "asc" },
  });
  return devices.flatMap((device) => {
    const capabilities = activeApprovedCapabilities(device.capabilities, device.approvedCapabilities);
    const supportsText = capabilities.has("text.receive");
    const supportsUrl = capabilities.has("url.open");
    const supportsFile = capabilities.has("file.receive");
    if (!supportsText && !supportsUrl && !supportsFile) return [];
    return [{
      id: device.id,
      name: device.name,
      platform: device.platform,
      supportsText,
      supportsUrl,
      supportsFile,
      progressiveFileVersion: supportsFile && capabilities.has("file.progressive.receive") && linkDeviceHasPermission(device, "share.relay") ? 1 : null,
      online: device.lastSeenAt !== null && device.lastSeenAt.getTime() > Date.now() - 90_000,
      ownerName: device.user?.name ?? "HomePlace user",
      ownedByCurrentUser: device.userId === source.userId,
    }];
  });
}

export async function resolveShareTarget(
  source: { id: string; userId: string | null; capabilities: string; approvedCapabilities: string | null },
  targetDeviceId: string,
  type: "text" | "url" | "file",
) {
  if (!source.userId || !linkDeviceHasCapability(source, "share.send")) return null;
  await reconcileLegacyLinkDevices(prisma, [targetDeviceId]);
  const target = await prisma.linkDevice.findFirst({
    where: {
      id: targetDeviceId,
      NOT: { id: source.id },
      revokedAt: null,
      OR: [{ userId: source.userId }, { allowHouseholdShares: true }],
    },
    select: { id: true, capabilities: true, approvedCapabilities: true, userId: true },
  });
  if (!target) return null;
  const required = type === "text" ? "text.receive" : type === "url" ? "url.open" : "file.receive";
  return linkDeviceHasCapability(target, required) ? target : null;
}

export async function setHouseholdSharing(deviceId: string, enabled: boolean) {
  const result = await prisma.linkDevice.updateMany({
    where: { id: deviceId, revokedAt: null },
    data: { allowHouseholdShares: enabled },
  });
  return result.count > 0;
}

export async function setLinkDevicePermission(
  deviceId: string,
  permission: "share.relay" | "clipboard.relay" | "ideas.manage" | "plants.manage",
  enabled: boolean,
) {
  const device = await prisma.linkDevice.findFirst({
    where: { id: deviceId, revokedAt: null },
    select: { permissions: true, userId: true },
  });
  if (!device) return false;
  if (permission !== "share.relay" && !device.userId) return false;
  let current: string[] = [];
  try {
    const parsed = JSON.parse(device.permissions) as unknown;
    if (Array.isArray(parsed)) current = parsed.filter((item): item is string => typeof item === "string");
  } catch {
    current = [];
  }
  const permissions = new Set(current);
  if (enabled) permissions.add(permission);
  else permissions.delete(permission);
  const result = await prisma.linkDevice.updateMany({
    where: {
      id: deviceId,
      revokedAt: null,
      ...(permission !== "share.relay" ? { userId: device.userId } : {}),
    },
    data: { permissions: JSON.stringify([...permissions].sort()) },
  });
  return result.count > 0;
}

export async function queueShareOffer(
  targetDeviceId: string,
  payload: Record<string, string | number | boolean>,
) {
  await prisma.linkDeviceEvent.deleteMany({
    where: {
      deviceId: targetDeviceId,
      kind: "share.offer",
      createdAt: { lt: new Date(Date.now() - SHARE_LIFETIME_MS) },
    },
  });
  const pending = await prisma.linkDeviceEvent.count({
    where: { deviceId: targetDeviceId, kind: "share.offer", deliveredAt: null },
  });
  if (pending >= 20) return false;
  await prisma.linkDeviceEvent.create({
    data: { deviceId: targetDeviceId, kind: "share.offer", payload: JSON.stringify(payload) },
  });
  return true;
}

export async function queueDashboardShare(
  targetDeviceId: string,
  type: "text" | "url",
  value: string,
  sourceUserId: string,
): Promise<"queued" | "unavailable" | "unsupported" | "full"> {
  await reconcileLegacyLinkDevices(prisma, [targetDeviceId]);
  const target = await prisma.linkDevice.findFirst({
    where: { id: targetDeviceId, revokedAt: null },
    select: { id: true, capabilities: true, approvedCapabilities: true, userId: true },
  });
  if (!target) return "unavailable";
  const required = type === "url" ? "url.open" : "text.receive";
  if (!linkDeviceHasCapability(target, required)) return "unsupported";
  const queued = await queueShareOffer(target.id, {
    type,
    value,
    sourceName: "HomePlace",
    sameAccount: target.userId === sourceUserId,
  });
  return queued ? "queued" : "full";
}

function isUniqueConstraint(error: unknown): boolean {
  return !!error && typeof error === "object" && "code" in error && (error as { code?: unknown }).code === "P2002";
}
