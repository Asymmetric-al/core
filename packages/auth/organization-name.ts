import { NextRequest, NextResponse } from "next/server";

import { isCoreName } from "./core-names";

interface HostReader {
  headers: { get: (name: string) => string | null };
  nextUrl?: { host: string };
  url?: string;
}

export function requestHost(request: HostReader): string {
  const header = request.headers.get("host")?.trim();

  if (header) {
    return header;
  }

  if (request.nextUrl?.host) {
    return request.nextUrl.host;
  }

  try {
    return request.url ? new URL(request.url).host : "";
  } catch {
    return "";
  }
}

export function isOrganizationNameRequest(
  request: HostReader,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return !isCoreName(requestHost(request), env);
}

export function organizationNameRefusal(): NextResponse {
  return new NextResponse(null, {
    status: 404,
    headers: { "cache-control": "no-store", "x-robots-tag": "noindex" },
  });
}

export function organizationNameRefusalResponse(): Response {
  return new Response(null, {
    status: 404,
    headers: { "cache-control": "no-store", "x-robots-tag": "noindex" },
  });
}

export const SESSION_ROOTS = [
  "/login",
  "/register",
  "/forgot-password",
  "/auth",
  "/invite",
  "/donor-dashboard",
  "/choose-organization",
  "/no-access",
  "/operator",
  "/web-studio",
  "/sign",
  "/admin",
  "/missionary",
] as const;

function underRoot(pathname: string, root: string): boolean {
  return pathname === root || pathname.startsWith(`${root}/`);
}

export function isSessionRootPath(pathname: string): boolean {
  return SESSION_ROOTS.some((root) => underRoot(pathname, root));
}

const ANONYMOUS_API_PATHS = [
  "/api/health",
  "/api/health/migrations",
  "/api/playwright-ready",
] as const;

const GIVING_API_PATHS = ["/api/checkout/config", "/api/donate"] as const;
const ANONYMOUS_API_PREFIXES = ["/api/media/"] as const;

export function isAnonymousDonorPath(
  pathname: string,
  givingOpen: boolean,
): boolean {
  if (isSessionRootPath(pathname)) {
    return false;
  }

  if (underRoot(pathname, "/checkout")) {
    return givingOpen;
  }

  if (!underRoot(pathname, "/api")) {
    return true;
  }

  const anonymousPaths: readonly string[] = ANONYMOUS_API_PATHS;
  const givingPaths: readonly string[] = GIVING_API_PATHS;

  if (anonymousPaths.includes(pathname)) {
    return true;
  }

  if (givingPaths.includes(pathname)) {
    return givingOpen;
  }

  return ANONYMOUS_API_PREFIXES.some(
    (prefix) => pathname.startsWith(prefix) && pathname.length > prefix.length,
  );
}

const SESSION_COOKIE_NAME =
  /^(?:__Host-)?(?:asym-session|session-mark|sb-[^=;]*-auth-token)(?:-code-verifier)?(?:\.\d+)?$/;

export function isSessionCookie(name: string): boolean {
  return SESSION_COOKIE_NAME.test(name.trim());
}

export function withoutSessionCookies(cookie: string | null): string | null {
  if (!cookie) {
    return null;
  }

  const kept = cookie
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .filter((part) => !isSessionCookie(part.split("=")[0] ?? ""));

  return kept.length > 0 ? kept.join("; ") : null;
}

export function anonymousRequest(request: NextRequest): NextRequest {
  const cookie = request.headers.get("cookie");
  const kept = withoutSessionCookies(cookie);
  const bearer = request.headers.has("authorization");

  if (kept === cookie && !bearer) {
    return request;
  }

  const headers = new Headers(request.headers);

  if (kept === null) {
    headers.delete("cookie");
  } else {
    headers.set("cookie", kept);
  }

  headers.delete("authorization");

  const hasBody =
    request.method !== "GET" &&
    request.method !== "HEAD" &&
    request.body !== null;

  const init: ConstructorParameters<typeof NextRequest>[1] = {
    method: request.method,
    headers,
    nextConfig: { basePath: request.nextUrl.basePath },
  };

  if (hasBody) {
    init.body = request.body;
    init.duplex = "half";
  }

  return new NextRequest(request.url, init);
}

export function isCoreFrontOrigin(
  origin: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  try {
    return isCoreName(new URL(origin).host, env);
  } catch {
    return false;
  }
}
