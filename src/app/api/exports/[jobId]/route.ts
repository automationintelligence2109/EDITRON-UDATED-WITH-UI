import { NextRequest, NextResponse } from "next/server";
import { db, ExportJobStatus } from "@/lib/db";
import { createR2ReadUrl, getUserR2Prefix } from "@/lib/r2";
import { getAuthenticatedUserId } from "@/lib/server-auth";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ jobId: string }> };

export async function GET(_request: NextRequest, { params }: RouteContext) {
  const userId = await getAuthenticatedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Sign in to check export status." }, { status: 401 });
  }

  const { jobId } = await params;
  const job = await db.exportJob.findFirst({
    where: { id: jobId, userId },
    select: {
      status: true,
      stage: true,
      progress: true,
      error: true,
      outputKey: true,
    },
  });
  if (!job) {
    return NextResponse.json({ error: "Export job not found." }, { status: 404 });
  }

  let result: { videoUrl: string; downloadUrl: string } | null = null;
  if (job.status === ExportJobStatus.SUCCEEDED) {
    if (!job.outputKey) {
      console.error(`[Export] Completed job ${jobId} has no saved output key.`);
      return NextResponse.json({ error: "Export output is unavailable." }, { status: 500 });
    }

    const exportPrefix = `${getUserR2Prefix(userId)}exports/`;
    if (!job.outputKey.startsWith(exportPrefix) || job.outputKey.includes("..")) {
      console.error(`[Export] Job ${jobId} has an invalid output key.`);
      return NextResponse.json({ error: "Export output is unavailable." }, { status: 500 });
    }

    const [videoUrl, downloadUrl] = await Promise.all([
      createR2ReadUrl(job.outputKey),
      createR2ReadUrl(job.outputKey, true),
    ]);
    result = { videoUrl, downloadUrl };
  }

  const status = job.status === ExportJobStatus.SUCCEEDED
    ? "completed"
    : job.status === ExportJobStatus.PROCESSING
      ? "processing"
      : job.status === ExportJobStatus.FAILED
        ? "failed"
        : "queued";

  return NextResponse.json({
    status,
    stage: job.stage,
    progress: job.progress,
    error: job.error,
    result,
  }, {
    headers: { "Cache-Control": "no-store" },
  });
}
