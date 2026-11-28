import { createPublicKey } from "node:crypto";

export const LINK_PROTOCOL_MIN = 1;
export const LINK_PROTOCOL_MAX = 1;

export type LinkInfo = {
  product: "HomePlace";
  server: {
    id: string;
    name: string;
  };
  protocol: {
    min: number;
    max: number;
  };
  serverTime: string;
  features: {
    pairing: boolean;
    realtime: boolean;
    plants: boolean;
    plantPhotos: boolean;
    plantReminders: boolean;
    fileBatches: boolean;
    progressiveFiles: boolean;
  };
  limits: { maxFileBytes: number; maxPlantPhotoBytes: number };
};

export const LINK_CAPABILITIES = new Set([
  "notification.receive",
  "url.open",
  "text.receive",
  "file.receive",
  "file.batch.receive",
  "file.progressive.receive",
  "share.send",
  "device.battery",
  "device.network",
  "device.presence",
  "clipboard.send",
  "clipboard.receive",
  "system.lock",
  "system.sleep",
]);

export const LINK_PERMISSIONS = new Set([
  "dashboard.read",
  "calendar.read",
  "calendar.manage",
  "reminder.manage",
  "ideas.manage",
  "plants.manage",
  "media.request",
  "telegram.send",
  "clipboard.relay",
  "share.relay",
]);

export type LinkPermission = "dashboard.read" | "calendar.read" | "calendar.manage" | "reminder.manage" | "ideas.manage" | "plants.manage" | "media.request" | "telegram.send" | "clipboard.relay" | "share.relay";
export type LinkPlatform = "android" | "ios" | "macos" | "windows" | "linux";

export type LinkCapability = {
  name: string;
  version: number;
  constraints: Record<string, string>;
};

export type LinkPairRequest = {
  protocol: number;
  device: {
    name: string;
    platform: LinkPlatform;
    platformVersion: string;
    appVersion: string;
  };
  publicKey: string;
  capabilities: LinkCapability[];
  permissions: LinkPermission[];
};

export type LinkPairRequestError =
  | "invalid_protocol"
  | "invalid_device_name"
  | "invalid_device_platform"
  | "invalid_device_version"
  | "invalid_app_version"
  | "invalid_public_key"
  | "invalid_capabilities"
  | "invalid_permissions";

export type LinkPairRequestResult =
  | { request: LinkPairRequest; error?: never }
  | { request: null; error: LinkPairRequestError };

type LinkInfoInput = {
  serverId: string;
  serverName: string;
  maxFileBytes: number;
  now?: Date;
};

/** Builds the public installation description used before a device is paired. */
export function createLinkInfo(input: LinkInfoInput): LinkInfo {
  return {
    product: "HomePlace",
    server: {
      id: input.serverId,
      name: input.serverName,
    },
    protocol: {
      min: LINK_PROTOCOL_MIN,
      max: LINK_PROTOCOL_MAX,
    },
    serverTime: (input.now ?? new Date()).toISOString(),
    // These switches describe usable server features, not roadmap intent.
    features: {
      pairing: true,
      realtime: false,
      plants: true,
      plantPhotos: true,
      plantReminders: true,
      fileBatches: true,
      progressiveFiles: true,
    },
    limits: { maxFileBytes: input.maxFileBytes, maxPlantPhotoBytes: 12 * 1024 * 1024 },
  };
}

/** Parse the deliberately small public pairing document before database work. */
export function parseLinkPairRequest(value: unknown): LinkPairRequest | null {
  return parseLinkPairRequestDetailed(value).request;
}

/** Return a stable, non-sensitive reason so clients can explain rejected pairing requests. */
export function parseLinkPairRequestDetailed(value: unknown): LinkPairRequestResult {
  if (!value || typeof value !== "object") return { request: null, error: "invalid_protocol" };
  const input = value as Record<string, unknown>;
  if (input.protocol !== LINK_PROTOCOL_MAX || !input.device || typeof input.device !== "object") {
    return { request: null, error: "invalid_protocol" };
  }
  const device = input.device as Record<string, unknown>;
  const name = shortText(device.name, 80);
  const platform = parsePlatform(device.platform);
  const platformVersion = shortText(device.platformVersion, 40);
  const appVersion = shortText(device.appVersion, 40);
  const publicKey = typeof input.publicKey === "string" && isP256PublicKey(input.publicKey)
    ? input.publicKey
    : null;
  if (!name) return { request: null, error: "invalid_device_name" };
  if (!platform) return { request: null, error: "invalid_device_platform" };
  if (!platformVersion) return { request: null, error: "invalid_device_version" };
  if (!appVersion) return { request: null, error: "invalid_app_version" };
  if (!publicKey) return { request: null, error: "invalid_public_key" };

  const capabilities = parseLinkCapabilities(input.capabilities);
  if (!capabilities) return { request: null, error: "invalid_capabilities" };
  const permissions = parsePermissions(input.permissions);
  if (!permissions) return { request: null, error: "invalid_permissions" };
  return {
    request: {
      protocol: LINK_PROTOCOL_MAX,
      device: { name, platform, platformVersion, appVersion },
      publicKey,
      capabilities,
      permissions,
    },
  };
}

export function parseLinkCapabilities(value: unknown): LinkCapability[] | null {
  if (!Array.isArray(value)) return null;
  const capabilities: LinkCapability[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== "object") return null;
    const item = raw as Record<string, unknown>;
    if (typeof item.name !== "string" || !LINK_CAPABILITIES.has(item.name) || seen.has(item.name)) return null;
    if (!Number.isInteger(item.version) || Number(item.version) < 1 || Number(item.version) > 10) return null;
    if (item.name === "file.progressive.receive" && item.version !== 1) return null;
    if (!plainStringMap(item.constraints)) return null;
    seen.add(item.name);
    capabilities.push({ name: item.name, version: Number(item.version), constraints: item.constraints });
  }
  if (capabilities.length > 16) return null;
  return capabilities;
}

function parsePermissions(value: unknown): LinkPermission[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > LINK_PERMISSIONS.size) return null;
  const permissions: LinkPermission[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string" || !LINK_PERMISSIONS.has(item) || seen.has(item)) return null;
    seen.add(item);
    permissions.push(item as LinkPermission);
  }
  return permissions;
}

function isP256PublicKey(value: string): boolean {
  try {
    const der = Buffer.from(value, "base64");
    if (der.length !== 91 || der.toString("base64") !== value) return false;
    const key = createPublicKey({ key: der, format: "der", type: "spki" });
    return key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1";
  } catch {
    return false;
  }
}

function shortText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const result = value.trim();
  return result && result.length <= max ? result : null;
}

function parsePlatform(value: unknown): LinkPlatform | null {
  return value === "android" ||
    value === "ios" ||
    value === "macos" ||
    value === "windows" ||
    value === "linux"
    ? value
    : null;
}

function plainStringMap(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.length <= 16 && entries.every(([key, item]) => key.length <= 60 && typeof item === "string" && item.length <= 160);
}

/** Server IDs are UUIDs so clients can validate them without knowing the database. */
export function isLinkServerId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
