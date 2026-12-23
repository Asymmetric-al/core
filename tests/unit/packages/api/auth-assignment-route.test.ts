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

import { createAuthRequests } from "../../auth/next-auth-request";
import { GET } from "../../../../packages/api/src/auth/assignment";
import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";

const ORIGIN = "https://assignment-fixture.supabase.co";
const TENANT = "00000000-0000-0000-0000-000000000001";
const OTHER_TENANT = "00000000-0000-0000-0000-000000000002";
const CARE_ROW = "00000000-0000-4000-8000-000000000101";
const FINANCE_ROW = "00000000-0000-4000-8000-000000000102";
const OTHER_TENANT_ROW = "00000000-0000-4000-8000-000000000201";
const PERSON = "00000000-0000-4000-8000-0000000000a1";

const part = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

const TOKEN = [
  part({ alg: "HS256" }),
  part({ session_id: "fixture-session" }),
  "c2ln",
].join(".");

const touchSchema = z.strictObject({
  p_tenant_id: z.null(),
  p_touch: z.literal(false),
});

function row(id: string, tenantId: string, admin = false) {
  return {
    id,
    user_id: PERSON,
    tenant_id: tenantId,
    role: "staff",
    staff_role: id === FINANCE_ROW ? "finance" : "member_care",
    is_tenant_admin: admin,
    updated_at: "2026-12-01T00:00:00+00:00",
  };
}

const database = {
  rows: vi.fn<() => Response>(),
  profile: vi.fn<() => Response>(),
  person: vi.fn<() => Response>(),
  staffSession: vi.fn<() => Response>(),
  logout: vi.fn<() => Response>(),
};

type JsonBody = Parameters<typeof Response.json>[0];

const answers = (body: JsonBody, init?: ResponseInit) => () =>
  Response.json(body, init);

const readNameSchema = z.enum(["rows", "profile", "person", "staffSession"]);

const requests = createAuthRequests();
const unexpected: string[] = [];

async function answer(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);
  const { pathname } = new URL(request.url);

  if (
    request.headers.get("authorization") === `Bearer ${TOKEN}` &&
    request.headers.get("x-asym-activity") === null
  ) {
    switch (pathname) {
      case "/auth/v1/user": {
        return database.person();
      }

      case "/rest/v1/profiles": {
        return database.profile();
      }

      case "/rest/v1/rpc/current_user_assignments": {
        return database.rows();
      }

      case "/rest/v1/rpc/check_staff_session": {
        touchSchema.parse(await request.json());

        return database.staffSession();
      }

      case "/auth/v1/logout": {
        return database.logout();
      }

      default: {
        break;
      }
    }
  }

  unexpected.push(request.url);
  throw new Error("Unexpected assignment read");
}

function cookie() {
  const session = {
    access_token: TOKEN,
    refresh_token: "fixture-refresh",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: PERSON },
  };

  return `__Host-sb-assignment-fixture-auth-token=base64-${part(session)}`;
}

function ask(headers: Record<string, string> = {}) {
  return requests.inRequest(
    new Request("https://admin.asymmetric.al/api/assignment", {
      headers: {
        host: "admin.asymmetric.al",
        cookie: cookie(),
        "x-asym-role-class": "staff",
        "x-asym-tenant": TENANT,
        "x-asym-assignment": CARE_ROW,
        ...headers,
      },
    }),
    GET,
  );
}

beforeEach(() => {
  database.person.mockImplementation(
    answers({ id: PERSON, email: "care@example.test" }),
  );
  database.profile.mockImplementation(answers({ id: PERSON }));
  database.rows.mockImplementation(
    answers([row(CARE_ROW, TENANT), row(OTHER_TENANT_ROW, OTHER_TENANT)]),
  );
  database.staffSession.mockImplementation(
    answers({
      state: "active",
      user_id: PERSON,
      session_id: "00000000-0000-4000-8000-0000000000f1",
    }),
  );
  database.logout
    .mockReset()
    .mockReturnValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", answer);

  return stubSupabasePublicEnv(ORIGIN, "fixture-anon-key");
});

afterEach(async () => {
  await requests.settle();
  vi.unstubAllGlobals();
  assert.deepEqual(unexpected.splice(0), []);
});

describe("GET /api/assignment (AL-2671, FR-108)", () => {
  it.each([false, true])(
    "answers a live assignment, tenant administrator=%s, and is never stored",
    async (admin) => {
      database.rows.mockImplementation(
        answers([
          row(CARE_ROW, TENANT, admin),
          row(OTHER_TENANT_ROW, OTHER_TENANT, !admin),
        ]),
      );

      const response = await ask();

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toStrictEqual({
        state: "live",
        isTenantAdmin: admin,
      });
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(response.headers.has("x-asym-scope-refused")).toBe(false);
      expect(database.staffSession).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      "the role changed, which ends the row and starts another",
      [row(FINANCE_ROW, TENANT), row(OTHER_TENANT_ROW, OTHER_TENANT)],
    ],
    [
      "the membership was revoked, with one left in another organization",
      [row(OTHER_TENANT_ROW, OTHER_TENANT)],
    ],
    ["the organization was suspended, so no row of it is live", []],
  ])("refuses the scope when %s", async (_label, rows) => {
    database.rows.mockImplementation(answers(rows));

    const response = await ask();

    expect(response.status).toBe(401);
    expect(response.headers.get("x-asym-scope-refused")).toBe(
      "not_owned_or_inactive",
    );
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("answers an expired staff session as SESSION_EXPIRED and not as a refused scope, because the database shows an expired session no rows", async () => {
    database.rows.mockImplementation(answers([]));
    database.staffSession.mockImplementation(answers({ state: "expired" }));

    const response = await ask();

    expect(response.status).toBe(401);
    expect(response.headers.has("x-asym-scope-refused")).toBe(false);
    await expect(response.json()).resolves.toMatchObject({
      code: "SESSION_EXPIRED",
    });
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("ends an expired staff session in the same answer, so the page learns why", async () => {
    database.rows.mockImplementation(answers([]));
    database.staffSession.mockImplementation(answers({ state: "expired" }));

    const response = await ask();
    const written = response.headers.getSetCookie();

    expect(written[0]).toMatch(/^__Host-asym-session-end=expired\.[\w-]+; /);
    expect(written).toContainEqual(
      expect.stringMatching(
        /^__Host-sb-assignment-fixture-auth-token=;.*Max-Age=0/,
      ),
    );
    expect(database.logout).toHaveBeenCalledOnce();
  });

  it("is served by the donor portal too, for a donor's own membership", async () => {
    const { GET: donorRoute } =
      await import("../../../../apps/donor/app/api/assignment/route");

    expect(donorRoute).toBe(GET);
    database.rows.mockImplementation(
      answers([{ ...row(CARE_ROW, TENANT), role: "donor", staff_role: null }]),
    );

    const response = await ask({ "x-asym-role-class": "donor" });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toStrictEqual({
      state: "live",
      isTenantAdmin: false,
    });
  });

  const failed = answers({ message: "down" }, { status: 500 });

  it.each([
    ["the memberships", { rows: failed }],
    ["the profile", { profile: failed }],
    ["the sign-in", { person: failed }],
    [
      "the staff session behind a refusal",
      { rows: answers([]), staffSession: failed },
    ],
  ])(
    "answers 503, never a refused scope, when %s cannot be read",
    async (_label, reads) => {
      for (const [name, read] of Object.entries(reads)) {
        database[readNameSchema.parse(name)].mockImplementation(read);
      }

      const response = await ask();

      expect(response.status).toBe(503);
      expect(response.headers.has("x-asym-scope-refused")).toBe(false);
      expect(response.headers.get("cache-control")).toContain("no-store");
    },
  );

  it("answers only for the assignment the document names, not for another live one", async () => {
    const response = await ask({ "x-asym-assignment": FINANCE_ROW });

    expect(response.status).toBe(401);
    expect(response.headers.get("x-asym-scope-refused")).toBe(
      "not_owned_or_inactive",
    );
  });
});
