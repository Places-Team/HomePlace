import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";

const root = await mkdtemp(join(tmpdir(), "homeplace-incidents-"));
const DATABASE_URL = `file:${join(root, "test.db")}`;
try {
  const db = new PrismaClient({ datasourceUrl: DATABASE_URL });
  try {
    await db.$executeRawUnsafe("PRAGMA user_version=1");
  } finally {
    await db.$disconnect();
  }
  const options = { env: { ...process.env, DATABASE_URL }, stdio: "inherit" };
  execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "db", "push", "--skip-generate"], options);
  execFileSync(process.execPath, ["--require", "./scripts/server-test-preload.cjs", "--import", "tsx", "tests/incidentJournal.integration.ts"], options);
} finally {
  await rm(root, { recursive: true, force: true });
}
