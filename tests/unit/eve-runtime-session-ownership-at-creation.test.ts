import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import {
  claimEveSessionFromAuthSnapshot,
  EveRouteAuthError,
} from "../../packages/api/src/eve/session-ownership";
import type { EveSessionAuthSnapshot } from "../../packages/api/src/eve/session-ownership";
import { ApiHttpError } from "../../packages/api/src/shared/api-http-error";
import eveChannelDefault from "../../packages/eve-runtime/agent/channels/eve";
import {
  adminEveSessionEvents,
  withAdminSessionCreationClaim,
} from "../../packages/eve-runtime/src/admin-session-auth";
import {
  bindAdminSnapshotClient,
  clearAdminSnapshotClientForTest,
  clearBoundAdminSessionClientsForTest,
} from "../../packages/eve-runtime/src/session-client-registry";
import { createBearerSessionClient } from "../../packages/api/src/shared/request-session-client";
import type { RequestSessionClient } from "../../packages/api/src/shared/request-session-client";
import { isObjectValue } from "../../packages/eve-runtime/src/value-guards";
import type { Database } from "../../packages/database/types/supabase.generated";
import { stubSupabasePublicEnv } from "./helpers/supabase-public-env";

const errorBody = z.object({ error: z.string() });

const TENANT_A = "00000000-0000-4000-8000-00000000000a";
const TENANT_B = "00000000-0000-4000-8000-00000000000b";

const USER_P = "00000000-0000-4000-8000-0000000000a1";
const USER_Q = "00000000-0000-4000-8000-0000000000a2";
const USER_R = "00000000-0000-4000-8000-0000000000a3";

const PROFILE_P = "00000000-0000-4000-8000-0000000001a1";
const PROFILE_Q = "00000000-0000-4000-8000-0000000001a2";
const PROFILE_R = "00000000-0000-4000-8000-0000000001a3";

const ROW_P_ADMIN_A = "00000000-0000-4000-8000-000000000201";
const ROW_P_MEMBER_CARE_A = "00000000-0000-4000-8000-000000000202";
const ROW_Q_ADMIN_A = "00000000-0000-4000-8000-000000000203";
const ROW_R_ADMIN_B = "00000000-0000-4000-8000-000000000204";

const TOKEN_P = "bearer-token-p";
const TOKEN_Q = "bearer-token-q";
const TOKEN_R = "bearer-token-r";

interface StaffAssignmentRow {
  id: string;
  user_id: string;
  tenant_id: string;
  role: "staff";
  staff_role: string;
  is_tenant_admin: boolean;
  updated_at: string;
}

interface OwnershipRow {
  session_id: string;
  tenant_id: string;
  owner_actor_id: string;
  owner_profile_id: string | null;
  identity_mode: "admin" | "service";
  actor_role: string | null;
  initiator_type: string;
  initiator_id: string;
}

const USERS_BY_TOKEN = new Map<
  string,
  {
    userId: string;
    email: string;
    profileId: string;
    rows: StaffAssignmentRow[];
  }
>([
  [
    TOKEN_P,
    {
      userId: USER_P,
      email: "p@example.test",
      profileId: PROFILE_P,
      rows: [
        {
          id: ROW_P_ADMIN_A,
          user_id: USER_P,
          tenant_id: TENANT_A,
          role: "staff",
          staff_role: "development",
          is_tenant_admin: true,
          updated_at: "2026-11-25T00:00:00.000000+00:00",
        },
        {
          id: ROW_P_MEMBER_CARE_A,
          user_id: USER_P,
          tenant_id: TENANT_A,
          role: "staff",
          staff_role: "member_care",
          is_tenant_admin: false,
          updated_at: "2026-11-25T00:00:00.000000+00:00",
        },
      ],
    },
  ],
  [
    TOKEN_Q,
    {
      userId: USER_Q,
      email: "q@example.test",
      profileId: PROFILE_Q,
      rows: [
        {
          id: ROW_Q_ADMIN_A,
          user_id: USER_Q,
          tenant_id: TENANT_A,
          role: "staff",
          staff_role: "development",
          is_tenant_admin: true,
          updated_at: "2026-11-25T00:00:00.000000+00:00",
        },
      ],
    },
  ],
  [
    TOKEN_R,
    {
      userId: USER_R,
      email: "r@example.test",
      profileId: PROFILE_R,
      rows: [
        {
          id: ROW_R_ADMIN_B,
          user_id: USER_R,
          tenant_id: TENANT_B,
          role: "staff",
          staff_role: "development",
          is_tenant_admin: true,
          updated_at: "2026-11-25T00:00:00.000000+00:00",
        },
      ],
    },
  ],
]);

const USERS_BY_ID = new Map(
  [...USERS_BY_TOKEN.values()].map((entry) => [entry.userId, entry]),
);

const adminKey = vi.hoisted(() => {
  const marker = "offline-admin-construction";

  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", marker);

  return marker;
});

interface OwnershipStore {
  rows: Map<string, OwnershipRow>;
  adminClientAvailable: boolean;
  insertError: { code?: string; message: string } | null;
  getAdminClientCalls: number;
  insertCalls: number;
  selectCalls: number;
  operatorLevels: Map<string, "aal1" | "aal2">;
  operatorCheckFailure: "error" | "throw" | null;
  operatorChecks: (string | null)[];
}

const storeState = vi.hoisted((): OwnershipStore => ({
  rows: new Map<string, OwnershipRow>(),
  adminClientAvailable: true,
  insertError: null,
  getAdminClientCalls: 0,
  insertCalls: 0,
  selectCalls: 0,
  operatorLevels: new Map<string, "aal1" | "aal2">(),
  operatorCheckFailure: null,
  operatorChecks: [],
}));

function createFakeAdminClient() {
  return {
    from(table: string) {
      if (table !== "eve_session_ownership") {
        throw new Error(`unexpected admin table ${table}`);
      }

      return {
        async insert(row: OwnershipRow) {
          storeState.insertCalls += 1;

          if (storeState.insertError) {
            return { error: storeState.insertError };
          }

          if (storeState.rows.has(row.session_id)) {
            return {
              error: {
                code: "23505",
                message: "duplicate key value violates unique constraint",
              },
            };
          }

          storeState.rows.set(row.session_id, { ...row });

          return { error: null };
        },
        select(_columns: string) {
          return {
            eq(column: string, value: string) {
              if (column !== "session_id") {
                throw new Error(`unexpected filter column ${column}`);
              }

              return {
                async maybeSingle() {
                  storeState.selectCalls += 1;
                  const found = storeState.rows.get(value);

                  return {
                    data: found ? { ...found } : null,
                    error: null,
                  };
                },
              };
            },
          };
        },
      };
    },
  };
}

function createFakeSupabaseClient(
  _url: string,
  key: string,
  options?: {
    global?: { headers?: Record<string, string> };
    accessToken?: () => Promise<string>;
  },
) {
  if (key === adminKey) {
    storeState.getAdminClientCalls += 1;

    if (!storeState.adminClientAvailable) {
      throw new Error("admin client unavailable");
    }

    return createFakeAdminClient();
  }

  if (
    !storeState.adminClientAvailable &&
    options?.global?.headers?.["x-asym-tenant"]
  ) {
    throw new Error("session client unavailable");
  }

  const authHeader = options?.global?.headers?.Authorization ?? "";

  const clientToken = authHeader.startsWith("Bearer ")
    ? authHeader.slice("Bearer ".length)
    : "";

  let resolvedUserId: string | null =
    USERS_BY_TOKEN.get(clientToken)?.userId ?? null;

  const checkStaffSession = (accessToken: () => Promise<string>) => ({
    abortSignal: async () => ({
      data: {
        state: "active",
        user_id: USERS_BY_TOKEN.get(await accessToken())?.userId,
        session_id: "session",
        proof: null,
      },
      error: null,
    }),
  });

  return {
    auth: {
      async getSession() {
        return { data: { session: null }, error: null };
      },
      async getUser(token?: string) {
        const effectiveToken = token ?? clientToken;
        const entry = USERS_BY_TOKEN.get(effectiveToken);

        if (!entry) {
          resolvedUserId = null;

          return { data: { user: null }, error: null };
        }

        resolvedUserId = entry.userId;

        return {
          data: { user: { id: entry.userId, email: entry.email } },
          error: null,
        };
      },
    },
    from(table: string) {
      if (table !== "profiles") {
        throw new Error(`unexpected table ${table}`);
      }

      return {
        select: () => ({
          eq: (_column: string, userId: string) => ({
            async single() {
              const entry = USERS_BY_ID.get(userId);

              return entry
                ? { data: { id: entry.profileId }, error: null }
                : { data: null, error: { message: "not found" } };
            },
          }),
        }),
      };
    },
    rpc(
      fn?: string,
      args?: Partial<
        Database["public"]["Functions"]["claim_eve_session_ownership_for_session"]["Args"]
      >,
    ) {
      return fn === "check_staff_session" && options?.accessToken
        ? checkStaffSession(options.accessToken)
        : this.answerRpc(fn, args);
    },
    async answerRpc(
      fn?: string,
      args?: Partial<
        Database["public"]["Functions"]["claim_eve_session_ownership_for_session"]["Args"]
      >,
    ) {
      const entry = resolvedUserId
        ? USERS_BY_ID.get(resolvedUserId)
        : undefined;

      if (fn === "platform_operator_session") {
        storeState.operatorChecks.push(entry?.userId ?? null);

        if (storeState.operatorCheckFailure === "throw") {
          throw new Error("the operator list could not be reached");
        }

        if (storeState.operatorCheckFailure === "error") {
          return {
            data: null,
            error: { code: "08006", message: "connection failure" },
          };
        }

        return entry && storeState.operatorLevels.get(entry.userId) === "aal2"
          ? { data: { operator_id: entry.userId }, error: null }
          : {
              data: null,
              error: {
                code: "42501",
                message: "requires a platform operator at aal2",
              },
            };
      }

      if (fn === "claim_eve_session_ownership_for_session") {
        storeState.insertCalls += 1;

        if (storeState.insertError) {
          return { data: null, error: storeState.insertError };
        }

        const sessionId = args?.p_session_id ?? "";
        const tenantId = args?.p_tenant_id ?? "";
        const existing = storeState.rows.get(sessionId);

        if (existing) {
          if (
            !entry ||
            existing.tenant_id !== tenantId ||
            existing.owner_actor_id !== entry.userId
          ) {
            return {
              data: null,
              error: {
                code: "42501",
                message: "eve_session_ownership_mismatch",
              },
            };
          }

          return { data: { ...existing }, error: null };
        }

        if (!entry) {
          return {
            data: null,
            error: {
              code: "42501",
              message: "eve_session_ownership_mismatch",
            },
          };
        }

        const row: OwnershipRow = {
          session_id: sessionId,
          tenant_id: tenantId,
          owner_actor_id: entry.userId,
          owner_profile_id: entry.profileId,
          identity_mode: "admin",
          actor_role: "admin",
          initiator_type: "authenticated_admin",
          initiator_id: entry.userId,
        };

        storeState.rows.set(sessionId, row);

        return { data: { ...row }, error: null };
      }

      if (fn === "assert_eve_session_ownership_for_session") {
        storeState.selectCalls += 1;
        const sessionId = args?.p_session_id ?? "";
        const tenantId = args?.p_tenant_id ?? "";
        const found = storeState.rows.get(sessionId);

        if (
          !found ||
          !entry ||
          found.tenant_id !== tenantId ||
          found.owner_actor_id !== entry.userId
        ) {
          return {
            data: null,
            error: {
              code: "42501",
              message: "eve_session_ownership_mismatch",
            },
          };
        }

        return { data: { ...found }, error: null };
      }

      return { data: entry ? entry.rows : [], error: null };
    },
    schema() {
      throw new Error("authz is not exposed by the Data API");
    },
  };
}

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Keep the caller bearer and tenant headers on the in-memory ownership client so the same-session and cross-tenant cases need no Supabase Auth or PostgREST server.
vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(createFakeSupabaseClient),
  parseCookieHeader: () => [],
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Run the real staff-session and assignment readers against the same token-specific rows and refusal cases without sending fixture tokens to a Supabase project.
vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(createFakeSupabaseClient),
}));

function sessionClientFor(user: "P" | "Q" | "R"): RequestSessionClient {
  const token = { P: TOKEN_P, Q: TOKEN_Q, R: TOKEN_R }[user];

  const client = createBearerSessionClient(
    new Request("https://admin.example.test/eve/v1/session", {
      headers: { authorization: `Bearer ${token}` },
    }),
    null,
  );

  assert.isNotNull(client);

  return client;
}

type ChannelRoute = (typeof eveChannelDefault.routes)[number];

type HttpRoute = Exclude<ChannelRoute, { transport: "websocket" }>;

type RouteArgs = Parameters<HttpRoute["handler"]>[1];

type SendFn = RouteArgs["send"];

type SendOptionsArg = Parameters<SendFn>[1];

type SessionResult = Awaited<ReturnType<SendFn>>;

function getHttpRoute(
  channel: typeof eveChannelDefault,
  method: string,
  routePath: string,
): HttpRoute {
  const matched = channel.routes.find(
    (route): route is HttpRoute =>
      route.transport !== "websocket" &&
      route.method === method &&
      route.path === routePath,
  );

  if (!matched) {
    throw new Error(`missing route ${method} ${routePath}`);
  }

  return matched;
}

function emptyEventStream(): ReadableStream {
  return new ReadableStream({
    start(controller) {
      controller.close();
    },
  });
}

function createFakeArgs(options: {
  params?: Record<string, string>;
  onSend?: (
    input: Parameters<SendFn>[0],
    sendOptions: SendOptionsArg,
  ) => Promise<SessionResult>;
}) {
  const sendCalls: {
    input: Parameters<SendFn>[0];
    options: SendOptionsArg;
  }[] = [];

  const getEventStreamMock = vi.fn(async () => emptyEventStream());

  const cancelSessionMock = vi.fn(async () => ({
    status: "accepted" as const,
  }));

  const makeSession = (
    id: string,
    continuationToken: string,
  ): SessionResult => ({
    id,
    continuationToken,
    cancel: cancelSessionMock,
    getEventStream: getEventStreamMock,
  });

  const send = vi.fn<SendFn>(async (input, sendOptions) => {
    sendCalls.push({ input, options: sendOptions });

    if (options.onSend) {
      return await options.onSend(input, sendOptions);
    }

    return makeSession("session-1", sendOptions.continuationToken);
  });

  const args: RouteArgs = {
    send,
    cancel: vi.fn(async () => ({ status: "accepted" as const })),
    getSession: vi.fn((sessionId: string) =>
      makeSession(sessionId, `eve:${sessionId}`),
    ),
    receive: vi.fn<() => Promise<SessionResult>>(),
    params: options.params ?? {},
    waitUntil: vi.fn<() => void>(),
    requestIp: null,
  };

  return { args, getEventStreamMock, makeSession, send, sendCalls };
}

interface SessionHeaders {
  host: string;
  authorization?: string;
  "x-asym-tenant"?: string;
  "x-asym-assignment"?: string;
}

function bearerHeaders(
  token: string | null,
  scope: { tenant?: string; assignment?: string } = {},
  extra: Record<string, string> = {},
) {
  const headers: SessionHeaders = { host: "admin.example.test" };

  if (token) {
    headers.authorization = `Bearer ${token}`;
  }

  if (scope.tenant) {
    headers["x-asym-tenant"] = scope.tenant;
  }

  if (scope.assignment) {
    headers["x-asym-assignment"] = scope.assignment;
  }

  return { ...headers, ...extra };
}

function createSessionRequest(
  token: string | null,
  scope: { tenant?: string; assignment?: string } = {},
  url = "https://admin.example.test/eve/v1/session",
): Request {
  return new Request(url, {
    method: "POST",
    headers: bearerHeaders(token, scope, {
      "content-type": "application/json",
    }),
    body: JSON.stringify({ message: "Hello Eve" }),
  });
}

function streamRequest(
  sessionId: string,
  token: string | null,
  scope: { tenant?: string; assignment?: string } = {},
): Request {
  return new Request(
    `https://admin.example.test/eve/v1/session/${sessionId}/stream`,
    {
      method: "GET",
      headers: bearerHeaders(token, scope),
    },
  );
}

function followUpRequest(
  sessionId: string,
  token: string | null,
  scope: { tenant?: string; assignment?: string } = {},
  continuationToken = "eve:tok-1",
): Request {
  return new Request(`https://admin.example.test/eve/v1/session/${sessionId}`, {
    method: "POST",
    headers: bearerHeaders(token, scope, {
      "content-type": "application/json",
    }),
    body: JSON.stringify({
      continuationToken,
      message: "Follow-up message",
    }),
  });
}

function cancelRequest(
  sessionId: string,
  token: string | null,
  scope: { tenant?: string; assignment?: string } = {},
): Request {
  return new Request(
    `https://admin.example.test/eve/v1/session/${sessionId}/cancel`,
    {
      method: "POST",
      headers: bearerHeaders(token, scope, {
        "content-type": "application/json",
      }),
      body: JSON.stringify({}),
    },
  );
}

function snapshotFor(user: "P" | "Q" | "R"): EveSessionAuthSnapshot {
  if (user === "P") {
    return {
      authenticator: "asym-supabase-admin",
      principalId: USER_P,
      principalType: "user",
      attributes: {
        identityMode: "admin",
        membershipRoles: ["staff"],
        profileId: PROFILE_P,
        role: "admin",
        tenantAdmin: "true",
        tenantId: TENANT_A,
      },
    };
  }

  if (user === "Q") {
    return {
      authenticator: "asym-supabase-admin",
      principalId: USER_Q,
      principalType: "user",
      attributes: {
        identityMode: "admin",
        membershipRoles: ["staff"],
        profileId: PROFILE_Q,
        role: "admin",
        tenantAdmin: "true",
        tenantId: TENANT_A,
      },
    };
  }

  return {
    authenticator: "asym-supabase-admin",
    principalId: USER_R,
    principalType: "user",
    attributes: {
      identityMode: "admin",
      membershipRoles: ["staff"],
      profileId: PROFILE_R,
      role: "admin",
      tenantAdmin: "true",
      tenantId: TENANT_B,
    },
  };
}

async function invokeTurnStarted(
  sessionId: string,
  current: EveSessionAuthSnapshot | null,
): Promise<void> {
  const turnStarted = adminEveSessionEvents["turn.started"];

  if (!turnStarted) {
    throw new Error("missing turn.started handler");
  }

  const turn = { id: "turn-one", sequence: 1 };

  await turnStarted(
    { turnId: turn.id, sequence: turn.sequence },
    {
      continuationToken: `eve:${sessionId}`,
      setContinuationToken() {
        throw new Error("Ownership must not replace the continuation token");
      },
    },
    {
      session: {
        id: sessionId,
        auth: { current, initiator: null },
        turn,
      },
      getSandbox() {
        throw new Error("Ownership must not open a sandbox");
      },
      getSkill() {
        throw new Error("Ownership must not load a skill");
      },
    },
  );
}

const originalArgv = process.argv;

beforeEach(() => {
  const restorePublicEnv = stubSupabasePublicEnv(
    "https://example.supabase.co",
    "unit-test-public-key",
  );

  vi.stubEnv("OPERATIONS_NAMES", "admin.example.test");
  clearBoundAdminSessionClientsForTest();
  storeState.rows.clear();
  storeState.adminClientAvailable = true;
  storeState.insertError = null;
  storeState.getAdminClientCalls = 0;
  storeState.insertCalls = 0;
  storeState.selectCalls = 0;
  storeState.operatorLevels = new Map([
    [USER_P, "aal2"],
    [USER_Q, "aal2"],
    [USER_R, "aal2"],
  ]);
  storeState.operatorCheckFailure = null;
  storeState.operatorChecks = [];

  return restorePublicEnv;
});

afterEach(() => {
  vi.unstubAllEnvs();
  process.argv = originalArgv;
  vi.clearAllMocks();
  assert.strictEqual(storeState.getAdminClientCalls, 0);
});

describe("Eve session ownership at creation (AL-2796)", () => {
  const createRoute = getHttpRoute(
    eveChannelDefault,
    "POST",
    "/eve/v1/session",
  );

  const continueRoute = getHttpRoute(
    eveChannelDefault,
    "POST",
    "/eve/v1/session/:sessionId",
  );

  const cancelRoute = getHttpRoute(
    eveChannelDefault,
    "POST",
    "/eve/v1/session/:sessionId/cancel",
  );

  const streamRoute = getHttpRoute(
    eveChannelDefault,
    "GET",
    "/eve/v1/session/:sessionId/stream",
  );

  it.each(["0", "1"])(
    "binds human session creation to the operations host with the path switch %s",
    async (mode) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", mode);

      for (const { host, status, checks, sends } of [
        { host: "staff.example.test", status: 403, checks: [], sends: 0 },
        { host: "admin.example.test", status: 202, checks: [USER_P], sends: 1 },
      ]) {
        const req = createSessionRequest(
          TOKEN_P,
          { tenant: TENANT_A, assignment: ROW_P_ADMIN_A },
          `https://${host}/eve/v1/session`,
        );

        req.headers.set("host", host);
        const fake = createFakeArgs({});
        const response = await createRoute.handler(req, fake.args);

        expect(response.status).toBe(status);
        expect(storeState.operatorChecks).toEqual(checks);
        expect(fake.sendCalls).toHaveLength(sends);
      }
    },
  );

  it("Test 1: serves the creator on the stream before turn.started runs, then accepts repeat turn.started idempotently", async () => {
    const createFake = createFakeArgs({});

    const createResponse = await createRoute.handler(
      createSessionRequest(TOKEN_P, {
        tenant: TENANT_A,
        assignment: ROW_P_ADMIN_A,
      }),
      createFake.args,
    );

    expect(createResponse.status).toBe(202);

    const createBody = z
      .object({ ok: z.boolean(), sessionId: z.string() })
      .parse(await createResponse.json());

    expect(createBody.ok).toBe(true);
    expect(createBody.sessionId).toBe("session-1");
    expect(createFake.sendCalls).toHaveLength(1);

    const sendCall = createFake.sendCalls[0];
    assert.isDefined(sendCall);

    const sentAuth = sendCall.options.auth;

    const firstStreamFake = createFakeArgs({
      params: { sessionId: "session-1" },
    });

    const firstStreamResponse = await streamRoute.handler(
      streamRequest("session-1", TOKEN_P, {
        tenant: TENANT_A,
        assignment: ROW_P_ADMIN_A,
      }),
      firstStreamFake.args,
    );

    expect(firstStreamResponse.status).toBe(200);
    expect(firstStreamFake.getEventStreamMock).toHaveBeenCalledOnce();

    await expect(
      invokeTurnStarted("session-1", sentAuth),
    ).resolves.toBeUndefined();

    const secondStreamFake = createFakeArgs({
      params: { sessionId: "session-1" },
    });

    const secondStreamResponse = await streamRoute.handler(
      streamRequest("session-1", TOKEN_P, {
        tenant: TENANT_A,
        assignment: ROW_P_ADMIN_A,
      }),
      secondStreamFake.args,
    );

    expect(secondStreamResponse.status).toBe(200);
    expect(secondStreamFake.getEventStreamMock).toHaveBeenCalledOnce();

    expect(storeState.rows.size).toBe(1);
    expect(storeState.rows.get("session-1")).toMatchObject({
      session_id: "session-1",
      tenant_id: TENANT_A,
      owner_actor_id: USER_P,
      owner_profile_id: PROFILE_P,
      identity_mode: "admin",
    });
  });

  describe("Test 2: nobody else at any moment", () => {
    const unauthorizedCallers = [
      {
        label: "Q (another admin of A)",
        token: TOKEN_Q,
        scope: { tenant: TENANT_A, assignment: ROW_Q_ADMIN_A },
        expectedStatus: 403,
        expectedError: "The current admin does not own this Eve session.",
      },
      {
        label: "R (admin of B)",
        token: TOKEN_R,
        scope: { tenant: TENANT_B, assignment: ROW_R_ADMIN_B },
        expectedStatus: 403,
        expectedError: "The current admin does not own this Eve session.",
      },
      {
        label: "P naming the member-care row in A",
        token: TOKEN_P,
        scope: { tenant: TENANT_A, assignment: ROW_P_MEMBER_CARE_A },
        expectedStatus: 403,
        expectedError: "The current admin does not own this Eve session.",
      },
      {
        label: "P naming Q's row",
        token: TOKEN_P,
        scope: { tenant: TENANT_A, assignment: ROW_Q_ADMIN_A },
        expectedStatus: 401,
        expectedError: "A verified admin session is required.",
      },
      {
        label: "signed-out caller",
        token: null,
        scope: {},
        expectedStatus: 401,
        expectedError: "A verified admin session is required.",
      },
    ] as const;

    async function probeAllUnauthorized() {
      const observations: {
        caller: string;
        route: string;
        status: number;
        error: string;
      }[] = [];

      for (const caller of unauthorizedCallers) {
        const streamFake = createFakeArgs({
          params: { sessionId: "session-1" },
        });

        const streamRes = await streamRoute.handler(
          streamRequest("session-1", caller.token, caller.scope),
          streamFake.args,
        );

        const streamJson = errorBody.parse(await streamRes.json());
        expect(streamFake.getEventStreamMock).not.toHaveBeenCalled();
        expect(streamRes.status, `${caller.label} stream`).toBe(
          caller.expectedStatus,
        );
        expect(streamJson.error, `${caller.label} stream`).toBe(
          caller.expectedError,
        );
        observations.push({
          caller: caller.label,
          route: "stream",
          status: streamRes.status,
          error: streamJson.error,
        });

        const followUpFake = createFakeArgs({
          params: { sessionId: "session-1" },
        });

        const followUpRes = await continueRoute.handler(
          followUpRequest("session-1", caller.token, caller.scope),
          followUpFake.args,
        );

        const followUpJson = errorBody.parse(await followUpRes.json());
        expect(followUpFake.send).not.toHaveBeenCalled();
        expect(followUpRes.status, `${caller.label} follow-up`).toBe(
          caller.expectedStatus,
        );
        expect(followUpJson.error, `${caller.label} follow-up`).toBe(
          caller.expectedError,
        );
        observations.push({
          caller: caller.label,
          route: "follow-up",
          status: followUpRes.status,
          error: followUpJson.error,
        });

        const cancelFake = createFakeArgs({
          params: { sessionId: "session-1" },
        });

        const cancelReq = cancelRequest(
          "session-1",
          caller.token,
          caller.scope,
        );

        const cancelRes = await cancelRoute.handler(cancelReq, cancelFake.args);
        const cancelJson = errorBody.parse(await cancelRes.json());
        expect(cancelReq.bodyUsed).toBe(false);
        expect(cancelRes.status, `${caller.label} cancel`).toBe(
          caller.expectedStatus,
        );
        expect(cancelJson.error, `${caller.label} cancel`).toBe(
          caller.expectedError,
        );
        observations.push({
          caller: caller.label,
          route: "cancel",
          status: cancelRes.status,
          error: cancelJson.error,
        });
      }

      return observations;
    }

    it("refuses every unauthorized caller with identical status and error text at moments (a), (b), and (c)", async () => {
      let momentA: Awaited<ReturnType<typeof probeAllUnauthorized>> = [];

      const createFake = createFakeArgs({
        async onSend(_input, sendOptions) {
          momentA = await probeAllUnauthorized();

          return createFake.makeSession(
            "session-1",
            sendOptions.continuationToken,
          );
        },
      });

      const createResponse = await createRoute.handler(
        createSessionRequest(TOKEN_P, {
          tenant: TENANT_A,
          assignment: ROW_P_ADMIN_A,
        }),
        createFake.args,
      );

      expect(createResponse.status).toBe(202);

      const sendCall1 = createFake.sendCalls[0];
      assert.isDefined(sendCall1);

      const sentAuth = sendCall1.options.auth;

      const momentB = await probeAllUnauthorized();

      await invokeTurnStarted("session-1", sentAuth);
      const momentC = await probeAllUnauthorized();

      expect(momentA).toHaveLength(unauthorizedCallers.length * 3);
      expect(momentB).toEqual(momentA);
      expect(momentC).toEqual(momentA);
    });

    it("keeps P's ownership row intact at moment (b) before turn.started and at moment (c) after turn.started", async () => {
      const createFake = createFakeArgs({});

      const createResponse = await createRoute.handler(
        createSessionRequest(TOKEN_P, {
          tenant: TENANT_A,
          assignment: ROW_P_ADMIN_A,
        }),
        createFake.args,
      );

      expect(createResponse.status).toBe(202);

      const sendCall2 = createFake.sendCalls[0];
      assert.isDefined(sendCall2);

      const sentAuth = sendCall2.options.auth;

      await probeAllUnauthorized();
      expect(storeState.rows.get("session-1")).toMatchObject({
        session_id: "session-1",
        tenant_id: TENANT_A,
        owner_actor_id: USER_P,
        owner_profile_id: PROFILE_P,
      });

      await invokeTurnStarted("session-1", sentAuth);
      await probeAllUnauthorized();
      expect(storeState.rows.get("session-1")).toMatchObject({
        session_id: "session-1",
        tenant_id: TENANT_A,
        owner_actor_id: USER_P,
        owner_profile_id: PROFILE_P,
      });
      expect(storeState.rows.size).toBe(1);
    });
  });

  it("Test 3: refuses a second claim by Q directly and via turn.started, leaving P's row unchanged", async () => {
    const createFake = createFakeArgs({});

    const createResponse = await createRoute.handler(
      createSessionRequest(TOKEN_P, {
        tenant: TENANT_A,
        assignment: ROW_P_ADMIN_A,
      }),
      createFake.args,
    );

    expect(createResponse.status).toBe(202);

    const rowBefore = { ...storeState.rows.get("session-1") };

    const qSnapshot = snapshotFor("Q");
    const qClient = sessionClientFor("Q");
    bindAdminSnapshotClient(qSnapshot, {
      client: qClient,
      tenantId: TENANT_A,
      userId: USER_Q,
    });

    await expect(
      claimEveSessionFromAuthSnapshot({
        auth: qSnapshot,
        sessionClient: qClient,
        sessionId: "session-1",
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiHttpError &&
        error.status === 403 &&
        error.message === "Eve session ownership could not be verified.",
    );

    await expect(invokeTurnStarted("session-1", qSnapshot)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiHttpError &&
        error.status === 403 &&
        error.message === "Eve session ownership could not be verified.",
    );

    expect(storeState.rows.get("session-1")).toEqual(rowBefore);
    expect(storeState.rows.get("session-1")).toMatchObject({
      tenant_id: TENANT_A,
      owner_actor_id: USER_P,
      owner_profile_id: PROFILE_P,
    });
  });

  it("Test 4: succeeds idempotently when turn.started for P wins the race inside send", async () => {
    const createFake = createFakeArgs({
      async onSend(_input, sendOptions) {
        await invokeTurnStarted("session-1", sendOptions.auth);

        return createFake.makeSession(
          "session-1",
          sendOptions.continuationToken,
        );
      },
    });

    const createResponse = await createRoute.handler(
      createSessionRequest(TOKEN_P, {
        tenant: TENANT_A,
        assignment: ROW_P_ADMIN_A,
      }),
      createFake.args,
    );

    expect(createResponse.status).toBe(202);
    expect(storeState.rows.size).toBe(1);
    expect(storeState.rows.get("session-1")).toMatchObject({
      session_id: "session-1",
      tenant_id: TENANT_A,
      owner_actor_id: USER_P,
      owner_profile_id: PROFILE_P,
    });

    const streamFake = createFakeArgs({ params: { sessionId: "session-1" } });

    const streamResponse = await streamRoute.handler(
      streamRequest("session-1", TOKEN_P, {
        tenant: TENANT_A,
        assignment: ROW_P_ADMIN_A,
      }),
      streamFake.args,
    );

    expect(streamResponse.status).toBe(200);
    expect(streamFake.getEventStreamMock).toHaveBeenCalledOnce();
  });

  describe("Test 5: a failed claim on POST /eve/v1/session rejects and returns no id", () => {
    it("(a) rejects on a non-23505 insert error, and a later turn.started for P resolves once the store recovers", async () => {
      storeState.insertError = {
        code: "08006",
        message: "database write failed",
      };
      const createFake = createFakeArgs({});

      await expect(
        createRoute.handler(
          createSessionRequest(TOKEN_P, {
            tenant: TENANT_A,
            assignment: ROW_P_ADMIN_A,
          }),
          createFake.args,
        ),
      ).rejects.toThrow("database write failed");
      expect(storeState.rows.size).toBe(0);

      storeState.insertError = null;

      const sendCall3 = createFake.sendCalls[0];
      assert.isDefined(sendCall3);

      const sentAuth = sendCall3.options.auth;

      await expect(
        invokeTurnStarted("session-1", sentAuth),
      ).resolves.toBeUndefined();
      expect(storeState.rows.get("session-1")).toMatchObject({
        session_id: "session-1",
        tenant_id: TENANT_A,
        owner_actor_id: USER_P,
        owner_profile_id: PROFILE_P,
      });
    });

    it("(b) rejects with EveRouteAuthError status 503 when getAdminClient returns null inside send, and a later turn.started for P resolves once restored (D-18, AL-2910 fix round H6: the operator check needs the caller's own client before send, so the client is now withdrawn inside send, where the claim still finds it missing)", async () => {
      const createFake = createFakeArgs({
        async onSend(_input, sendOptions) {
          storeState.adminClientAvailable = false;
          vi.stubEnv("OPERATIONS_NAMES", "admin.example.test");
          clearBoundAdminSessionClientsForTest();

          if (sendOptions.auth) {
            clearAdminSnapshotClientForTest(sendOptions.auth);
          }

          return createFake.makeSession(
            "session-1",
            sendOptions.continuationToken,
          );
        },
      });

      await expect(
        createRoute.handler(
          createSessionRequest(TOKEN_P, {
            tenant: TENANT_A,
            assignment: ROW_P_ADMIN_A,
          }),
          createFake.args,
        ),
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof EveRouteAuthError &&
          error.status === 503 &&
          error.reason === "service_unavailable",
      );
      expect(storeState.rows.size).toBe(0);

      storeState.adminClientAvailable = true;

      const sendCall4 = createFake.sendCalls[0];
      assert.isDefined(sendCall4);

      const sentAuth = sendCall4.options.auth;

      if (sentAuth) {
        bindAdminSnapshotClient(sentAuth, {
          client: sessionClientFor("P"),
          tenantId: TENANT_A,
          userId: USER_P,
        });
      }

      await expect(
        invokeTurnStarted("session-1", sentAuth),
      ).resolves.toBeUndefined();
      expect(storeState.rows.get("session-1")).toMatchObject({
        session_id: "session-1",
        tenant_id: TENANT_A,
        owner_actor_id: USER_P,
        owner_profile_id: PROFILE_P,
      });
    });

    it("(c) rejects with status 403 when session-1 is already owned by Q and leaves Q's row unchanged", async () => {
      await claimEveSessionFromAuthSnapshot({
        auth: snapshotFor("Q"),
        sessionClient: sessionClientFor("Q"),
        sessionId: "session-1",
      });
      const qRowBefore = { ...storeState.rows.get("session-1") };
      const createFake = createFakeArgs({});

      await expect(
        createRoute.handler(
          createSessionRequest(TOKEN_P, {
            tenant: TENANT_A,
            assignment: ROW_P_ADMIN_A,
          }),
          createFake.args,
        ),
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ApiHttpError &&
          error.status === 403 &&
          error.message === "Eve session ownership could not be verified.",
      );

      expect(storeState.rows.get("session-1")).toEqual(qRowBefore);
    });
  });

  describe("Test 6: the channel is eve's channel plus the wrapper", () => {
    it("Seam A: wraps only create and follow-up handlers, preserves all other handlers and channel properties, and forwards every arg except send", async () => {
      const infoHandler = vi.fn(async () => new Response("info"));

      const createHandler = vi.fn(async (_req: Request, args: RouteArgs) => {
        await args.send("hi", {
          auth: null,
          continuationToken: "eve:tok-a",
        });

        return new Response("created", { status: 202 });
      });

      const continueHandler = vi.fn(async (_req: Request, args: RouteArgs) => {
        await args.send("next", {
          auth: null,
          continuationToken: "eve:tok-a",
        });

        return new Response("continued", { status: 200 });
      });

      const cancelHandler = vi.fn(async () => new Response("cancelled"));
      const streamHandler = vi.fn(async () => new Response("stream"));

      const fakeAdapter = {
        kind: "defineChannel",
        "turn.started": vi.fn(),
      };

      const fakeCors = { origin: ["https://admin.example.test"] };
      const fakeReceive = vi.fn();

      const fakeBase = {
        __kind: "eve:channel" as const,
        adapter: fakeAdapter,
        cors: fakeCors,
        receive: fakeReceive,
        routes: [
          {
            transport: "http" as const,
            method: "GET" as const,
            path: "/eve/v1/info",
            handler: infoHandler,
          },
          {
            transport: "http" as const,
            method: "POST" as const,
            path: "/eve/v1/session",
            handler: createHandler,
          },
          {
            transport: "http" as const,
            method: "POST" as const,
            path: "/eve/v1/session/:sessionId",
            handler: continueHandler,
          },
          {
            transport: "http" as const,
            method: "POST" as const,
            path: "/eve/v1/session/:sessionId/cancel",
            handler: cancelHandler,
          },
          {
            transport: "http" as const,
            method: "GET" as const,
            path: "/eve/v1/session/:sessionId/stream",
            handler: streamHandler,
          },
        ],
      };

      const wrapped = withAdminSessionCreationClaim(fakeBase);

      expect(wrapped.__kind).toBe("eve:channel");

      if (!("adapter" in wrapped)) {
        throw new Error("Missing channel adapter");
      }

      expect(wrapped.adapter).toBe(fakeAdapter);
      expect(wrapped.cors).toBe(fakeCors);
      expect(wrapped.receive).toBe(fakeReceive);

      expect(getHttpRoute(wrapped, "GET", "/eve/v1/info").handler).toBe(
        infoHandler,
      );
      expect(
        getHttpRoute(wrapped, "POST", "/eve/v1/session/:sessionId/cancel")
          .handler,
      ).toBe(cancelHandler);
      expect(
        getHttpRoute(wrapped, "GET", "/eve/v1/session/:sessionId/stream")
          .handler,
      ).toBe(streamHandler);

      const wrappedCreate = getHttpRoute(wrapped, "POST", "/eve/v1/session");

      const wrappedContinue = getHttpRoute(
        wrapped,
        "POST",
        "/eve/v1/session/:sessionId",
      );

      expect(wrappedCreate.handler).not.toBe(createHandler);
      expect(wrappedContinue.handler).not.toBe(continueHandler);

      const createReq = new Request(
        "https://admin.example.test/eve/v1/session",
        {
          method: "POST",
        },
      );

      const createFake = createFakeArgs({ params: {} });
      await wrappedCreate.handler(createReq, createFake.args);

      expect(createHandler).toHaveBeenCalledOnce();
      const firstCall = createHandler.mock.calls[0];
      assert.isDefined(firstCall);
      const [passedCreateReq, passedCreateArgs] = firstCall;
      expect(passedCreateReq).toBe(createReq);
      expect(passedCreateArgs.send).not.toBe(createFake.args.send);
      expect(passedCreateArgs.cancel).toBe(createFake.args.cancel);
      expect(passedCreateArgs.getSession).toBe(createFake.args.getSession);
      expect(passedCreateArgs.receive).toBe(createFake.args.receive);
      expect(passedCreateArgs.params).toBe(createFake.args.params);
      expect(passedCreateArgs.waitUntil).toBe(createFake.args.waitUntil);
      expect(passedCreateArgs.requestIp).toBe(createFake.args.requestIp);
      expect(createFake.send).toHaveBeenCalledOnce();

      const continueReq = new Request(
        "https://admin.example.test/eve/v1/session/session-1",
        { method: "POST" },
      );

      const continueFake = createFakeArgs({
        params: { sessionId: "session-1" },
      });

      await wrappedContinue.handler(continueReq, continueFake.args);

      expect(continueHandler).toHaveBeenCalledOnce();

      const firstCall1 = continueHandler.mock.calls[0];
      assert.isDefined(firstCall1);

      const [passedContinueReq, passedContinueArgs] = firstCall1;

      expect(passedContinueReq).toBe(continueReq);
      expect(passedContinueArgs.send).not.toBe(continueFake.args.send);
      expect(passedContinueArgs.cancel).toBe(continueFake.args.cancel);
      expect(passedContinueArgs.getSession).toBe(continueFake.args.getSession);
      expect(passedContinueArgs.receive).toBe(continueFake.args.receive);
      expect(passedContinueArgs.params).toBe(continueFake.args.params);
      expect(passedContinueArgs.waitUntil).toBe(continueFake.args.waitUntil);
      expect(passedContinueArgs.requestIp).toBe(continueFake.args.requestIp);
      expect(continueFake.send).toHaveBeenCalledOnce();
    });

    it("pin: exported eve channel has expected kind, five routes, and adapter turn.started handler", () => {
      expect(eveChannelDefault.__kind).toBe("eve:channel");
      expect(
        eveChannelDefault.routes.map((route) => [route.method, route.path]),
      ).toEqual([
        ["GET", "/eve/v1/info"],
        ["POST", "/eve/v1/session"],
        ["POST", "/eve/v1/session/:sessionId"],
        ["POST", "/eve/v1/session/:sessionId/cancel"],
        ["GET", "/eve/v1/session/:sessionId/stream"],
      ]);
      expect("adapter" in eveChannelDefault).toBe(true);

      if (!("adapter" in eveChannelDefault)) {
        throw new Error("Missing channel adapter");
      }

      const { adapter } = eveChannelDefault;

      if (!isObjectValue(adapter) || !("turn.started" in adapter)) {
        throw new Error("Missing turn.started adapter");
      }

      expect(adapter["turn.started"]).toBeTypeOf("function");
    });
  });

  it("Test 7: leaves the loopback eval path unchanged with no store call and no ownership row", async () => {
    process.argv = ["node", "eve", "eval"];
    const createFake = createFakeArgs({});

    const response = await createRoute.handler(
      createSessionRequest(null, {}, "http://127.0.0.1:3000/eve/v1/session"),
      createFake.args,
    );

    expect(response.status).toBe(202);
    expect(storeState.getAdminClientCalls).toBe(0);
    expect(storeState.insertCalls).toBe(0);
    expect(storeState.selectCalls).toBe(0);
    expect(storeState.rows.size).toBe(0);
  });

  describe("Test 8: sessions returned by POST /eve/v1/session/:sessionId", () => {
    beforeEach(async () => {
      await claimEveSessionFromAuthSnapshot({
        auth: snapshotFor("P"),
        sessionClient: sessionClientFor("P"),
        sessionId: "session-1",
      });
    });

    it("claims session-2 for P before answering 200 when send returns a different id, serves P, and refuses Q", async () => {
      const followUpFake = createFakeArgs({
        params: { sessionId: "session-1" },
        async onSend(_input, sendOptions) {
          return followUpFake.makeSession(
            "session-2",
            sendOptions.continuationToken,
          );
        },
      });

      const response = await continueRoute.handler(
        followUpRequest("session-1", TOKEN_P, {
          tenant: TENANT_A,
          assignment: ROW_P_ADMIN_A,
        }),
        followUpFake.args,
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        ok: true,
        sessionId: "session-2",
      });
      expect(storeState.rows.get("session-2")).toMatchObject({
        session_id: "session-2",
        tenant_id: TENANT_A,
        owner_actor_id: USER_P,
        owner_profile_id: PROFILE_P,
      });

      const pStreamFake = createFakeArgs({
        params: { sessionId: "session-2" },
      });

      const pStreamRes = await streamRoute.handler(
        streamRequest("session-2", TOKEN_P, {
          tenant: TENANT_A,
          assignment: ROW_P_ADMIN_A,
        }),
        pStreamFake.args,
      );

      expect(pStreamRes.status).toBe(200);
      expect(pStreamFake.getEventStreamMock).toHaveBeenCalledOnce();

      const qStreamFake = createFakeArgs({
        params: { sessionId: "session-2" },
      });

      const qStreamRes = await streamRoute.handler(
        streamRequest("session-2", TOKEN_Q, {
          tenant: TENANT_A,
          assignment: ROW_Q_ADMIN_A,
        }),
        qStreamFake.args,
      );

      const qStreamJson = errorBody.parse(await qStreamRes.json());
      expect(qStreamRes.status).toBe(403);
      expect(qStreamJson.error).toBe(
        "The current admin does not own this Eve session.",
      );
      expect(qStreamFake.getEventStreamMock).not.toHaveBeenCalled();
    });

    it("rejects when send returns session-3 owned by R and leaves R's row unchanged", async () => {
      await claimEveSessionFromAuthSnapshot({
        auth: snapshotFor("R"),
        sessionClient: sessionClientFor("R"),
        sessionId: "session-3",
      });
      const rRowBefore = { ...storeState.rows.get("session-3") };

      const followUpFake = createFakeArgs({
        params: { sessionId: "session-1" },
        async onSend(_input, sendOptions) {
          return followUpFake.makeSession(
            "session-3",
            sendOptions.continuationToken,
          );
        },
      });

      await expect(
        continueRoute.handler(
          followUpRequest("session-1", TOKEN_P, {
            tenant: TENANT_A,
            assignment: ROW_P_ADMIN_A,
          }),
          followUpFake.args,
        ),
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ApiHttpError &&
          error.status === 403 &&
          error.message === "Eve session ownership could not be verified.",
      );
      expect(storeState.rows.get("session-3")).toEqual(rRowBefore);
    });

    it("rejects and writes no row when send returns session-2 and the insert fails", async () => {
      const followUpFake = createFakeArgs({
        params: { sessionId: "session-1" },
        async onSend(_input, sendOptions) {
          storeState.insertError = {
            code: "08006",
            message: "follow-up insert failed",
          };

          return followUpFake.makeSession(
            "session-2",
            sendOptions.continuationToken,
          );
        },
      });

      await expect(
        continueRoute.handler(
          followUpRequest("session-1", TOKEN_P, {
            tenant: TENANT_A,
            assignment: ROW_P_ADMIN_A,
          }),
          followUpFake.args,
        ),
      ).rejects.toThrow("follow-up insert failed");
      expect(storeState.rows.has("session-2")).toBe(false);
    });

    it("rejects with EveRouteAuthError status 503 and writes no row when send returns session-2 and getAdminClient returns null", async () => {
      const followUpFake = createFakeArgs({
        params: { sessionId: "session-1" },
        async onSend(_input, sendOptions) {
          storeState.adminClientAvailable = false;
          vi.stubEnv("OPERATIONS_NAMES", "admin.example.test");
          clearBoundAdminSessionClientsForTest();

          if (sendOptions.auth) {
            clearAdminSnapshotClientForTest(sendOptions.auth);
          }

          return followUpFake.makeSession(
            "session-2",
            sendOptions.continuationToken,
          );
        },
      });

      await expect(
        continueRoute.handler(
          followUpRequest("session-1", TOKEN_P, {
            tenant: TENANT_A,
            assignment: ROW_P_ADMIN_A,
          }),
          followUpFake.args,
        ),
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof EveRouteAuthError &&
          error.status === 503 &&
          error.reason === "service_unavailable",
      );
      expect(storeState.rows.has("session-2")).toBe(false);
    });

    it("pin: attempts no claim when send returns the same session-1 id", async () => {
      const insertsBefore = storeState.insertCalls;

      const followUpFake = createFakeArgs({
        params: { sessionId: "session-1" },
        async onSend(_input, sendOptions) {
          return followUpFake.makeSession(
            "session-1",
            sendOptions.continuationToken,
          );
        },
      });

      const response = await continueRoute.handler(
        followUpRequest("session-1", TOKEN_P, {
          tenant: TENANT_A,
          assignment: ROW_P_ADMIN_A,
        }),
        followUpFake.args,
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        ok: true,
        sessionId: "session-1",
      });
      expect(storeState.insertCalls).toBe(insertsBefore);
    });
  });
});

describe("AL-2910 fix round H6: every Eve channel route is a verified AAL2 platform operator's", () => {
  const P_ADMIN = { tenant: TENANT_A, assignment: ROW_P_ADMIN_A };

  const NOT_AN_OPERATOR =
    "Eve requires a platform operator whose session passed a second factor.";

  const UNAVAILABLE = "Eve session authorization is unavailable.";

  const continuationToken: unknown = expect.any(String);
  const eventStream: unknown = expect.any(ReadableStream);

  const probes = [
    {
      method: "GET",
      path: "/eve/v1/info",
      params: {},
      request: () =>
        new Request("https://admin.example.test/eve/v1/info", {
          method: "GET",
          headers: bearerHeaders(TOKEN_P, P_ADMIN),
        }),
      admitted: { status: 200, body: { ok: true, agent: "info" } },
    },
    {
      method: "POST",
      path: "/eve/v1/session",
      params: {},
      request: () => createSessionRequest(TOKEN_P, P_ADMIN),
      admitted: {
        status: 202,
        body: {
          ok: true,
          sessionId: "session-1",
          continuationToken,
        },
      },
    },
    {
      method: "POST",
      path: "/eve/v1/session/:sessionId",
      params: { sessionId: "session-1" },
      request: () => followUpRequest("session-1", TOKEN_P, P_ADMIN),
      admitted: { status: 200, body: { ok: true, sessionId: "session-1" } },
    },
    {
      method: "POST",
      path: "/eve/v1/session/:sessionId/cancel",
      params: { sessionId: "session-1" },
      request: () => cancelRequest("session-1", TOKEN_P, P_ADMIN),
      admitted: {
        status: 202,
        body: { ok: true, sessionId: "session-1", status: "accepted" },
      },
    },
    {
      method: "GET",
      path: "/eve/v1/session/:sessionId/stream",
      params: { sessionId: "session-1" },
      request: () => streamRequest("session-1", TOKEN_P, P_ADMIN),
      admitted: { status: 200, body: null },
    },
  ] as const;

  const CASES = probes.map(
    (probe) => [`${probe.method} ${probe.path}`, probe] as const,
  );

  function probeArgs(probe: (typeof probes)[number]) {
    const fake = createFakeArgs({ params: { ...probe.params } });

    const info = vi.fn(async () =>
      Response.json({ ok: true, agent: "info" }, { status: 200 }),
    );

    const cancelTurn = vi.fn(async () => ({ status: "accepted" as const }));

    const args = Object.assign(fake.args, {
      __eveAgentInfoRouteResponse: info,
      __eveRouteAgent: { cancelTurn },
    });

    const reached = () =>
      info.mock.calls.length +
      cancelTurn.mock.calls.length +
      vi.mocked(fake.send).mock.calls.length +
      vi.mocked(fake.args.getSession).mock.calls.length +
      fake.getEventStreamMock.mock.calls.length;

    return { args, reached };
  }

  async function run(probe: (typeof probes)[number]) {
    const { args, reached } = probeArgs(probe);
    const route = getHttpRoute(eveChannelDefault, probe.method, probe.path);
    const response = await route.handler(probe.request(), args);

    return { response, reached };
  }

  async function errorOf(response: Response) {
    return errorBody.parse(await response.json()).error;
  }

  beforeEach(() => {
    storeState.rows.set("session-1", {
      session_id: "session-1",
      tenant_id: TENANT_A,
      owner_actor_id: USER_P,
      owner_profile_id: PROFILE_P,
      identity_mode: "admin",
      actor_role: "admin",
      initiator_type: "authenticated_admin",
      initiator_id: USER_P,
    });
  });

  function expectNothingCreatedOrRead(reached: () => number) {
    expect(reached()).toBe(0);
    expect(storeState.insertCalls).toBe(0);
    expect(storeState.selectCalls).toBe(0);
    expect([...storeState.rows.keys()]).toEqual(["session-1"]);
  }

  it("probes every route the channel mounts", () => {
    expect(CASES.map(([name]) => name)).toEqual(
      eveChannelDefault.routes.map((route) => `${route.method} ${route.path}`),
    );
  });

  it.each(CASES)(
    "%s refuses a tenant administrator who is not a platform operator with 403, before any session is created or read",
    async (_name, probe) => {
      storeState.operatorLevels.delete(USER_P);
      const { response, reached } = await run(probe);
      expect(response.status).toBe(403);
      await expect(errorOf(response)).resolves.toBe(NOT_AN_OPERATOR);
      expect(storeState.operatorChecks).toEqual([USER_P]);
      expectNothingCreatedOrRead(reached);
    },
  );

  it.each(CASES)(
    "%s refuses a platform operator whose session has not passed a second factor with 403",
    async (_name, probe) => {
      storeState.operatorLevels.set(USER_P, "aal1");
      const { response, reached } = await run(probe);
      expect(response.status).toBe(403);
      await expect(errorOf(response)).resolves.toBe(NOT_AN_OPERATOR);
      expectNothingCreatedOrRead(reached);
    },
  );

  it.each(CASES)(
    "%s refuses when the operator check answers an error",
    async (_name, probe) => {
      storeState.operatorCheckFailure = "error";
      const { response, reached } = await run(probe);
      expect(response.status).toBe(403);
      await expect(errorOf(response)).resolves.toBe(UNAVAILABLE);
      expect(storeState.operatorChecks).toEqual([USER_P]);
      expectNothingCreatedOrRead(reached);
    },
  );

  it.each(CASES)(
    "%s refuses when the operator check cannot be reached",
    async (_name, probe) => {
      storeState.operatorCheckFailure = "throw";
      const { response, reached } = await run(probe);
      expect(response.status).toBe(403);
      await expect(errorOf(response)).resolves.toBe(UNAVAILABLE);
      expectNothingCreatedOrRead(reached);
    },
  );

  it.each(CASES)(
    "%s refuses when the caller's own client cannot be built for the operator check",
    async (_name, probe) => {
      storeState.adminClientAvailable = false;
      const { response, reached } = await run(probe);
      expect(response.status).toBe(403);
      await expect(errorOf(response)).resolves.toBe(UNAVAILABLE);
      expect(storeState.operatorChecks).toEqual([]);
      expectNothingCreatedOrRead(reached);
    },
  );

  it.each(CASES)(
    "%s admits a verified AAL2 platform operator, and the route's own handler answers",
    async (_name, probe) => {
      const { response, reached } = await run(probe);
      expect(storeState.operatorChecks).toEqual([USER_P]);
      expect(response.status).toBe(probe.admitted.status);

      const body: unknown =
        probe.admitted.body === null ? response.body : await response.json();

      const expected: unknown = probe.admitted.body ?? eventStream;

      expect(body).toEqual(expected);

      expect(reached()).toBeGreaterThan(0);
    },
  );

  it("leaves the loopback eval path without an operator check", async () => {
    process.argv = ["node", "eve", "eval"];
    const createFake = createFakeArgs({});

    const response = await getHttpRoute(
      eveChannelDefault,
      "POST",
      "/eve/v1/session",
    ).handler(
      createSessionRequest(null, {}, "http://127.0.0.1:3000/eve/v1/session"),
      createFake.args,
    );

    expect(response.status).toBe(202);
    expect(storeState.operatorChecks).toEqual([]);
  });
});
