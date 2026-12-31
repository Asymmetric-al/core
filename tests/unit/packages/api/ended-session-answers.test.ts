import "next/dist/server/node-environment-baseline";
import { appendMutableCookies } from "next/dist/server/web/spec-extension/adapters/request-cookies";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { NextRequest } from "next/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import { getAuthContext, scopeRefusedHeaders } from "@asym/auth/context";
import { createAuthMiddleware } from "@asym/auth/middleware";

import { createAuthRequests } from "../../auth/next-auth-request";
import { POST as reportActivity } from "../../../../packages/api/src/auth/activity";
import { GET as readAssignment } from "../../../../packages/api/src/auth/assignment";
import { GET as readRecord } from "../../../../packages/api/src/admin/crm/detail";
import {
  GET as readNotes,
  POST as saveNote,
} from "../../../../packages/api/src/admin/crm/notes";
import { GET as readMemberCare } from "../../../../packages/api/src/admin/member-care/dashboard";
import { withSupportHubAccess } from "../../../../packages/api/src/admin/support-hub/route-helpers";
import { listSupportLabels } from "../../../../packages/api/src/admin/support-hub/reads/registry";
import { GET as readLabels } from "../../../../apps/admin/app/api/admin/support/labels/route";
import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";

const ORIGIN = "https://ended-fixture.supabase.co";
const TENANT = "00000000-0000-0000-0000-000000000001";
const OTHER_TENANT = "00000000-0000-0000-0000-000000000002";
const CARE_ROW = "00000000-0000-4000-8000-000000000101";
const FINANCE_ROW = "00000000-0000-4000-8000-000000000102";
const OTHER_TENANT_ROW = "00000000-0000-4000-8000-000000000201";
const DONOR_ROW = "00000000-0000-4000-8000-000000000301";
const PERSON = "00000000-0000-4000-8000-0000000000a1";
const COLLEAGUE = "00000000-0000-4000-8000-0000000000b2";
const MARKER = /^__Host-asym-session-end=expired\.[\w-]+\.\d+;/;

type Role = "donor" | "missionary" | "staff";

const part = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

const tokenOf = (sessionId: string) =>
  [part({ alg: "HS256" }), part({ session_id: sessionId }), "c2ln"].join(".");

const TOKEN = tokenOf("ended-fixture-session");
const BEARER = tokenOf("ended-fixture-bearer");

function row(id: string, tenantId: string, role: Role = "staff") {
  return {
    id,
    user_id: PERSON,
    tenant_id: tenantId,
    role,
    staff_role: role === "staff" ? "member_care" : null,
    is_tenant_admin: false,
    updated_at: "2026-12-01T00:00:00+00:00",
  };
}

const ACTIVE = {
  state: "active",
  user_id: PERSON,
  session_id: "00000000-0000-4000-8000-0000000000f1",
};

const LIMIT_REACHED = { state: "expired", reason: "time_limit" };

const PAGE_HEADERS = {
  host: "admin.asymmetric.al",
  "x-asym-role-class": "staff",
  "x-asym-tenant": TENANT,
  "x-asym-assignment": CARE_ROW,
};

const database = {
  person: PERSON,
  rows: [] as ReturnType<typeof row>[],
  staffSession: LIMIT_REACHED as Record<string, string> | null,
  read: null as (() => Response) | null,
};

const checkSchema = z.strictObject({
  p_tenant_id: z.null(),
  p_touch: z.literal(false),
});

const asked: string[] = [];
const requests = createAuthRequests();

async function answer(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);
  const { pathname } = new URL(request.url);
  asked.push(pathname);

  switch (pathname) {
    case "/auth/v1/user": {
      return Response.json({ id: database.person, email: "care@example.test" });
    }

    case "/rest/v1/profiles": {
      return Response.json({ id: database.person });
    }

    case "/rest/v1/rpc/current_user_assignments": {
      return Response.json(
        database.rows.map((r) => ({ ...r, user_id: database.person })),
      );
    }

    case "/rest/v1/rpc/check_staff_session": {
      checkSchema.parse(await request.json());

      return database.staffSession
        ? Response.json(database.staffSession)
        : Response.json({ message: "down" }, { status: 500 });
    }

    case "/auth/v1/logout": {
      return new Response(null, { status: 204 });
    }

    case "/rest/v1/rpc/staff_donor_activities":
    case "/rest/v1/donors":
    case "/rest/v1/rpc/crm_duplicate_pairs": {
      return Response.json([]);
    }

    case "/rest/v1/rpc/staff_crm_person_record":
    case "/rest/v1/support_labels": {
      assert(database.read);

      return database.read();
    }

    default: {
      throw new Error(`Unexpected request: ${pathname}`);
    }
  }
}

function sessionCookie(token = TOKEN) {
  const session = {
    access_token: token,
    refresh_token: "fixture-refresh",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: database.person },
  };

  return `__Host-sb-ended-fixture-auth-token=base64-${part(session)}`;
}

type Route = (request: NextRequest) => Promise<Response>;

function ask(
  route: Route,
  headers: Record<string, string> = {},
  path = "/api/admin/read",
) {
  const request = new NextRequest(`https://admin.asymmetric.al${path}`, {
    headers: { ...PAGE_HEADERS, cookie: sessionCookie(), ...headers },
  });

  return requests.inRequest(request, async () => {
    const response = await route(request);
    const store = workUnitAsyncStorage.getStore();
    assert(store?.type === "request");
    const sent = new Headers(response.headers);
    appendMutableCookies(sent, store.mutableCookies);

    return new Response(response.body, {
      status: response.status,
      headers: sent,
    });
  });
}

const supportHub: Route = (request) =>
  withSupportHubAccess(request, async () => {
    throw new Error("the Support Hub admitted the request");
  });

const ROUTES: [string, Route][] = [
  ["the assignment read", readAssignment],
  ["a CRM read", readNotes],
  ["Member Care's dashboard", readMemberCare],
  ["the Support Hub's gate", supportHub],
];

async function toldBy(response: Response) {
  const body = z.object({ code: z.string().optional() });

  return {
    status: response.status,
    refused: response.headers.get("x-asym-scope-refused"),
    code: body.parse(await response.json()).code,
    cookies: response.headers.getSetCookie(),
  };
}

const scopeRefused = (reason: string) => ({
  status: 401,
  refused: reason,
  code: undefined,
  cookies: [],
});

beforeEach(() => {
  database.person = PERSON;
  database.rows = [];
  database.staffSession = LIMIT_REACHED;
  database.read = null;
  asked.length = 0;
  vi.stubGlobal("fetch", answer);

  return stubSupabasePublicEnv(ORIGIN, "fixture-anon-key");
});

afterEach(async () => {
  await requests.settle();
  vi.unstubAllGlobals();
});

describe.each(ROUTES)(
  "%s, refused after the proxy let it in",
  (_name, route) => {
    it.each([
      ["no row is left to see", []],
      [
        "the person's gifts to another organization are still visible",
        [row(DONOR_ROW, OTHER_TENANT, "donor")],
      ],
    ])("names the staff session that ended, when %s", async (_label, rows) => {
      database.rows = rows;

      const response = await ask(route);

      expect(response.status).toBe(401);
      expect(response.headers.has("x-asym-scope-refused")).toBe(false);
      expect(response.headers.getSetCookie()).toEqual([
        expect.stringMatching(MARKER),
      ]);
      expect(response.headers.get("cache-control")).toContain("no-store");
      await expect(response.json()).resolves.toMatchObject({
        code: "SESSION_EXPIRED",
        error: "Sign in again.",
      });
      expect(asked).not.toContain("/auth/v1/logout");
    });

    it.each([
      [
        "the role changed, which ends the row and starts another",
        ACTIVE,
        [row(FINANCE_ROW, TENANT)],
        "not_owned_or_inactive",
      ],
      [
        "the page names another organization than its assignment",
        ACTIVE,
        [row(CARE_ROW, OTHER_TENANT)],
        "tenant_mismatch",
      ],
      [
        "the membership was removed, with one left in another organization",
        ACTIVE,
        [row(OTHER_TENANT_ROW, OTHER_TENANT)],
        "not_owned_or_inactive",
      ],
      [
        "the last staff membership was removed",
        { state: "unrestricted" },
        [],
        "not_owned_or_inactive",
      ],
    ])(
      "keeps the scope refused when %s",
      async (_label, state, rows, reason) => {
        database.staffSession = state;
        database.rows = rows;

        await expect(toldBy(await ask(route))).resolves.toEqual(
          scopeRefused(reason),
        );
      },
    );

    it("keeps the scope refused when another person is signed in", async () => {
      database.person = COLLEAGUE;
      database.staffSession = { ...ACTIVE, user_id: COLLEAGUE };
      database.rows = [row(FINANCE_ROW, TENANT)];

      await expect(toldBy(await ask(route))).resolves.toEqual(
        scopeRefused("not_owned_or_inactive"),
      );
    });
  },
);

const gate = createAuthMiddleware({
  roleClass: "staff",
  tenantAddress: true,
  protectedRoutePrefixes: ["/"],
  authRoutes: ["/login"],
  webStudio: { readCookie: async () => ({ kind: "absent" }) },
});

const throughTheProxy = (path: string) =>
  gate(
    new NextRequest(`https://admin.asymmetric.al${path}`, {
      headers: { ...PAGE_HEADERS, cookie: sessionCookie() },
    }),
  );

function refusedByTheRoute(path: string, route: Route) {
  return async (ended: Record<string, string>) => {
    database.staffSession = ACTIVE;
    const admitted = await throughTheProxy(path);
    expect(admitted.headers.get("x-middleware-next")).toBe("1");
    database.staffSession = ended;

    return await ask(route);
  };
}

describe.each([
  [
    "the activity report",
    refusedByTheRoute("/api/auth/activity", reportActivity),
  ],
  ["the assignment read", refusedByTheRoute("/api/assignment", readAssignment)],
  ["a CRM read", refusedByTheRoute("/api/admin/crm/notes", readNotes)],
  [
    "the proxy, once the provider has confirmed the session",
    async (ended: Record<string, string>) => {
      database.staffSession = ended;

      return await throughTheProxy("/api/admin/crm/notes");
    },
  ],
])(
  "%s, when the staff session ends just before its own check (AL-2671, FR-193)",
  (_name, refusedAfter) => {
    const markersIn = (response: Response) =>
      response.headers
        .getSetCookie()
        .filter((line) => line.includes("asym-session-end="));

    it("keeps what was typed when Core's own time limit ended it", async () => {
      const response = await refusedAfter(LIMIT_REACHED);

      expect(response.status).toBe(401);
      expect(markersIn(response)).toEqual([expect.stringMatching(MARKER)]);
    });

    it.each([
      ["it was revoked", { state: "expired" }],
      [
        "the answer names another reason",
        { state: "expired", reason: "revoked" },
      ],
    ])("keeps nothing when %s", async (_label, ended) => {
      const response = await refusedAfter(ended);

      expect(response.status).toBe(401);
      expect(markersIn(response)).toEqual([]);
    });
  },
);

describe("the shared resolver on a refused scope (AL-2671, FR-158)", () => {
  it("names the ended session when the page names its organization and no assignment", async () => {
    await expect(
      toldBy(await ask(readNotes, { "x-asym-assignment": "" })),
    ).resolves.toEqual({
      status: 401,
      refused: null,
      code: "SESSION_EXPIRED",
      cookies: [expect.stringMatching(MARKER)],
    });
  });

  it("does not call the scope refused as well when it names the ended session", async () => {
    const response = await ask(async (request) =>
      Response.json(await getAuthContext(request)),
    );

    const context = z
      .object({
        assignmentDenial: z.string(),
        scopeRefused: z.boolean().optional(),
      })
      .parse(await response.json());

    expect(context.assignmentDenial).toBe("session_ended");
    expect(context.scopeRefused ?? false).toBe(false);
  });

  it("keeps the scope refused when the row it can still see is another kind of membership, although the session ended", async () => {
    database.rows = [row(CARE_ROW, TENANT, "donor")];

    await expect(toldBy(await ask(readNotes))).resolves.toEqual(
      scopeRefused("role_class_mismatch"),
    );
  });

  it("keeps the scope refused while the staff session cannot be read", async () => {
    database.staffSession = null;

    await expect(toldBy(await ask(readNotes))).resolves.toEqual(
      scopeRefused("not_owned_or_inactive"),
    );
  });

  it.each(["donor", "missionary"] as const)(
    "keeps a removed %s membership refused, although the person's staff session has ended",
    async (role) => {
      const response = await ask(
        async (request) => {
          const context = await getAuthContext(request);

          return Response.json(context, {
            status: 401,
            headers: scopeRefusedHeaders(context) ?? {},
          });
        },
        { "x-asym-role-class": role },
      );

      expect(response.headers.get("x-asym-scope-refused")).toBe(
        "not_owned_or_inactive",
      );
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(asked).not.toContain("/rest/v1/rpc/check_staff_session");
    },
  );

  it("never names the browser's session for a token sent beside it", async () => {
    await expect(
      toldBy(await ask(readNotes, { authorization: `Bearer ${BEARER}` })),
    ).resolves.toEqual(scopeRefused("not_owned_or_inactive"));
  });

  it("keeps the scope refused when the cookies do not say which session ended", async () => {
    const unnamed = [part({ alg: "HS256" }), part({}), "c2ln"].join(".");

    await expect(
      toldBy(await ask(readNotes, { cookie: sessionCookie(unnamed) })),
    ).resolves.toEqual(scopeRefused("not_owned_or_inactive"));
  });

  it("answers a request that names no organization and no assignment as before", async () => {
    const response = await ask(readNotes, {
      "x-asym-tenant": "",
      "x-asym-assignment": "",
    });

    expect(response.status).toBe(401);
    expect(response.headers.has("x-asym-scope-refused")).toBe(false);
    expect(response.headers.getSetCookie()).toEqual([]);
    await expect(response.json()).resolves.toMatchObject({
      error: "Unauthorized",
    });
  });

  it("keeps the scope refused where the end cannot be written, as while a page renders", async () => {
    const seen = await requests.inRequest(
      new Request("https://admin.asymmetric.al/mc", {
        headers: { ...PAGE_HEADERS, cookie: sessionCookie() },
      }),
      async () => {
        const store = workUnitAsyncStorage.getStore();
        assert(store?.type === "request");
        store.phase = "render";

        return Response.json(await getAuthContext());
      },
    );

    await expect(seen.json()).resolves.toMatchObject({
      isAuthenticated: false,
      scopeRefused: true,
      assignmentDenial: "not_owned_or_inactive",
    });
  });
});

const RECORD = `/api/admin/crm/records/${DONOR_ROW}`;
const SESSION_CHECK = "/rest/v1/rpc/check_staff_session";

describe.each<[string, Route, string]>([
  ["a CRM record", readRecord, RECORD],
  ["the Support Hub's labels", readLabels, "/api/admin/support/labels"],
])(
  "%s, refused by the database after the route let it in (AL-2671, FR-197)",
  (_name, route, path) => {
    function refusedInTheDatabase(
      sessionByThen: Record<string, string> | null,
      headers?: Record<string, string>,
    ) {
      database.staffSession = ACTIVE;
      database.rows = [row(CARE_ROW, TENANT)];
      database.read = () => {
        database.staffSession = sessionByThen;

        return Response.json(
          { code: "42501", message: "active staff assignment required" },
          { status: 403 },
        );
      };

      return ask(route, headers, path);
    }

    it("says the session ended, and keeps what was typed, when Core's time limit passed during the read", async () => {
      const response = await refusedInTheDatabase(LIMIT_REACHED);

      expect(response.status).toBe(401);
      expect(response.headers.has("x-asym-scope-refused")).toBe(false);
      expect(response.headers.getSetCookie()).toEqual([
        expect.stringMatching(MARKER),
      ]);
      expect(response.headers.get("cache-control")).toContain("no-store");
      await expect(response.json()).resolves.toMatchObject({
        code: "SESSION_EXPIRED",
        error: "Sign in again.",
      });
    });

    it.each([
      ["it was revoked", { state: "expired" }],
      [
        "the answer names another reason",
        { state: "expired", reason: "revoked" },
      ],
    ])(
      "says the session ended and keeps nothing when %s",
      async (_label, ended) => {
        await expect(
          toldBy(await refusedInTheDatabase(ended)),
        ).resolves.toEqual({
          status: 401,
          refused: null,
          code: "SESSION_EXPIRED",
          cookies: [],
        });
      },
    );

    it.each([
      ["the session is live", ACTIVE],
      ["the person is no longer staff", { state: "unrestricted" }],
      ["the session cannot be read", null],
    ])("still says no permission when %s", async (_label, session) => {
      const response = await refusedInTheDatabase(session);

      expect(response.status).toBe(403);
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(asked.filter((asking) => asking === SESSION_CHECK)).toHaveLength(
        1,
      );
    });

    it("never names the browser's session for a token sent beside it", async () => {
      await expect(
        toldBy(
          await refusedInTheDatabase(LIMIT_REACHED, {
            authorization: `Bearer ${BEARER}`,
          }),
        ),
      ).resolves.toEqual({
        status: 401,
        refused: null,
        code: "SESSION_EXPIRED",
        cookies: [],
      });
    });
  },
);

test("asks nothing more about the session when a staff read succeeds", async () => {
  database.staffSession = ACTIVE;
  database.rows = [row(CARE_ROW, TENANT)];
  database.read = () => Response.json([]);

  const response = await ask(readLabels, {}, "/api/admin/support/labels");

  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toEqual({ labels: [] });
  expect(asked).not.toContain(SESSION_CHECK);
});

test("leaves a finished answer alone when one of its reads was refused (AL-2671, FR-197)", async () => {
  database.staffSession = ACTIVE;
  database.rows = [row(CARE_ROW, TENANT)];
  database.read = () => {
    database.staffSession = LIMIT_REACHED;

    return Response.json({ code: "42501" }, { status: 403 });
  };

  const response = await ask((request) =>
    withSupportHubAccess(request, async () => {
      await listSupportLabels().catch(() => null);

      return Response.json({ finished: true });
    }),
  );

  expect(asked).toContain("/rest/v1/support_labels");
  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toEqual({ finished: true });
  expect(response.headers.getSetCookie()).toEqual([]);
  expect(asked).not.toContain(SESSION_CHECK);
});

test("asks nothing about the session when the page's own origin is refused", async () => {
  database.staffSession = LIMIT_REACHED;
  database.rows = [row(CARE_ROW, TENANT)];

  const request = new NextRequest(
    "https://admin.asymmetric.al/api/admin/crm/notes",
    {
      method: "POST",
      headers: {
        ...PAGE_HEADERS,
        cookie: sessionCookie(),
        origin: "https://elsewhere.example",
        "content-type": "application/json",
      },
      body: "{}",
    },
  );

  const response = await requests.inRequest(request, () => saveNote(request));

  expect(response.status).toBe(403);
  expect(asked).not.toContain(SESSION_CHECK);
});
