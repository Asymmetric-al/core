import { isBackgroundRequest } from "@asym/database/session-activity";
import {
  isLoopbackHost,
  SESSION_CACHE_HEADERS,
  sessionCookieClears,
  type SessionCookiePolicy,
} from "@asym/database/session-cookie";
import { NextResponse, type NextRequest } from "next/server";

interface Rpc {
  rpc(
    name: "check_staff_session",
    args: { p_tenant_id: string | null; p_touch?: boolean },
  ): PromiseLike<{ data: unknown; error: unknown }>;
}

export type StaffSessionState =
  | { state: "expired" | "forbidden" | "unrestricted" | "unavailable" }
  | {
      state: "active";
      userId: string;
      sessionId: string;
      proof: string | null;
    };

export async function readStaffSession(
  client: Rpc,
  tenantId: string | null,
  touch = true,
): Promise<StaffSessionState> {
  try {
    const { data, error } = await client.rpc("check_staff_session", {
      p_tenant_id: tenantId,
      ...(touch ? {} : { p_touch: false }),
    });
    if (!error && data && typeof data === "object" && "state" in data) {
      if (
        data.state === "expired" ||
        data.state === "forbidden" ||
        data.state === "unrestricted"
      )
        return { state: data.state };
      if (
        data.state === "active" &&
        "user_id" in data &&
        typeof data.user_id === "string" &&
        "session_id" in data &&
        typeof data.session_id === "string"
      ) {
        const proof = "proof" in data ? data.proof : null;
        return {
          state: "active",
          userId: data.user_id,
          sessionId: data.session_id,
          proof: typeof proof === "string" ? proof : null,
        };
      }
    }
  } catch {}
  return { state: "unavailable" };
}

export function isCoreSessionHost(host: string): boolean {
  try {
    const address = new URL("https://" + host);
    if (
      address.host !== host.toLowerCase() ||
      address.username ||
      address.password
    )
      return false;
    return (
      isLoopbackHost(host) ||
      ["asymmetric.al", "asymmetrical.org"].some(
        (suffix) =>
          address.hostname === suffix ||
          address.hostname.endsWith("." + suffix),
      ) ||
      [
        process.env.VERCEL_URL,
        process.env.VERCEL_BRANCH_URL,
        process.env.VERCEL_PROJECT_PRODUCTION_URL,
      ].some((value) => value && value.toLowerCase() === address.host)
    );
  } catch {
    return false;
  }
}

const expiryRedirects = new WeakSet<Response>();

export function isStaffExpiryRedirect(response: Response): boolean {
  return expiryRedirects.has(response);
}

function loginLocation(request: NextRequest): URL {
  const host = request.headers.get("host") ?? request.nextUrl.host;
  if (isCoreSessionHost(host)) {
    const scheme = isLoopbackHost(host) ? request.nextUrl.protocol : "https:";
    return new URL(
      (request.nextUrl.basePath || "") + "/login",
      scheme + "//" + host,
    );
  }
  return new URL("https://admin.asymmetric.al/login");
}

export async function staffSessionRefusal(
  request: NextRequest,
  client: Rpc,
  options: {
    api: boolean;
    policy: SessionCookiePolicy;
    endSession?: () => Promise<unknown>;
  },
): Promise<NextResponse | null> {
  const decision = await readStaffSession(
    client,
    null,
    !isBackgroundRequest(request),
  );
  if (decision.state === "active" || decision.state === "unrestricted")
    return null;
  if (decision.state === "unavailable")
    return NextResponse.json(
      { code: "SESSION_UNAVAILABLE" },
      { status: 503, headers: SESSION_CACHE_HEADERS },
    );
  const response = options.api
    ? NextResponse.json(
        { code: "SESSION_EXPIRED", error: "Sign in again." },
        { status: 401, headers: SESSION_CACHE_HEADERS },
      )
    : NextResponse.redirect(loginLocation(request), {
        status: 307,
        headers: SESSION_CACHE_HEADERS,
      });
  if (!options.api) expiryRedirects.add(response);
  if (options.endSession) {
    const clears = sessionCookieClears(
      options.policy,
      request.cookies.getAll(),
    );
    try {
      await options.endSession();
    } catch {}
    for (const clear of clears)
      response.cookies.set(clear.name, clear.value, clear.options);
  }
  return response;
}
