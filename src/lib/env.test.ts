import assert from "node:assert/strict";
import test from "node:test";
import { validateServerEnv } from "./env";

const validEnvironment = {
  DATABASE_URL: "postgresql://editron:local@localhost:5432/editron",
  REDIS_URL: "redis://localhost:6379",
  R2_ENDPOINT: "https://account.r2.cloudflarestorage.com",
  R2_ACCESS_KEY_ID: "local-key",
  R2_SECRET_ACCESS_KEY: "local-secret",
  R2_BUCKET_NAME: "editron",
  REPLICATE_API_TOKEN: "local-token",
  REPLICATE_MODEL_VERSION: "owner/model:version",
  EXPORT_RENDER_SECRET: "local-render-secret",
};

test("server environment accepts the required services when auth is disabled", () => {
  const parsed = validateServerEnv(validEnvironment);

  assert.equal(parsed.AUTH_ENABLED, false);
  assert.equal(parsed.DATABASE_URL, validEnvironment.DATABASE_URL);
});

test("server environment reports all missing core variables without echoing values", () => {
  assert.throws(
    () => validateServerEnv({ NODE_ENV: "production" }),
    (error: unknown) => {
      assert(error instanceof Error);
      assert.match(error.message, /DATABASE_URL/);
      assert.match(error.message, /REDIS_URL/);
      assert.match(error.message, /R2_SECRET_ACCESS_KEY/);
      assert.doesNotMatch(error.message, /local-secret|local-token/);
      return true;
    },
  );
});

test("server environment requires a pinned Replicate model version", () => {
  const { REPLICATE_MODEL_VERSION: _modelVersion, ...environment } = validEnvironment;

  assert.throws(
    () => validateServerEnv(environment),
    /REPLICATE_MODEL_VERSION/,
  );
  assert.throws(
    () => validateServerEnv({ ...validEnvironment, REPLICATE_MODEL_VERSION: "owner/model" }),
    /REPLICATE_MODEL_VERSION/,
  );
});

test("development may use local jobs without database or Redis configuration", () => {
  const { DATABASE_URL: _databaseUrl, REDIS_URL: _redisUrl, ...localEnvironment } = validEnvironment;

  const parsed = validateServerEnv(localEnvironment);

  assert.equal(parsed.DATABASE_URL, undefined);
  assert.equal(parsed.REDIS_URL, undefined);
});

test("server environment requires Google auth settings when authentication is enabled", () => {
  assert.throws(
    () => validateServerEnv({ ...validEnvironment, AUTH_ENABLED: "true" }),
    (error: unknown) => {
      assert(error instanceof Error);
      assert.match(error.message, /NEXTAUTH_URL/);
      assert.match(error.message, /GOOGLE_CLIENT_ID/);
      assert.match(error.message, /GOOGLE_CLIENT_SECRET/);
      return true;
    },
  );
});
