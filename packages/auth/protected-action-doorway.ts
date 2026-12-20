import type { NextRequest, NextResponse } from "next/server";

const PROTECTED_ACTION_PATH_PREFIXES = ["/invite", "/auth/link"] as const;

export function isProtectedActionDoorwayPath(pathname: string): boolean {
  return PROTECTED_ACTION_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export function applyProtectedActionHeaders(
  response: NextResponse,
): NextResponse {
  response.headers.set(
    "Cache-Control",
    "private, no-store, no-transform, max-age=0",
  );
  response.headers.set("CDN-Cache-Control", "no-store");
  response.headers.set("Vercel-CDN-Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");

  return response;
}

export function doorwayWithoutEndedSession(
  request: NextRequest,
  ended: NextResponse,
  forward: (request: NextRequest) => NextResponse,
): NextResponse {
  const clears = ended.cookies.getAll();

  for (const { name } of clears) {
    request.cookies.delete(name);
  }

  const response = forward(request);

  for (const clear of clears) {
    response.cookies.set(clear);
  }

  return applyProtectedActionHeaders(response);
}
