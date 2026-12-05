import { Queue } from "bullmq";
import { createQueueRedisConnection } from "@/lib/redis";
import type { ExportJobData } from "./types";

export const EXPORT_QUEUE_NAME = "editron-exports";

let exportQueue: Queue<ExportJobData> | null = null;

export function getExportQueue(): Queue<ExportJobData> {
  if (!exportQueue) {
    exportQueue = new Queue<ExportJobData>(EXPORT_QUEUE_NAME, {
      connection: createQueueRedisConnection(),
      defaultJobOptions: {
        attempts: 2,
        backoff: { type: "exponential", delay: 5_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
      },
    });
  }
  return exportQueue;
}
