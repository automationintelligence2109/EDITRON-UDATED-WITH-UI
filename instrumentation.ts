export async function register() {
  if (process.env.NEXT_RUNTIME !== "edge") {
    const { validateServerEnv } = await import("./src/lib/env");
    validateServerEnv();
  }
}
