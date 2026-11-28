import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { migrateProgressiveUploadSessions } from "../scripts/migrate-progressive-upload-sessions.mjs";

async function database() {
  const directory = await mkdtemp(path.join(tmpdir(), "homeplace-progressive-migration-"));
  return { directory, db: new PrismaClient({ datasources: { db: { url: `file:${directory}/test.db` } } }) };
}

test("progressive migration preserves legacy sessions and indexes and is idempotent", async () => {
  const { directory, db } = await database();
  try {
    await db.$executeRawUnsafe('CREATE TABLE "LinkUploadSession" ("id" TEXT PRIMARY KEY, "marker" TEXT, "batchFileId" TEXT, "sourceDeviceId" TEXT NOT NULL)');
    await db.$executeRawUnsafe('CREATE UNIQUE INDEX "LinkUploadSession_batchFileId_key" ON "LinkUploadSession"("batchFileId")');
    await db.$executeRawUnsafe('INSERT INTO "LinkUploadSession" VALUES (\'old\', \'kept\', \'batch\', \'source\')');
    await migrateProgressiveUploadSessions(db, directory);
    await migrateProgressiveUploadSessions(db, directory);
    const rows = await db.$queryRawUnsafe('SELECT id, marker, batchFileId, progressive, recipientDecision, sha256 FROM "LinkUploadSession"');
    assert.deepEqual(rows, [{ id: "old", marker: "kept", batchFileId: "batch", progressive: false, recipientDecision: "pending", sha256: null }]);
    const indexes = await db.$queryRawUnsafe<Array<{ name: string }>>('PRAGMA index_list("LinkUploadSession")');
    assert.ok(indexes.some(index => index.name === "LinkUploadSession_batchFileId_key"));
    assert.ok(indexes.some(index => index.name === "LinkUploadSession_sourceDeviceId_progressiveRequestKey_key"));
    assert.deepEqual(await db.$queryRawUnsafe('PRAGMA integrity_check'), [{ integrity_check: "ok" }]);
  } finally { await db.$disconnect(); }
});

test("conflicting progressive schema is refused before any column is added", async () => {
  const { directory, db } = await database();
  try {
    await db.$executeRawUnsafe('CREATE TABLE "LinkUploadSession" ("id" TEXT PRIMARY KEY, "recipientDecision" INTEGER)');
    await db.$executeRawUnsafe('INSERT INTO "LinkUploadSession" VALUES (\'old\', 7)');
    await assert.rejects(migrateProgressiveUploadSessions(db, directory), /schema|type/i);
    const columns = await db.$queryRawUnsafe<Array<{ name: string }>>('PRAGMA table_info("LinkUploadSession")');
    assert.equal(columns.some(column => column.name === "progressive"), false);
    assert.deepEqual(await db.$queryRawUnsafe('SELECT * FROM "LinkUploadSession"'), [{ id: "old", recipientDecision: 7 }]);
  } finally { await db.$disconnect(); }
});

test("duplicate progressive request identities are refused without deleting sessions", async () => {
  const { directory, db } = await database();
  try {
    await db.$executeRawUnsafe('CREATE TABLE "LinkUploadSession" ("id" TEXT PRIMARY KEY, "sourceDeviceId" TEXT NOT NULL, "progressiveRequestKey" TEXT)');
    await db.$executeRawUnsafe('INSERT INTO "LinkUploadSession" VALUES (\'one\',\'source\',\'same-key\'), (\'two\',\'source\',\'same-key\')');
    await assert.rejects(migrateProgressiveUploadSessions(db, directory), /duplicate/i);
    assert.deepEqual(await db.$queryRawUnsafe('SELECT id FROM "LinkUploadSession" ORDER BY id'), [{ id: "one" }, { id: "two" }]);
    const columns = await db.$queryRawUnsafe<Array<{ name: string }>>('PRAGMA table_info("LinkUploadSession")');
    assert.equal(columns.some(column => column.name === "progressive"), false);
  } finally { await db.$disconnect(); }
});
