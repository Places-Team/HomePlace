import { randomBytes } from "node:crypto";
import { chmod, mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PrismaClient } from "@prisma/client";

const additions = [
  { name: "progressive", type: "BOOLEAN", notnull: 1, defaultValue: "false", sql: '"progressive" BOOLEAN NOT NULL DEFAULT false' },
  { name: "recipientDecision", type: "TEXT", notnull: 1, defaultValue: "'pending'", sql: '"recipientDecision" TEXT NOT NULL DEFAULT \'pending\'' },
  { name: "sha256", type: "TEXT", notnull: 0, defaultValue: null, sql: '"sha256" TEXT' },
  { name: "progressiveRequestKey", type: "TEXT", notnull: 0, defaultValue: null, sql: '"progressiveRequestKey" TEXT' },
];

/** Add only progressive-transfer columns, preserving all existing sessions and indexes. */
export async function migrateProgressiveUploadSessions(db, dataDir) {
  const tables = await db.$queryRawUnsafe("SELECT name FROM sqlite_master WHERE type='table' AND name='LinkUploadSession'");
  if (!tables.length) return;
  const columns = await db.$queryRawUnsafe('PRAGMA table_info("LinkUploadSession")');
  for (const field of additions) {
    const column = columns.find(column => column.name === field.name);
    if (!column) continue;
    if (column.type.toUpperCase() !== field.type || Number(column.notnull) !== field.notnull ||
      (column.dflt_value?.toLowerCase() ?? null) !== field.defaultValue) {
      throw new Error(`Unexpected ${field.name} schema/type; migration refused`);
    }
  }
  const missing = additions.filter(field => !columns.some(column => column.name === field.name));
  if (!columns.some(column => column.name === "sourceDeviceId" && column.type.toUpperCase() === "TEXT")) throw new Error("Unexpected sourceDeviceId schema; migration refused");
  const indexName = "LinkUploadSession_sourceDeviceId_progressiveRequestKey_key";
  const indexes = await db.$queryRawUnsafe('PRAGMA index_list("LinkUploadSession")');
  const index = indexes.find(index => index.name === indexName);
  if (index) {
    const fields = await db.$queryRawUnsafe(`PRAGMA index_info("${indexName}")`);
    if (Number(index.unique) !== 1 || fields.length !== 2 || fields[0].name !== "sourceDeviceId" || fields[1].name !== "progressiveRequestKey") throw new Error("Unexpected progressive request index schema; migration refused");
  }
  if (columns.some(column => column.name === "progressiveRequestKey")) {
    const duplicates = await db.$queryRawUnsafe('SELECT sourceDeviceId, progressiveRequestKey FROM "LinkUploadSession" WHERE progressiveRequestKey IS NOT NULL GROUP BY sourceDeviceId, progressiveRequestKey HAVING COUNT(*) > 1 LIMIT 1');
    if (duplicates.length) throw new Error("Duplicate progressive request identities; migration refused");
  }
  if (!missing.length && index) return;
  const integrity = await db.$queryRawUnsafe("PRAGMA integrity_check");
  if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") throw new Error("Database integrity check failed before migration");
  const backupDir = path.join(dataDir, "backups");
  await mkdir(backupDir, { recursive: true, mode: 0o700 });
  const backup = path.join(backupDir, `homeplace-pre-progressive-${Date.now()}-${randomBytes(4).toString("hex")}.db`);
  await db.$executeRawUnsafe(`VACUUM INTO '${backup.replaceAll("'", "''")}'`);
  await chmod(backup, 0o600);
  await db.$transaction(async tx => {
    const before = await tx.$queryRawUnsafe('SELECT COUNT(*) AS count FROM "LinkUploadSession"');
    for (const field of missing) await tx.$executeRawUnsafe(`ALTER TABLE "LinkUploadSession" ADD COLUMN ${field.sql}`);
    if (!index) await tx.$executeRawUnsafe(`CREATE UNIQUE INDEX "${indexName}" ON "LinkUploadSession"("sourceDeviceId", "progressiveRequestKey")`);
    const after = await tx.$queryRawUnsafe('SELECT COUNT(*) AS count FROM "LinkUploadSession"');
    const result = await tx.$queryRawUnsafe("PRAGMA integrity_check");
    if (before[0].count !== after[0].count || result.length !== 1 || result[0].integrity_check !== "ok") {
      throw new Error("Progressive migration integrity or row-count check failed");
    }
  });
  console.log(`Progressive upload migration backup: ${backup}`);
}

async function main() {
  const db = new PrismaClient();
  try { await migrateProgressiveUploadSessions(db, process.env.DATA_DIR?.trim() || "/data"); }
  catch (error) { console.error(error); process.exitCode = 1; }
  finally { await db.$disconnect(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) void main();
