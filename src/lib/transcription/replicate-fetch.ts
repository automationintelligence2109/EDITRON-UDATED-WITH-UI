type ReplicateFetch = (input: Request | string, init?: RequestInit) => Promise<Response>;
const RATE_LIMIT_BACKOFF_MS = [30_000, 60_000, 120_000, 300_000] as const;

export function parseRetryAfterMs(
  value: string | null,
  now = Date.now(),
): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds > 0) return seconds * 1000;

  const date = Date.parse(value);
  return Number.isFinite(date) && date > now ? date - now : null;
}

export function createReplicateFetch(
  fetchRequest: ReplicateFetch = fetch,
  sleep: (milliseconds: number) => Promise<void> = (milliseconds) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds)),
): ReplicateFetch {
  let rateLimitAttempt = 0;
  return async (input, init) => {
    const response = await fetchRequest(input, init);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const url = input instanceof Request ? input.url : String(input);
    const path = new URL(url).pathname;
    if (response.status !== 429 || method.toUpperCase() !== "POST" ||
      !/^\/v1\/(?:models\/[^/]+\/[^/]+\/)?predictions\/?$/.test(path)) {
      if (response.status !== 429) rateLimitAttempt = 0;
      return response;
    }

    let retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
    if (retryAfterMs === null) {
      try {
        const body: unknown = await response.clone().json();
        if (body && typeof body === "object" && "retry_after" in body) {
          const retryAfter = Number(body.retry_after);
          if (Number.isFinite(retryAfter) && retryAfter > 0) {
            retryAfterMs = retryAfter * 1000;
          }
        }
      } catch (error) {
        console.warn("[Transcription] Could not read the rate-limit retry delay:", error);
      }
    }
    const backoffMs = RATE_LIMIT_BACKOFF_MS[
      Math.min(rateLimitAttempt, RATE_LIMIT_BACKOFF_MS.length - 1)
    ];
    rateLimitAttempt += 1;
    const delayMs = Math.max(backoffMs, retryAfterMs ?? 0);
    console.warn(`[Transcription] Provider rate limit reached; retrying after ${Math.ceil(delayMs / 1000)} seconds.`);
    await sleep(delayMs);
    return response;
  };
}

export function isReplicateRateLimitError(error: unknown): boolean {
  return error instanceof Error && "response" in error &&
    error.response instanceof Response && error.response.status === 429;
}
