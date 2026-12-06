import assert from "node:assert/strict";
import test from "node:test";
import Replicate from "replicate";
import {
  createReplicateFetch,
  isReplicateRateLimitError,
  parseRetryAfterMs,
} from "./replicate-fetch";

test("uses exponential rate-limit backoff when Retry-After is shorter", async () => {
  const waits: number[] = [];
  const response = new Response(JSON.stringify({ retry_after: 2 }), { status: 429 });
  const wrapped = createReplicateFetch(async () => response, async (ms) => { waits.push(ms); });
  assert.equal(await wrapped("https://api.replicate.com/v1/predictions", { method: "POST" }), response);
  assert.deepEqual(waits, [30000]);
});

test("honors Retry-After values longer than the exponential backoff", async () => {
  const waits: number[] = [];
  const response = new Response(null, { status: 429, headers: { "Retry-After": "100" } });
  const wrapped = createReplicateFetch(async () => response, async (ms) => { waits.push(ms); });
  await wrapped("https://api.replicate.com/v1/models/owner/name/predictions", { method: "POST" });
  assert.deepEqual(waits, [100000]);
});

test("uses the increasing backoff schedule for consecutive rate limits", async () => {
  const waits: number[] = [];
  const wrapped = createReplicateFetch(
    async () => new Response(JSON.stringify({}), { status: 429 }),
    async (ms) => { waits.push(ms); },
  );
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await wrapped("https://api.replicate.com/v1/predictions", { method: "POST" });
  }
  assert.deepEqual(waits, [30000, 60000, 120000, 300000, 300000]);
});

test("parses Retry-After seconds and HTTP dates", () => {
  const now = Date.parse("2026-12-06T00:00:00Z");
  assert.equal(parseRetryAfterMs("45", now), 45000);
  assert.equal(parseRetryAfterMs("Sun, 06 Dec 2026 00:01:00 GMT", now), 60000);
  assert.equal(parseRetryAfterMs("Sun, 06 Dec 2026 00:00:00 GMT", now), null);
  assert.equal(parseRetryAfterMs(null, now), null);
});

test("does not delay unrelated requests or non-rate-limit failures", async () => {
  const waits: number[] = [];
  const wrapped = createReplicateFetch(async (_input, init) =>
    new Response(null, { status: init?.method === "POST" ? 500 : 429 }),
  async (ms) => { waits.push(ms); });
  await wrapped("https://api.replicate.com/v1/predictions", { method: "GET" });
  await wrapped("https://api.replicate.com/v1/predictions", { method: "POST" });
  assert.deepEqual(waits, []);
});

test("recognizes provider rate-limit errors without exposing other errors", () => {
  const limited = Object.assign(new Error("provider error"), { response: new Response(null, { status: 429 }) });
  assert.equal(isReplicateRateLimitError(limited), true);
  assert.equal(isReplicateRateLimitError(new Error("other error")), false);
});

test("the Replicate SDK retries a throttled prediction after the delay", async () => {
  let attempts = 0;
  const waits: number[] = [];
  const client = new Replicate({
    auth: "test-token",
    fetch: createReplicateFetch(async () => {
      attempts++;
      return attempts === 1
        ? new Response(JSON.stringify({ retry_after: 1 }), { status: 429 })
        : new Response(JSON.stringify({ status: "succeeded", output: { text: "done" } }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
    }, async (ms) => { waits.push(ms); }),
  });
  assert.deepEqual(await client.run("owner/model:version", { input: {} }), { text: "done" });
  assert.equal(attempts, 2);
  assert.deepEqual(waits, [30000]);
});
