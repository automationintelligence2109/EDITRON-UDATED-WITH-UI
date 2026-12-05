import { HeadBucketCommand } from "@aws-sdk/client-s3";
import Redis from "ioredis";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { validateServerEnv, type ServerEnvironment } from "@/lib/env";
import { getR2Client } from "@/lib/r2";

export const runtime = "nodejs";

type CheckResult = "ok" | "error";

async function checkDatabase(env: ServerEnvironment): Promise<void> {
  if (!env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not configured.");
  }
  await db.$queryRaw`SELECT 1`;
}

async function checkRedis(env: ServerEnvironment): Promise<void> {
  if (!env.REDIS_URL) {
    throw new Error("REDIS_URL is not configured.");
  }
  const connection = new Redis(env.REDIS_URL, {
    lazyConnect: true,
    connectTimeout: 5_000,
    maxRetriesPerRequest: 1,
    retryStrategy: () => null,
  });
  try {
    await connection.connect();
    if (await connection.ping() !== "PONG") {
      throw new Error("Redis health check returned an unexpected response.");
    }
  } finally {
    connection.disconnect();
  }
}

async function checkR2(): Promise<void> {
  const r2 = getR2Client();
  await r2.client.send(new HeadBucketCommand({ Bucket: r2.bucket }));
}

async function runCheck(name: string, operation: () => Promise<void>): Promise<CheckResult> {
  try {
    await operation();
    return "ok";
  } catch {
    console.error(`[Health] ${name} check failed.`);
    return "error";
  }
}

export async function GET() {
  const env = validateServerEnv();
  const [database, redis, r2] = await Promise.all([
    runCheck("Database", () => checkDatabase(env)),
    runCheck("Redis", () => checkRedis(env)),
    runCheck("R2", checkR2),
  ]);
  const checks = { database, redis, r2 };
  const ok = Object.values(checks).every((status) => status === "ok");

  return NextResponse.json({ ok, checks }, {
    status: ok ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
