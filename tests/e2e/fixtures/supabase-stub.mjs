// A canned stand-in for the few Supabase Auth and Data API calls that a
// signed-in page of Mission Control or the missionary workspace makes, for
// the tenant-address suites on a production build (AL-2675).
//
// Why it exists: `next start` runs with NODE_ENV=production, where the E2E
// auth bypass is off by design (packages/auth/e2e-auth.ts), so nobody can sign
// in to a production build without a Supabase project. This stub lets a
// production build run the real-session code path (the proxy's membership
// decision, `getAuthContext`, the chooser) against the fixture people in
// tests/e2e/fixtures/tenant-people.json, with no Supabase stack, hosted
// project or container. It holds no data and verifies no signature: it
// decodes the caller's token and answers from the fixtures. Build and start
// the app with NEXT_PUBLIC_SUPABASE_URL pointing at it.
//
// Web Studio (AL-2675, WP2b slice C) adds what its suite needs: a refresh
// token that names its person (`stub-refresh:<user id>`), so the admin proxy's
// session refresh runs for real; an access token past its expiry is refused,
// as Supabase Auth refuses one; the `tenants` read Payload's strategy makes;
// and two control routes, `POST /__stub/revoke` ({ membershipId }) and
// `POST /__stub/reset`, which change the rows the stub serves the way
// revoking a membership changes the live rows.
//
// The staff session limits (AL-2671, N6) add `public.check_staff_session`,
// which the admin proxy asks on every signed-in request: a state other than
// one the function returns is a 503. The stub answers it from the caller's
// token, as the function reads `auth.uid()` and the `session_id` claim, which
// every access token it issues carries, as Supabase Auth's do. It holds no
// password proof.
//
// The idle limit's tie-off keeps a record per session id, as the function's
// own table does: the first check stands for the sign-in, a check without
// touch writes nothing, only a touch with no organization named renews, and
// an active answer names `idle_ends_at`, `ends_at` and `checked_at`, the
// time it answered. Sixty minutes without
// a touch, or 12 hours after the start, expire it. Those times run on the
// stub's clock, which only `POST /__stub/clock` moves: `{ at }` (an ISO time)
// stops it there, `{ advanceMs }` moves it forward; `/__stub/reset` returns
// it to the real time and forgets every record. Token expiry stays on the
// real time.
//
// What it does not model of the real function and its tables: the 12 hours
// run from the stub's first check, not from the provider session's creation
// (auth.sessions.created_at); there is no provider end (auth.sessions.not_after),
// so `ends_at` is always the start plus 12 hours; signing out, like every
// /auth/v1/ path but `user` and `token`, answers 200 {} and ends no record,
// where the function answers expired once the provider session is gone; and
// `current_user_assignments` returns every membership whatever the session's
// state, where the real function drops the staff organizations of a session
// that is not current; another live role in the same organization keeps that
// organization in the set, its staff row with it.
//
// Usage: node tests/e2e/fixtures/supabase-stub.mjs
//   (port: SUPABASE_STUB_PORT, default 33998; bound to 127.0.0.1)
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";

const PORT = Number(process.env.SUPABASE_STUB_PORT ?? 33_998);

function loadFixtures() {
  return JSON.parse(
    readFileSync(new URL("tenant-people.json", import.meta.url), "utf-8"),
  );
}

const SERVICE_ROLE_KEY = "stub-service-role-key";
const SIGN_IN_WINDOW_MS = 15 * 60_000;
const SIGN_IN_OUTCOMES = new Set(["accepted", "refused", "provider_failed"]);

const IDLE_MS = 60 * 60_000;
const ABSOLUTE_MS = 12 * 60 * 60_000;

const { tenantNames, tenants } = loadFixtures();

const seededWebsites = new Map([
  [
    tenants.demo,
    [
      {
        id: "ffbeafc8-f85f-a2c9-5493-d62f5003e3b8",
        host: "give-hope-demo.localhost",
      },
    ],
  ],
  [
    tenants.second,
    [
      {
        id: "5b53f899-8988-6455-fb3d-bb9fe896184c",
        host: "harbor-light-mission.localhost",
      },
      { id: "fb579386-29aa-f665-03e5-84adfaaff133", host: null },
    ],
  ],
]);

let USERS = new Map();
let STAFF_SESSIONS = new Map();
let stoppedAt = null;
let aheadMs = 0;
const clockNow = () => (stoppedAt ?? Date.now()) + aheadMs;

function reset() {
  STAFF_SESSIONS = new Map();
  stoppedAt = null;
  aheadMs = 0;
  USERS = new Map(
    Object.values(loadFixtures().people).map((person) => [
      person.userId,
      person,
    ]),
  );
}

reset();

function claimsOf(token) {
  try {
    return JSON.parse(
      Buffer.from(token.split(".")[1], "base64url").toString("utf-8"),
    );
  } catch {
    return null;
  }
}

function bearerClaimsOf(req) {
  const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];

  return token ? claimsOf(token) : null;
}

function callerOf(req) {
  const payload = bearerClaimsOf(req);

  if (!payload) {
    return null;
  }

  // An access token past its expiry is refused, as Supabase Auth refuses it.
  if (typeof payload.exp === "number" && payload.exp * 1000 < Date.now()) {
    return null;
  }

  return USERS.get(payload.sub) ?? null;
}

function userOf(person) {
  return {
    id: person.userId,
    aud: "authenticated",
    role: "authenticated",
    email: `${person.userId}@example.test`,
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: {},
    created_at: "2026-11-17T00:00:00.000Z",
  };
}

/** A fresh session for a refresh token that names its person. */
function refreshedSession(refreshToken) {
  const userId = /^stub-refresh:([0-9a-f-]{36})(?::\d+)?$/.exec(
    refreshToken ?? "",
  )?.[1];

  const person = userId ? USERS.get(userId) : null;

  if (!person) {
    return null;
  }

  const expiresAt = Math.floor(Date.now() / 1000) + 6 * 3600;

  const accessToken = [
    ...[
      { alg: "HS256", typ: "JWT" },
      {
        sub: userId,
        exp: expiresAt,
        aud: "authenticated",
        role: "authenticated",
        session_id: randomUUID(),
      },
    ].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")),
    "stub-not-a-real-signature",
  ].join(".");

  return {
    access_token: accessToken,
    token_type: "bearer",
    expires_in: 6 * 3600,
    expires_at: expiresAt,
    refresh_token: `stub-refresh:${userId}:${Date.now()}`,
    user: userOf(person),
  };
}

function slugOf(name) {
  return String(name)
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "");
}

function send(res, status, body) {
  res.writeHead(status, {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "*",
    "access-control-allow-methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS",
    "content-type": "application/json",
  });
  res.end(body === undefined ? "" : JSON.stringify(body));
}

/** A session for a fixture person; the token is not signed, as `callerOf` reads it. */
function sessionFor(person) {
  const expiresAt = Math.floor(Date.now() / 1000) + 6 * 3600;

  const accessToken = [
    ...[
      { alg: "HS256", typ: "JWT" },
      {
        sub: person.userId,
        exp: expiresAt,
        aud: "authenticated",
        role: "authenticated",
        email: `${person.userId}@example.test`,
        session_id: randomUUID(),
      },
    ].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")),
    "stub-not-a-real-signature",
  ].join(".");

  return {
    access_token: accessToken,
    token_type: "bearer",
    expires_in: 6 * 3600,
    expires_at: expiresAt,
    refresh_token: `stub-refresh-${person.userId}`,
    user: {
      id: person.userId,
      aud: "authenticated",
      role: "authenticated",
      email: `${person.userId}@example.test`,
      app_metadata: { provider: "email", providers: ["email"] },
      user_metadata: {},
      created_at: "2026-11-17T00:00:00.000Z",
    },
  };
}

/**
 * `public.check_staff_session(p_tenant_id, p_touch)` for a fixture person, in
 * the function's order: no session id is expired; staff nowhere with no record
 * is unrestricted, or forbidden in a named organization; a record ended, 12
 * hours old or 60 minutes untouched is expired; staff is forbidden in an
 * organization where the person is not staff, and otherwise active.
 */
function staffSessionState(person, sessionId, tenantId, touch) {
  if (typeof sessionId !== "string" || !sessionId) {
    return { state: "expired" };
  }

  const staffIn = person.memberships
    .filter((membership) => membership.role === "staff")
    .map((membership) => membership.tenantId);

  if (!staffIn.length && !STAFF_SESSIONS.has(sessionId)) {
    return { state: tenantId === null ? "unrestricted" : "forbidden" };
  }

  const now = clockNow();
  let record = STAFF_SESSIONS.get(sessionId);

  if (!record) {
    record = { startedAt: now, seenAt: now, endedAt: null };
    STAFF_SESSIONS.set(sessionId, record);
  }

  if (
    record.endedAt !== null ||
    now >= record.startedAt + ABSOLUTE_MS ||
    now >= record.seenAt + IDLE_MS
  ) {
    record.endedAt ??= now;

    return { state: "expired", reason: "time_limit" };
  }

  if (tenantId !== null && !staffIn.includes(tenantId)) {
    return { state: "forbidden" };
  }

  if (touch && tenantId === null && record.seenAt < now) {
    record.seenAt = now;
  }

  return {
    state: "active",
    user_id: person.userId,
    session_id: sessionId,
    proof: null,
    idle_ends_at: new Date(record.seenAt + IDLE_MS).toISOString(),
    ends_at: new Date(record.startedAt + ABSOLUTE_MS).toISOString(),
    checked_at: new Date(now).toISOString(),
  };
}

/** `POST /__stub/clock`: the new time, or null for a body it refuses. */
function moveClock(body) {
  if (typeof body.at === "string") {
    const at = Date.parse(body.at);

    if (!Number.isFinite(at)) {
      return null;
    }

    stoppedAt = at;
    aheadMs = 0;
  } else if (
    typeof body.advanceMs === "number" &&
    Number.isFinite(body.advanceMs) &&
    body.advanceMs >= 0
  ) {
    aheadMs += body.advanceMs;
  } else {
    return null;
  }

  return new Date(clockNow()).toISOString();
}

const isTextWithin = (value, limit) =>
  typeof value === "string" &&
  value.trim() !== "" &&
  value.trim().length <= limit;

const refusedArgument = (message) => ({
  status: 400,
  body: { code: "22023", message },
});

function signInKeyRefusal({ p_account, p_address }) {
  if (!isTextWithin(p_account, 320)) {
    return refusedArgument("sign_in_account_required");
  }

  return isTextWithin(p_address, 100)
    ? null
    : refusedArgument("sign_in_address_required");
}

function reserveSignInAttempt(args) {
  const windowStart =
    Math.floor(clockNow() / SIGN_IN_WINDOW_MS) * SIGN_IN_WINDOW_MS;

  return (
    signInKeyRefusal(args) ?? {
      status: 200,
      body: new Date(windowStart).toISOString().replace(".000Z", "+00:00"),
    }
  );
}

function settleSignInAttempt(args) {
  const refusal = signInKeyRefusal(args);

  if (refusal) {
    return refusal;
  }

  return args.p_window && SIGN_IN_OUTCOMES.has(args.p_outcome)
    ? { status: 204 }
    : refusedArgument("sign_in_settlement_required");
}

function clearSignInAccount({ p_account }) {
  return isTextWithin(p_account, 320)
    ? { status: 204 }
    : refusedArgument("sign_in_account_required");
}

const SIGN_IN_LIMITS = new Map([
  ["/rest/v1/rpc/reserve_sign_in_attempt", reserveSignInAttempt],
  ["/rest/v1/rpc/settle_sign_in_attempt", settleSignInAttempt],
  ["/rest/v1/rpc/clear_sign_in_account", clearSignInAccount],
  ["/rest/v1/rpc/trim_sign_in_windows", () => ({ status: 200, body: 0 })],
]);

function assignmentRows(person) {
  return person.memberships.map((membership) => ({
    id: membership.id,
    user_id: person.userId,
    tenant_id: membership.tenantId,
    role: membership.role,
    staff_role: membership.staffRole,
    is_tenant_admin: membership.isTenantAdmin,
    updated_at: "2026-11-17T00:00:00.000000+00:00",
  }));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === "OPTIONS") {
    return send(res, 204);
  }

  let raw = "";
  req.on("data", (chunk) => (raw += chunk));
  req.on("end", () => {
    const person = callerOf(req);
    const wantsObject = (req.headers.accept ?? "").includes("vnd.pgrst.object");

    if (url.pathname === "/__stub/reset" && req.method === "POST") {
      reset();

      return send(res, 200, { ok: true });
    }

    if (url.pathname === "/__stub/clock" && req.method === "POST") {
      const now = moveClock(raw ? JSON.parse(raw) : {});

      return now === null
        ? send(res, 400, { error: "at (an ISO time) or advanceMs (0 or more)" })
        : send(res, 200, { now });
    }

    if (url.pathname === "/__stub/revoke" && req.method === "POST") {
      const { membershipId } = raw ? JSON.parse(raw) : {};

      for (const [userId, holder] of USERS) {
        USERS.set(userId, {
          ...holder,
          memberships: holder.memberships.filter((m) => m.id !== membershipId),
        });
      }

      return send(res, 200, { ok: true });
    }

    if (url.pathname === "/auth/v1/user") {
      if (!person) {
        return send(res, 401, { message: "invalid token" });
      }

      return send(res, 200, userOf(person));
    }

    if (
      url.pathname === "/auth/v1/token" &&
      url.searchParams.get("grant_type") === "refresh_token"
    ) {
      const session = refreshedSession(
        raw ? JSON.parse(raw).refresh_token : null,
      );

      return session
        ? send(res, 200, session)
        : send(res, 400, {
            error: "invalid_grant",
            error_description: "Invalid Refresh Token: Refresh Token Not Found",
          });
    }

    if (url.pathname === "/auth/v1/token" && req.method === "POST") {
      // The sign-in form (grant_type=password) and the session refresh: a
      // fixture person signs in as `<userId>@example.test` with any password.
      const body = raw ? JSON.parse(raw) : {};
      const grant = url.searchParams.get("grant_type");

      let signingIn = null;

      if (grant === "password") {
        signingIn =
          USERS.get(String(body.email ?? "").replace(/@example\.test$/, "")) ??
          null;
      } else if (grant === "refresh_token") {
        signingIn =
          USERS.get(
            String(body.refresh_token ?? "").replace(/^stub-refresh-/, ""),
          ) ?? null;
      }

      if (!signingIn) {
        return send(res, 400, {
          error: "invalid_grant",
          error_description: "Invalid login credentials",
        });
      }

      return send(res, 200, sessionFor(signingIn));
    }

    if (url.pathname.startsWith("/auth/v1/")) {
      return send(res, 200, {});
    }

    const signInLimit = SIGN_IN_LIMITS.get(url.pathname);

    if (signInLimit) {
      if (req.headers.authorization !== `Bearer ${SERVICE_ROLE_KEY}`) {
        return send(res, person ? 403 : 401, {
          code: "42501",
          message: `permission denied for function ${url.pathname.split("/").pop()}`,
        });
      }

      const { status, body } = signInLimit(raw ? JSON.parse(raw) : {});

      return send(res, status, body);
    }

    if (url.pathname === "/rest/v1/tenants") {
      // What Payload's strategy reads to mirror the organization it acts in.
      const id = /^eq\.(.+)$/.exec(url.searchParams.get("id") ?? "")?.[1];
      const name = id ? tenantNames[id] : undefined;
      const rows = name ? [{ id, name, slug: slugOf(name) }] : [];

      if (wantsObject) {
        return rows.length
          ? send(res, 200, rows[0])
          : send(res, 406, { code: "PGRST116", message: "no rows (stub)" });
      }

      return send(res, 200, rows);
    }

    if (url.pathname === "/rest/v1/profiles" && person) {
      const profile = {
        id: `00000000-0000-4000-9000-${person.userId.slice(-12)}`,
        user_id: person.userId,
        email: `${person.userId}@example.test`,
        first_name: "Fixture",
        last_name: "Person",
        display_name: null,
        avatar_url: process.env.SUPABASE_STUB_AVATAR_URL || null,
      };

      return send(res, 200, wantsObject ? profile : [profile]);
    }

    if (url.pathname === "/rest/v1/rpc/current_user_assignments" && person) {
      return send(res, 200, assignmentRows(person));
    }

    const wantsWebsites =
      url.pathname === "/rest/v1/rpc/web_studio_active_sites";

    if (wantsWebsites || url.pathname === "/rest/v1/rpc/current_tenant_shell") {
      const denied = wantsWebsites ? null : [];

      if (!person) {
        return send(res, 403, {
          code: "42501",
          message: `permission denied for function ${wantsWebsites ? "web_studio_active_sites" : "current_tenant_shell"}`,
        });
      }

      const headerTenant = String(req.headers["x-asym-tenant"] ?? "").trim();

      const headerAssignment = String(
        req.headers["x-asym-assignment"] ?? "",
      ).trim();

      if (!headerTenant) {
        return send(res, 200, denied);
      }

      const matches = person.memberships.filter(
        (m) =>
          m.tenantId === headerTenant &&
          (!headerAssignment || m.id === headerAssignment),
      );

      if (matches.length !== 1) {
        return send(res, 200, denied);
      }

      const selected = matches[0];

      if (selected.role !== "staff") {
        return send(res, 200, denied);
      }

      const sessionState = staffSessionState(
        person,
        bearerClaimsOf(req)?.session_id,
        headerTenant,
        false,
      );

      if (sessionState.state !== "active") {
        return send(res, 200, denied);
      }

      if (wantsWebsites) {
        const body = raw ? JSON.parse(raw) : null;

        return send(
          res,
          200,
          body?.p_tenant_id === headerTenant
            ? (seededWebsites.get(headerTenant) ?? [])
            : null,
        );
      }

      const name = tenantNames[headerTenant];

      if (!name) {
        return send(res, 200, denied);
      }

      return send(res, 200, [{ id: headerTenant, name, slug: slugOf(name) }]);
    }

    if (url.pathname === "/rest/v1/rpc/current_user_organizations" && person) {
      // As the function does: a name only for a tenant the caller holds a row in.
      const tenantIds = [
        ...new Set(person.memberships.map((m) => m.tenantId)),
      ].sort();

      return send(
        res,
        200,
        tenantIds.map((tenant_id) => ({
          tenant_id,
          name: tenantNames[tenant_id],
        })),
      );
    }

    if (url.pathname === "/rest/v1/rpc/current_user_memberships" && person) {
      const target = raw ? JSON.parse(raw).target_tenant : null;

      return send(
        res,
        200,
        assignmentRows(person)
          .filter((row) => row.tenant_id === target)
          .map(({ tenant_id, role, staff_role, is_tenant_admin }) => ({
            tenant_id,
            role,
            staff_role,
            is_active: true,
            is_tenant_admin,
          })),
      );
    }

    if (url.pathname === "/rest/v1/rpc/check_staff_session" && person) {
      const body = raw ? JSON.parse(raw) : {};

      return send(
        res,
        200,
        staffSessionState(
          person,
          bearerClaimsOf(req)?.session_id,
          body.p_tenant_id ?? null,
          body.p_touch ?? true,
        ),
      );
    }

    if (url.pathname === "/rest/v1/rpc/crm_party_facets" && person) {
      return send(res, 200, {
        kinds: [],
        orgTypes: [],
        lifecycleStatuses: [],
        tags: [],
      });
    }

    if (url.pathname === "/rest/v1/rpc/web_studio_publish_hold" && person) {
      return send(res, 200, "clear");
    }

    if (wantsObject) {
      return send(res, 406, { code: "PGRST116", message: "no rows (stub)" });
    }

    return send(res, 200, []);
  });
});

server.listen(PORT, "127.0.0.1", () => {
  const address = server.address();

  const actualPort =
    address && typeof address === "object" ? address.port : PORT;

  console.log(`[supabase-stub] listening on http://127.0.0.1:${actualPort}`);
});
