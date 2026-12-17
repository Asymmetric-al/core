import { createAuthRequests } from "../../auth/next-auth-request";
import type { StaffSubrole } from "@asym/database/types";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { SignedInAssignments } from "../../../../packages/auth/context";

/**
 * The organization chooser's options (plan 5.2; AL-2675): every live row of
 * the surface's class, grouped by organization, each linking to the page the
 * person was going to under that row's address. Each organization is named
 * from `public.current_user_organizations()`, which the signed-in read returns
 * beside the rows (D-26 as the coordinator's ruling amends it).
 */

const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";
const TC = "00000000-0000-0000-0000-000000000003";

type ChoicesState = {
  signedIn: SignedInAssignments | null;
  headers: Map<string, string>;
};

const state = vi.hoisted((): ChoicesState => ({
  signedIn: null,
  headers: new Map<string, string>(),
}));

const { loadOrganizationChoices: load } =
  await import("../../../../packages/api/src/auth/organization-choices");

const requests = createAuthRequests();
const caller = "00000000-0000-4000-8000-000000000001";

const transport = vi.fn<typeof fetch>(async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const actor = state.signedIn;

  if (
    url.origin !== "http://127.0.0.1:54321" ||
    url.search ||
    request.headers.get("authorization") !== "Bearer organization-fixture" ||
    request.headers.has("x-asym-tenant") ||
    request.headers.has("x-asym-assignment") ||
    !actor ||
    actor.kind === "signed_out"
  ) {
    throw new Error("Unexpected organization request");
  }

  if (request.method === "GET" && url.pathname === "/auth/v1/user") {
    return Response.json({ id: caller });
  }

  if (
    request.method === "POST" &&
    url.pathname === "/rest/v1/rpc/current_user_assignments"
  ) {
    return Response.json(
      actor.kind === "signed_in"
        ? actor.assignments.map((row) => ({
            id: row.assignmentId,
            user_id: row.userId,
            tenant_id: row.tenantId,
            role: row.membershipRole,
            staff_role: row.staffRole,
            is_tenant_admin: row.isTenantAdmin,
            updated_at: row.revision,
          }))
        : [],
    );
  }

  if (
    request.method === "POST" &&
    url.pathname === "/rest/v1/rpc/current_user_organizations"
  ) {
    return actor.kind === "signed_in"
      ? Response.json(
          [...actor.organizationNames].map(([tenant_id, name]) => ({
            tenant_id,
            name,
          })),
        )
      : Response.json({ message: "Unavailable" }, { status: 400 });
  }

  throw new Error(`Unexpected organization read ${url}`);
});

async function loadOrganizationChoices(
  input: Parameters<typeof load>[0],
): ReturnType<typeof load> {
  const headers = new Headers([...state.headers]);
  headers.set("host", "localhost:3000");

  if (state.signedIn?.kind !== "signed_out") {
    const value = Buffer.from(
      JSON.stringify({
        access_token: "organization-fixture",
        refresh_token: "refresh",
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: { id: caller },
      }),
    ).toString("base64url");

    headers.set("cookie", `sb-127-auth-token=base64-${value}`);
  }

  let choices: Awaited<ReturnType<typeof load>> | undefined;
  await requests.inRequest(
    new Request("http://localhost:3000/choose-organization", { headers }),
    async () => {
      choices = await load(input);

      return new Response(null);
    },
  );
  assert.isDefined(choices);

  return choices;
}

function firstOptions(
  result: Awaited<ReturnType<typeof loadOrganizationChoices>>,
) {
  assert(result.kind === "ok", "the choices load");
  const [first] = result.organizations;
  assert.isDefined(first, "an organization is offered");

  return first.options;
}

function assignment(
  tenantId: string,
  membershipRole: "staff" | "missionary" | "donor",
  staffRole: StaffSubrole | null,
  n: number,
) {
  return {
    assignmentId: `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`,
    userId: caller,
    tenantId,
    revision: "r",
    membershipRole,
    staffRole,
    isTenantAdmin: false,
  };
}

beforeEach(() => {
  vi.stubGlobal("fetch", transport);
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
  state.signedIn = {
    kind: "signed_in",
    userId: caller,
    assignments: [
      assignment(TA, "staff", "member_care", 1),
      assignment(TA, "staff", "finance", 2),
      assignment(TB, "staff", "development", 3),
      assignment(TB, "donor", null, 4),
      assignment(TC, "donor", null, 5),
    ],
    organizationNames: new Map([
      [TA, "Demo Mission"],
      [TB, "Second Mission"],
      [TC, "Third Mission"],
    ]),
  };
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await requests.settle();

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected organization request", {
        cause: result.value,
      });
    }
  }
});

describe("loadOrganizationChoices", () => {
  it("lists each organization by name, with one option per row of the class", async () => {
    await expect(
      loadOrganizationChoices({ roleClass: "staff", next: "/care?tab=open" }),
    ).resolves.toEqual({
      kind: "ok",
      organizations: [
        {
          tenantId: TA,
          name: "Demo Mission",
          options: [
            { subRole: "finance", href: `/${TA}~finance/care?tab=open` },
            {
              subRole: "member_care",
              href: `/${TA}~member_care/care?tab=open`,
            },
          ],
        },
        {
          tenantId: TB,
          name: "Second Mission",
          options: [{ subRole: "development", href: `/${TB}/care?tab=open` }],
        },
      ],
    });
  });

  it("names only organizations where the person holds a row of the surface's class", async () => {
    // TC is named for the person, as a donor; Mission Control lists only staff rows.
    const result = await loadOrganizationChoices({ roleClass: "staff" });
    expect(
      result.kind === "ok" && result.organizations.map((o) => o.name),
    ).toEqual(["Demo Mission", "Second Mission"]);
    expect(JSON.stringify(result)).not.toContain("Third Mission");
  });

  it("narrows to one organization's rows", async () => {
    const result = await loadOrganizationChoices({
      roleClass: "staff",
      tenantId: TA,
      next: "/",
    });

    expect(result.kind === "ok" && result.organizations).toEqual([
      expect.objectContaining({
        tenantId: TA,
        options: [
          { subRole: "finance", href: `/${TA}~finance` },
          { subRole: "member_care", href: `/${TA}~member_care` },
        ],
      }),
    ]);
  });

  it.each([
    ["an absolute URL", "https://evil.example/x"],
    ["a protocol-relative URL", "//evil.example/x"],
    ["sign-in", "/login"],
    ["an API route", "/api/admin/export"],
    ["nothing", null],
  ])("sends %s to the organization's home page", async (_label, next) => {
    const result = await loadOrganizationChoices({
      roleClass: "staff",
      tenantId: TB,
      next,
    });

    expect(firstOptions(result)).toEqual([
      { subRole: "development", href: `/${TB}` },
    ]);
  });

  it("drops a tenant prefix the next address already carries", async () => {
    const result = await loadOrganizationChoices({
      roleClass: "staff",
      tenantId: TB,
      next: `/${TA}~finance/contributions`,
    });

    expect(firstOptions(result)).toEqual([
      { subRole: "development", href: `/${TB}/contributions` },
    ]);
  });

  it("with the switch on, on Core's name, keeps the page the next address names under each row's address", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    state.headers = new Map([["x-asym-name-tenant", "core"]]);

    try {
      const result = await loadOrganizationChoices({
        roleClass: "staff",
        tenantId: TB,
        next: `/${TA}~finance/contributions`,
      });

      expect(firstOptions(result)).toEqual([
        { subRole: "development", href: `/${TB}/contributions` },
      ]);
    } finally {
      state.headers = new Map();
      vi.unstubAllEnvs();
    }
  });

  it("names an organization the name list leaves out, such as an E2E bypass identity's, by a short form of its id", async () => {
    const { signedIn } = state;
    assert(signedIn?.kind === "signed_in", "the person is signed in");
    state.signedIn = {
      ...signedIn,
      organizationNames: new Map([[TB, "Second Mission"]]),
    };
    const result = await loadOrganizationChoices({ roleClass: "staff" });
    expect(
      result.kind === "ok" && result.organizations.map((o) => o.name),
    ).toEqual(["Organization 00000000…0001", "Second Mission"]);
  });

  it("takes no name reader of its own", async () => {
    const result = await loadOrganizationChoices({
      roleClass: "staff",
      // @ts-expect-error -- names come only from the person's own organizations (D-26)
      readOrganizationNames: async () => new Map([[TA, "Injected"]]),
    });

    expect(
      result.kind === "ok" && result.organizations.map((o) => o.name),
    ).toEqual(["Demo Mission", "Second Mission"]);
    // A failed or malformed read of the names makes the signed-in read
    // unavailable (packages/auth/context.request-auth.test.ts), passed on below.
  });

  it("passes on a signed-out or unreadable session", async () => {
    state.signedIn = { kind: "signed_out" };
    await expect(
      loadOrganizationChoices({ roleClass: "staff" }),
    ).resolves.toEqual({ kind: "signed_out" });
    state.signedIn = { kind: "unavailable" };
    // The unavailable state carries the chooser again, for the same choice
    // (council round 1, A9).
    await expect(
      loadOrganizationChoices({ roleClass: "missionary" }),
    ).resolves.toEqual({
      kind: "unavailable",
      retryHref: "/choose-organization",
    });
    await expect(
      loadOrganizationChoices({
        roleClass: "staff",
        tenantId: "00000000-0000-0000-0000-000000000001",
        next: "/care?tab=open",
      }),
    ).resolves.toEqual({
      kind: "unavailable",
      retryHref:
        "/choose-organization?tenant=00000000-0000-0000-0000-000000000001&next=%2Fcare%3Ftab%3Dopen",
    });
  });
});
