import { timingSafeEqual } from "crypto";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { validateServerEnv } from "@/lib/env";
import { ExportRenderer } from "@/components/editron/export-renderer";

export const dynamic = "force-dynamic";

function tokensMatch(received: string | null, expected: string): boolean {
  if (!received) return false;
  const receivedBytes = Buffer.from(received);
  const expectedBytes = Buffer.from(expected);
  return receivedBytes.length === expectedBytes.length &&
    timingSafeEqual(receivedBytes, expectedBytes);
}

export default async function ExportRenderPage() {
  const requestHeaders = await headers();
  const { EXPORT_RENDER_SECRET } = validateServerEnv();
  if (!EXPORT_RENDER_SECRET || !tokensMatch(
    requestHeaders.get("x-editron-render-token"),
    EXPORT_RENDER_SECRET,
  )) {
    notFound();
  }

  return <ExportRenderer />;
}
