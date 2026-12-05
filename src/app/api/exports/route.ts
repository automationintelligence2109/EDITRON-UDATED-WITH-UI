import { randomUUID } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { validateServerEnv } from "@/lib/env";
import { getExportQueue } from "@/lib/export/queue";
import { exportRequestSchema, isAllowedExternalBrollUrl } from "@/lib/export/types";
import { getUserR2Prefix } from "@/lib/r2";
import { ensureGuestUser, getAuthenticatedUserId } from "@/lib/server-auth";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(request: NextRequest) {
  const env = validateServerEnv();
  const userId = await getAuthenticatedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Sign in before exporting a video." }, { status: 401 });
  }
  if (!env.DATABASE_URL || !env.REDIS_URL) {
    return NextResponse.json({ error: "Video export requires PostgreSQL and Redis." }, { status: 503 });
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid export request." }, { status: 400 });
  }
  const parsed = exportRequestSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json({ error: "Export settings are invalid." }, { status: 400 });
  }

  const userPrefix = getUserR2Prefix(userId);
  const sourcePrefix = `${userPrefix}source/`;
  if (!parsed.data.sourceKey.startsWith(sourcePrefix) || parsed.data.sourceKey.includes("..")) {
    return NextResponse.json({ error: "The video does not belong to this account." }, { status: 403 });
  }

  const brollPrefix = `${userPrefix}broll/`;
  for (const clip of parsed.data.snapshot.brolls) {
    if (clip.sourceKey) {
      if (!clip.sourceKey.startsWith(brollPrefix) || clip.sourceKey.includes("..")) {
        return NextResponse.json({ error: "A B-roll file does not belong to this account." }, { status: 403 });
      }
    } else if (clip.source === "user" || !isAllowedExternalBrollUrl(clip.previewUrl)) {
      return NextResponse.json({ error: "A B-roll URL is not supported for server export." }, { status: 400 });
    }
  }
  if (parsed.data.snapshot.isAudio) {
    return NextResponse.json({ error: "Video export needs a video source." }, { status: 400 });
  }

  const jobId = randomUUID();
  let jobCreated = false;
  try {
    if (userId.startsWith("guest_")) await ensureGuestUser(userId);
    await db.exportJob.create({
      data: {
        id: jobId,
        userId,
        sourceKey: parsed.data.sourceKey,
        payload: JSON.stringify(parsed.data.snapshot),
        quality: parsed.data.quality,
        durationSeconds: parsed.data.durationSeconds,
      },
    });
    jobCreated = true;
    await getExportQueue().add("render", { jobId, userId }, { jobId });
    return NextResponse.json({ jobId, status: "QUEUED" }, { status: 202 });
  } catch (error) {
    console.error("[Export] Could not queue video:", error);
    if (jobCreated) {
      await db.exportJob.delete({ where: { id: jobId } }).catch((cleanupError) => {
        console.error("[Export] Could not remove incomplete job record:", cleanupError);
      });
    }
    return NextResponse.json({ error: "Could not queue this export. Please try again shortly." }, { status: 503 });
  }
}
