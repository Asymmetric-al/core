import {
  STAFF_ACTIVITY_HEADER,
  STAFF_ACTIVITY_PATH,
  staffDeadlinesOf,
} from "@asym/database/session-activity";
import type { StaffDeadlines } from "@asym/database/session-activity";
import {
  isLoopbackHost,
  SESSION_CACHE_HEADERS,
  sessionCookieClears,
} from "@asym/database/session-cookie";
import type { SessionCookiePolicy } from "@asym/database/session-cookie";
import { sessionEndCookies } from "@asym/database/session-end";
import type { SessionEndReason } from "@asym/database/session-end";
import { rpcArgs } from "@asym/database/types";
import type { Database } from "@asym/database/types";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { isCoreName } from "./core-names";
import { safeNextParam } from "./demo-login";
import { isObjectValue, isText } from "./guards";
import { requestOrigin } from "./request-headers";

interface Rpc {
  rpc: (
    name: "check_staff_session",
    args: { p_tenant_id: string | null; p_touch?: boolean },
  ) => PromiseLike<{ data: unknown; error: unknown }>;
}

type StaffSessionClient = SupabaseClient<Database> | Rpc;

export type ActiveStaffSession = {
  state: "active";
  userId: string;
  sessionId: string;
  proof: string | null;
  deadlines: StaffDeadlines | null;
};

export type StaffSessionState =
  | { state: "expired" | "forbidden" | "unrestricted" | "unavailable" }
  | ActiveStaffSession;

export function isActivitySignal(request: Request, pathname: string): boolean {
  if (request.method !== "POST" || pathname !== STAFF_ACTIVITY_PATH) {
    return false;
  }

  const { headers } = request;

  if (headers.get(STAFF_ACTIVITY_HEADER) !== "1") {
    return false;
  }

  const expected = requestOrigin(request);

  if (!expected) {
    return false;
  }

  const origin = headers.get("origin");
  const site = headers.get("sec-fetch-site");

  if (site !== null) {
    return site === "same-origin" && (origin === null || origin === expected);
  }

  return origin === expected;
}

export async function readStaffSession(
  client: StaffSessionClient,
  tenantId: string | null,
  touch = false,
): Promise<StaffSessionState> {
  try {
    const { data, error } = await ("from" in client
      ? client.rpc(
          "check_staff_session",
          rpcArgs("check_staff_session", {
            p_tenant_id: tenantId,
            p_touch: touch,
          }),
        )
      : client.rpc("check_staff_session", {
          p_tenant_id: tenantId,
          p_touch: touch,
        }));

    if (Boolean(error) || !isObjectValue(data) || !("state" in data)) {
      return { state: "unavailable" };
    }

    if (
      data.state === "expired" ||
      data.state === "forbidden" ||
      data.state === "unrestricted"
    ) {
      return { state: data.state };
    }

    if (
      data.state === "active" &&
      "user_id" in data &&
      isText(data.user_id) &&
      "session_id" in data &&
      isText(data.session_id)
    ) {
      const proof = "proof" in data ? data.proof : null;

      return {
        state: "active",
        userId: data.user_id,
        sessionId: data.session_id,
        proof: isText(proof) ? proof : null,
        deadlines: staffDeadlinesOf({
          idleEndsAt: "idle_ends_at" in data ? data.idle_ends_at : null,
          endsAt: "ends_at" in data ? data.ends_at : null,
          checkedAt: "checked_at" in data ? data.checked_at : null,
        }),
      };
    }
  } catch {
    return { state: "unavailable" };
  }

  return { state: "unavailable" };
}

export function isCoreSessionHost(host: string): boolean {
  return isCoreName(host, process.env);
}

const expiryRedirects = new WeakSet<Response>();

export function isStaffExpiryRedirect(response: Response): boolean {
  return expiryRedirects.has(response);
}

const LOGIN_AFTER_EXPIRY = `/login?reason=${"expired" satisfies SessionEndReason}`;

function loginLocation({ headers, nextUrl }: NextRequest): URL {
  const host = headers.get("host") ?? nextUrl.host;

  if (!isCoreSessionHost(host)) {
    return new URL(LOGIN_AFTER_EXPIRY, "https://admin.asymmetric.al");
  }

  const scheme = isLoopbackHost(host) ? nextUrl.protocol : "https:";

  const location = new URL(
    `${nextUrl.basePath || ""}${LOGIN_AFTER_EXPIRY}`,
    `${scheme}//${host}`,
  );

  const next =
    safeNextParam(`${nextUrl.pathname}${nextUrl.search}`) ??
    safeNextParam(nextUrl.searchParams.get("next"));

  if (next) {
    location.searchParams.set("next", next);
  }

  return location;
}

export function sessionUnavailable(): NextResponse {
  return NextResponse.json(
    { code: "SESSION_UNAVAILABLE" },
    { status: 503, headers: SESSION_CACHE_HEADERS },
  );
}

async function endedQuietly(
  endSession: () => Promise<{ error: unknown }>,
): Promise<boolean> {
  try {
    await endSession();

    return true;
  } catch {
    return false;
  }
}

export async function endRefusedSession(
  response: NextResponse,
  {
    policy,
    carried,
    endSession,
  }: {
    policy: SessionCookiePolicy;
    carried: readonly { name: string; value: string }[];
    endSession: () => Promise<{ error: unknown }>;
  },
): Promise<NextResponse> {
  const writes = [
    ...(await sessionEndCookies(policy, "expired", carried)),
    ...sessionCookieClears(policy, carried),
  ];

  await endedQuietly(endSession);

  for (const write of writes) {
    response.cookies.set(write.name, write.value, write.options);
  }

  return response;
}

export async function staffSessionRefusal(
  request: NextRequest,
  client: StaffSessionClient,
  options: {
    api: boolean;
    policy: SessionCookiePolicy;
    touch: boolean;
    endSession?: () => Promise<{ error: unknown }>;
    onActive?: (session: ActiveStaffSession) => void;
  },
): Promise<NextResponse | null> {
  const decision = await readStaffSession(client, null, options.touch);

  if (decision.state === "active") {
    options.onActive?.(decision);
  }

  if (decision.state === "active" || decision.state === "unrestricted") {
    return null;
  }

  if (decision.state === "unavailable") {
    return sessionUnavailable();
  }

  const response = options.api
    ? NextResponse.json(
        { code: "SESSION_EXPIRED", error: "Sign in again." },
        { status: 401, headers: SESSION_CACHE_HEADERS },
      )
    : NextResponse.redirect(loginLocation(request), {
        status: 307,
        headers: SESSION_CACHE_HEADERS,
      });

  if (!options.api) {
    expiryRedirects.add(response);
  }

  return options.endSession
    ? await endRefusedSession(response, {
        policy: options.policy,
        carried: request.cookies.getAll(),
        endSession: options.endSession,
      })
    : response;
}
