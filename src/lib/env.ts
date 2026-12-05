import { z } from "zod";

const optionalString = z.preprocess(
  (value) => typeof value === "string" && value.trim() === "" ? undefined : value,
  z.string().trim().optional(),
);

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

const serverEnvironmentSchema = z.object({
  NODE_ENV: optionalString,
  DATABASE_URL: optionalString.refine((value) => {
    if (!value) return true;
    try {
      return ["postgres:", "postgresql:"].includes(new URL(value).protocol);
    } catch {
      return false;
    }
  }, "Expected a postgres:// or postgresql:// URL."),
  REDIS_URL: optionalString.refine((value) => {
    if (!value) return true;
    try {
      return ["redis:", "rediss:"].includes(new URL(value).protocol);
    } catch {
      return false;
    }
  }, "Expected a redis:// or rediss:// URL."),
  R2_ENDPOINT: optionalString.refine((value) => !value || isHttpUrl(value), "Expected an HTTP(S) URL."),
  R2_ACCESS_KEY_ID: optionalString,
  R2_SECRET_ACCESS_KEY: optionalString,
  R2_BUCKET_NAME: optionalString,
  REPLICATE_API_TOKEN: optionalString,
  EXPORT_RENDER_SECRET: optionalString,
  EXPORT_RENDER_URL: optionalString.refine((value) => !value || isHttpUrl(value), "Expected an HTTP(S) URL."),
  AUTH_ENABLED: z.preprocess(
    (value) => value === undefined ? false : value === "true" ? true : value === "false" ? false : value,
    z.boolean(),
  ),
  NEXTAUTH_URL: optionalString,
  NEXTAUTH_SECRET: optionalString,
  GOOGLE_CLIENT_ID: optionalString,
  GOOGLE_CLIENT_SECRET: optionalString,
  PYTHON_BIN: optionalString,
  FFMPEG_PATH: optionalString,
  FFPROBE_PATH: optionalString,
  MOTION_GRAPHICS_MODEL: optionalString,
  REPLICATE_MODEL_VERSION: optionalString.refine((value) => {
    if (!value) return true;
    const slash = value.indexOf("/");
    const colon = value.indexOf(":", slash + 1);
    return slash > 0 && colon > slash + 1 && colon < value.length - 1 && !/\s/.test(value);
  }, "Expected a Replicate model version in owner/name:version format."),
  MAX_TRANSCRIPTIONS_PER_HOUR: optionalString,
  TRANSCRIPTION_WORKER_CONCURRENCY: optionalString,
  EXPORT_WORKER_CONCURRENCY: optionalString,
  EXPORT_BROWSER_PATH: optionalString,
}).superRefine((environment, context) => {
  const requiredVariables: Array<keyof typeof environment> = [
    "R2_ENDPOINT",
    "R2_ACCESS_KEY_ID",
    "R2_SECRET_ACCESS_KEY",
    "R2_BUCKET_NAME",
    "REPLICATE_API_TOKEN",
    "REPLICATE_MODEL_VERSION",
    "EXPORT_RENDER_SECRET",
  ];

  if (environment.NODE_ENV === "production") {
    requiredVariables.push("DATABASE_URL", "REDIS_URL");
  }

  if (environment.AUTH_ENABLED) {
    requiredVariables.push(
      "DATABASE_URL",
      "NEXTAUTH_URL",
      "NEXTAUTH_SECRET",
      "GOOGLE_CLIENT_ID",
      "GOOGLE_CLIENT_SECRET",
    );
    if (environment.NEXTAUTH_URL && !isHttpUrl(environment.NEXTAUTH_URL)) {
      context.addIssue({
        code: "custom",
        path: ["NEXTAUTH_URL"],
        message: "Expected an HTTP(S) URL.",
      });
    }
  }
  for (const key of new Set(requiredVariables)) {
    if (!environment[key]) {
      context.addIssue({
        code: "custom",
        path: [key],
        message: "Required server configuration.",
      });
    }
  }
});

export type ServerEnvironment = z.infer<typeof serverEnvironmentSchema>;

export function validateServerEnv(
  input: Record<string, string | undefined> = process.env,
): ServerEnvironment {
  const parsed = serverEnvironmentSchema.safeParse(input);
  if (parsed.success) return parsed.data;

  const invalidVariables = [...new Set(
    parsed.error.issues.map((issue) => String(issue.path[0] ?? "environment")),
  )];
  throw new Error(
    `Missing or invalid server environment variables: ${invalidVariables.join(", ")}`,
  );
}
