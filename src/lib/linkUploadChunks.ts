import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { link, mkdir, open, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { decrypt } from "./secretBox";

export const PROGRESSIVE_CHUNK_BYTES = 8 * 1024 * 1024;
export function uploadChunkDirectory(id: string) {
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw new Error("invalid upload id");
  return path.join(process.env.DATA_DIR?.trim() || "/data", "link-upload-sessions", id);
}
async function keyFor(encryptedKey: string) {
  const key = Buffer.from(await decrypt(encryptedKey), "base64");
  if (key.length !== 32) throw new Error("invalid upload key");
  return key;
}

export async function readCommittedChunk(id: string, encryptedKey: string, offset: number) {
  const filename = path.join(uploadChunkDirectory(id), String(offset));
  const info = await stat(filename);
  if (!info.isFile() || info.size < 29 || info.size > PROGRESSIVE_CHUNK_BYTES + 28) throw new Error("invalid chunk size");
  const file = await readFile(filename);
  const decipher = createDecipheriv("aes-256-gcm", await keyFor(encryptedKey), file.subarray(0, 12));
  decipher.setAAD(Buffer.from(`${id}:${offset}`));
  decipher.setAuthTag(file.subarray(-16));
  return Buffer.concat([decipher.update(file.subarray(12, -16)), decipher.final()]);
}

/** Publish a synced immutable file before advancing its SQLite committed offset. */
export async function writeCommittedChunk(id: string, encryptedKey: string, offset: number, bytes: Buffer) {
  const directory = uploadChunkDirectory(id);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = path.join(directory, `.writing-${randomBytes(16).toString("hex")}`);
  const destination = path.join(directory, String(offset));
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", await keyFor(encryptedKey), iv);
  cipher.setAAD(Buffer.from(`${id}:${offset}`));
  const encrypted = Buffer.concat([iv, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
  try {
    const handle = await open(temporary, "wx", 0o600);
    try { await handle.writeFile(encrypted); await handle.sync(); } finally { await handle.close(); }
    try { await link(temporary, destination); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (!(await readCommittedChunk(id, encryptedKey, offset)).equals(bytes)) return false;
    }
    const dir = await open(directory, "r");
    try { await dir.sync(); } finally { await dir.close(); }
    return true;
  } finally { await rm(temporary, { force: true }).catch(() => undefined); }
}

export async function removeUploadChunks(id: string) {
  await rm(uploadChunkDirectory(id), { recursive: true, force: true });
}
