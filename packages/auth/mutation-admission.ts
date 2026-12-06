import { NextResponse, type NextRequest } from "next/server";

import { isPolicyReportMediaType, POLICY_REPORT_PATH } from "./policy-report";
import {
  mutationMediaType,
  STUDIO_ORIGIN_REFUSAL,
  trustedMutationSource,
  UNSUPPORTED_MUTATION_TYPE,
} from "./request-headers";

const writes = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const signedRoutes = new Set([
  "/api/webhooks/stripe-connect",
  "/api/webhooks/stripe-payment-events",
  "/api/email/webhooks/resend",
  "/api/inngest",
]);

function isEmptyWrite(request: Request): boolean {
  if (request.headers.has("transfer-encoding")) return false;
  const length = request.headers.get("content-length");
  return length === null || length === "0";
}

export async function admitApiMutation(
  request: NextRequest,
  path: string,
  surface: "staff" | "missionary" | "donor" | null = null,
): Promise<NextResponse | null> {
  if (!writes.has(request.method)) return null;
  let canonical: string;
  try {
    canonical = decodeURIComponent(path).replace(/\/$/, "");
  } catch {
    const message = "Invalid request path.";
    return NextResponse.json(
      /^\/web-studio\/api(?:\/|$)/.test(path)
        ? { errors: [{ message }] }
        : { error: message },
      { status: 400 },
    );
  }
  const studio =
    canonical === "/web-studio/api" || canonical.startsWith("/web-studio/api/");
  if (!studio && !canonical.startsWith("/api/")) return null;
  const reject = (status: number, error: string) =>
    NextResponse.json(studio ? { errors: [{ message: error }] } : { error }, {
      status,
      headers: { "cache-control": "no-store" },
    });
  if (!trustedMutationSource(request, signedRoutes.has(canonical)))
    return reject(
      403,
      studio ? STUDIO_ORIGIN_REFUSAL : "Mutation origin not accepted.",
    );
  const contentType = mutationMediaType(request);
  if (contentType === undefined && isEmptyWrite(request)) return null;
  if (contentType === "application/json") return null;
  if (
    path === POLICY_REPORT_PATH &&
    request.method === "POST" &&
    isPolicyReportMediaType(contentType)
  )
    return null;
  if (
    studio &&
    request.method === "POST" &&
    contentType === "application/x-www-form-urlencoded" &&
    request.headers.get("x-payload-http-method-override") === "GET"
  )
    return null;
  if (
    contentType === "multipart/form-data" &&
    (studio ||
      canonical === "/api/email/assets/upload" ||
      (surface === "donor" && canonical === "/api/upload/image") ||
      (surface === "staff" && canonical === "/api/upload/editor-image"))
  )
    return null;
  return reject(415, UNSUPPORTED_MUTATION_TYPE);
}
