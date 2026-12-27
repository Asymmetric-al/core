import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { isPolicyReportMediaType, POLICY_REPORT_PATH } from "./policy-report";
import {
  FILE_BYTES_TYPE,
  mutationMediaType,
  sameOriginReport,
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

const IMPORT_FILE =
  /^\/api\/admin\/data-tools\/imports\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/file$/i;

export function isPolicyReportAddress(request: NextRequest): boolean {
  return request.nextUrl.pathname === POLICY_REPORT_PATH;
}

function emptyRefusal(status: number, headers: Record<string, string> = {}) {
  return new NextResponse(null, {
    status,
    headers: { "cache-control": "no-store", ...headers },
  });
}

export function admitPolicyReport(request: NextRequest): NextResponse | null {
  if (request.method !== "POST") {
    return emptyRefusal(405, { allow: "POST" });
  }

  if (!sameOriginReport(request)) {
    return emptyRefusal(403);
  }

  if (!isPolicyReportMediaType(mutationMediaType(request))) {
    return emptyRefusal(415);
  }

  return null;
}

function isEmptyWrite(request: Request): boolean {
  if (request.headers.has("transfer-encoding")) {
    return false;
  }

  const length = request.headers.get("content-length");

  return length === null || length === "0";
}

function mutationPath(path: string): string | null {
  try {
    return decodeURIComponent(path).replace(/\/$/, "");
  } catch {
    return null;
  }
}

function isStudioPath(canonical: string): boolean {
  return (
    canonical === "/web-studio/api" || canonical.startsWith("/web-studio/api/")
  );
}

function isCheckedPath(canonical: string): boolean {
  return isStudioPath(canonical) || canonical.startsWith("/api/");
}

export function checksMutationAt(path: string): boolean {
  const canonical = mutationPath(path);

  return canonical === null || isCheckedPath(canonical);
}

export async function admitApiMutation(
  request: NextRequest,
  path: string,
  surface: "staff" | "missionary" | "donor" | null = null,
): Promise<NextResponse | null> {
  if (!writes.has(request.method)) {
    return null;
  }

  const canonical = mutationPath(path);

  if (canonical === null) {
    const message = "Invalid request path.";

    return NextResponse.json(
      /^\/web-studio\/api(?:\/|$)/.test(path)
        ? { errors: [{ message }] }
        : { error: message },
      { status: 400 },
    );
  }

  if (!isCheckedPath(canonical)) {
    return null;
  }

  const studio = isStudioPath(canonical);

  const reject = (status: number, error: string) =>
    NextResponse.json(studio ? { errors: [{ message: error }] } : { error }, {
      status,
      headers: { "cache-control": "no-store" },
    });

  if (!trustedMutationSource(request, signedRoutes.has(canonical))) {
    return reject(
      403,
      studio ? STUDIO_ORIGIN_REFUSAL : "Mutation origin not accepted.",
    );
  }

  const contentType = mutationMediaType(request);

  if (contentType === undefined && isEmptyWrite(request)) {
    return null;
  }

  if (contentType === "application/json") {
    return null;
  }

  if (
    studio &&
    request.method === "POST" &&
    contentType === "application/x-www-form-urlencoded" &&
    request.headers.get("x-payload-http-method-override") === "GET"
  ) {
    return null;
  }

  if (
    contentType === "multipart/form-data" &&
    (studio ||
      canonical === "/api/email/assets/upload" ||
      (surface === "donor" && canonical === "/api/upload/image") ||
      (surface === "staff" && canonical === "/api/upload/editor-image"))
  ) {
    return null;
  }

  if (
    contentType === FILE_BYTES_TYPE &&
    surface === "staff" &&
    request.method === "POST" &&
    IMPORT_FILE.test(canonical)
  ) {
    return null;
  }

  return reject(415, UNSUPPORTED_MUTATION_TYPE);
}
