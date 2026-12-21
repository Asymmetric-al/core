import {
  sessionCookiePolicyForHeaders,
  sessionSignalOfCookies,
} from "@asym/database/session-cookie";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { createAuthContextReader } from "./context";
import type {
  AuthContext,
  AuthContextOptions,
  AuthSession,
  RequestCookieJar,
} from "./context";
import { createE2EAuthCookieValue } from "./e2e-auth";
import type { E2EAuthMembership } from "./e2e-auth";
import { createRpcAssignmentReader } from "./principal/reader";
import { createTenantServerReader } from "./tenant-server";
import type { TenantRequestHeaders } from "./tenant-server";

import type { ActiveAssignment } from "./principal/types";
import type { Json, MembershipRole, StaffSubrole } from "@asym/database/types";

const USER = "00000000-0000-4000-8000-0000000000b1";
const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";
const NAME = "x-asym-name-tenant";
const NAME_GEN = "x-asym-name-generation";
const CLAIM = "x-asym-scope-generation";

let next = 0x9_00;

function row(
  tenant: string,
  role: MembershipRole,
  staffRole: StaffSubrole | null = null,
) {
  next += 1;

  return {
    id: `00000000-0000-4000-8000-${next.toString(16).padStart(12, "0")}`,
    user_id: USER,
    tenant_id: tenant,
    role,
    staff_role: staffRole,
    is_tenant_admin: false,
    updated_at: "2026-11-26T09:00:00.000000+00:00",
  };
}

const P_DEV_A = row(TA, "staff", "development");
const P_FIN_A = row(TA, "staff", "finance");
const P_DEV_B = row(TB, "staff", "development");
const P_MISS_A = row(TA, "missionary");
const P_MISS_B = row(TB, "missionary");
const P = [P_DEV_A, P_FIN_A, P_DEV_B, P_MISS_A, P_MISS_B];
const Q_A = row(TA, "staff", "member_care");
const Q = [Q_A];

function asAssignment(r: ReturnType<typeof row>): ActiveAssignment {
  return {
    assignmentId: r.id,
    userId: USER,
    tenantId: r.tenant_id,
    revision: "e2e-bypass",
    membershipRole: r.role,
    staffRole: r.staff_role,
    isTenantAdmin: false,
  };
}

function asMembership(r: ReturnType<typeof row>): E2EAuthMembership {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    role: r.role,
    staffRole: r.staff_role,
    isTenantAdmin: false,
  };
}

const network = vi.hoisted(() => {
  const reached: string[] = [];

  const fetchSpy = vi.fn(async (input: unknown) => {
    reached.push(String(input));
    throw new Error("a test reached the network");
  });

  vi.stubGlobal("fetch", fetchSpy);

  return { reached, fetchSpy };
});

type NameGenerationRequest = {
  user: { id: string } | null;
  rows: Json[];
  rpcCalls: number;
  headers: Map<string, string>;
  headersCalls: number;
  headersThrow: boolean;
};

const mocks: NameGenerationRequest = {
  user: null,
  rows: [],
  rpcCalls: 0,
  headers: new Map<string, string>(),
  headersCalls: 0,
  headersThrow: false,
};

function requestHeaders(): TenantRequestHeaders {
  mocks.headersCalls += 1;

  if (mocks.headersThrow) {
    throw new Error("outside a request");
  }

  return {
    get: (name) => mocks.headers.get(name) ?? null,
    has: (name) => mocks.headers.has(name),
  };
}

async function sessionSignal(): Promise<string | null> {
  const policy = sessionCookiePolicyForHeaders(requestHeaders());

  return policy ? await sessionSignalOfCookies(policy, []) : null;
}

function session(): AuthSession {
  return {
    getUser: async () => ({ data: { user: mocks.user }, error: null }),
    readProfile: async () => ({ data: { id: "profile-p" }, error: null }),
    assignments: createRpcAssignmentReader({
      rpc: async () => {
        mocks.rpcCalls += 1;

        return { data: mocks.rows, error: null };
      },
    }),
    readOrganizationNames: async () => {
      throw new Error("current_user_organizations");
    },
  };
}

function emptyCookieJar(): RequestCookieJar {
  return {
    getAll: () => [],
    get: () => undefined,
    set: vi.fn<RequestCookieJar["set"]>(),
  };
}

const { readDocumentScope, readServerNameGeneration } =
  createTenantServerReader({
    headers: async () => requestHeaders(),
    readSessionSignal: sessionSignal,
  });

const { getAuthContext } = createAuthContextReader({
  cookies: async () => emptyCookieJar(),
  headers: async () => requestHeaders(),
  connection: async () => {
    await Promise.resolve();
  },
  openSession: session,
  openBearerSession: session,
});

class UntrimmedHeaders extends Headers {
  readonly #sent: ReadonlyMap<string, string>;

  constructor(sent: ReadonlyMap<string, string>) {
    super();
    this.#sent = sent;
  }

  override get(name: string): string | null {
    return this.#sent.get(name.toLowerCase()) ?? null;
  }

  override has(name: string): boolean {
    return this.#sent.has(name.toLowerCase());
  }
}

function untrimmedRequest(sent: ReadonlyMap<string, string>): Request {
  const request = new Request("http://localhost/api/x");

  Object.defineProperty(request, "headers", {
    value: new UntrimmedHeaders(sent),
  });

  return request;
}

function optionalHeader(
  name: string,
  value: string | null,
): Record<string, string> {
  return value === null ? {} : { [name]: value };
}

type GenerationOptions = AuthContextOptions & {
  allowAbsentScopeGeneration?: true;
};

const INVALID_CLAIMS = [
  "",
  "0",
  "07",
  "+7",
  "-7",
  "7.0",
  "1e3",
  "0x7",
  "7, 7",
  "Ù§",
  "ï¼",
  "9007199254740992",
  "x",
];

function apiRequest(headers: Record<string, string>) {
  return new Request("http://localhost/api/x", {
    headers: { "x-asym-role-class": "staff", ...headers },
  });
}

function onName(
  extra: Record<string, string> = {},
  generation: string | null = "7",
) {
  return {
    [NAME]: TA,
    ...optionalHeader(NAME_GEN, generation),
    ...extra,
  };
}

function resolve(
  headers: Record<string, string>,
  options: GenerationOptions = {},
) {
  return getAuthContext(apiRequest(headers), options);
}

const GENERATION_REFUSED = {
  isAuthenticated: false,
  assignmentDenial: "generation_mismatch",
  scopeRefused: true,
  rowsRead: 0,
};

const GENERATION_UNVERIFIED =
  "The request carries no verified generation for this dashboard's name.";

const PLAIN_REFUSAL = {
  isAuthenticated: false,
  scopeRefused: false,
  rowsRead: 0,
};

function generationOutcome(context: AuthContext) {
  return {
    isAuthenticated: context.isAuthenticated,
    assignmentDenial: context.assignmentDenial,
    scopeRefused: context.scopeRefused,
    rowsRead: mocks.rpcCalls,
  };
}

function plainOutcome(context: AuthContext) {
  return {
    isAuthenticated: context.isAuthenticated,
    scopeRefused: Boolean(context.scopeRefused),
    rowsRead: mocks.rpcCalls,
  };
}

function authOf(r: ReturnType<typeof row>): AuthContext {
  return {
    userId: USER,
    email: null,
    tenantId: r.tenant_id,
    role: "staff",
    memberships: [],
    assignment: asAssignment(r),
    profileId: "profile-p",
    isAuthenticated: true,
  };
}

function on(basePath = "/admin") {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", basePath);
}

beforeEach(() => {
  mocks.user = { id: USER };
  mocks.rows = P;
  mocks.rpcCalls = 0;
  mocks.headers.clear();
  mocks.headersCalls = 0;
  mocks.headersThrow = false;
  on();
  vi.stubGlobal("fetch", network.fetchSpy);
});

afterEach(() => {
  vi.unstubAllEnvs();
  // oxlint-disable-next-line vitest/no-standalone-expect -- the after-each check fails whichever test let a request reach the network (AL-2728)
  expect(network.reached.splice(0)).toEqual([]);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("on: an own-API call claims the name's generation", () => {
  it("resolves P claiming A, its development row and 7 (guard)", async () => {
    const context = await resolve(
      onName({
        "x-asym-tenant": TA,
        "x-asym-assignment": P_DEV_A.id,
        [CLAIM]: "7",
      }),
    );

    expect(context.isAuthenticated).toBe(true);
    expect(context.assignment?.assignmentId).toBe(P_DEV_A.id);
  });

  it.each([
    [
      "claims tenant and row",
      { "x-asym-tenant": TA, "x-asym-assignment": P_DEV_A.id },
    ],
    ["claims no tenant or row", {}],
  ] as const)(
    "refuses another generation, each invalid value and no claim when the call %s: generation_mismatch, no row read",
    async (_label, scope) => {
      for (const claim of ["6", "8", ...INVALID_CLAIMS, null]) {
        mocks.rpcCalls = 0;

        const context = await resolve(
          onName({ ...scope, ...optionalHeader(CLAIM, claim) }),
        );

        expect(
          generationOutcome(context),
          `claim ${JSON.stringify(claim)}`,
        ).toEqual(GENERATION_REFUSED);
      }
    },
  );

  it("refuses a claim with a space inside, before or after, read untrimmed from a request double (guard)", async () => {
    for (const claim of ["7 7", " 7", "7 ", "\t7", "7\u00A0"]) {
      mocks.rpcCalls = 0;

      const sent = new Map([
        ["x-asym-role-class", "staff"],
        ...Object.entries(onName({ "x-asym-assignment": P_DEV_A.id })),
        [CLAIM, claim],
      ]);

      const request = untrimmedRequest(sent);

      expect(
        generationOutcome(await getAuthContext(request)),
        `claim ${JSON.stringify(claim)}`,
      ).toEqual(GENERATION_REFUSED);
    }
  });

  it("resolves each of two staff rows with 7 (guards) and refuses finance with 6", async () => {
    for (const r of [P_FIN_A, P_DEV_A]) {
      const context = await resolve(
        onName({ "x-asym-assignment": r.id, [CLAIM]: "7" }),
      );

      expect(context.assignment?.assignmentId).toBe(r.id);
    }

    mocks.rpcCalls = 0;
    expect(
      generationOutcome(
        await resolve(
          onName({ "x-asym-assignment": P_FIN_A.id, [CLAIM]: "6" }),
        ),
      ),
    ).toEqual(GENERATION_REFUSED);
  });

  it("resolves Q's one row with 7 alone (guard), refuses Q with no claim", async () => {
    mocks.rows = Q;
    const claimed = await resolve(onName({ [CLAIM]: "7" }));
    expect(claimed.assignment?.assignmentId).toBe(Q_A.id);
    mocks.rpcCalls = 0;
    expect(generationOutcome(await resolve(onName()))).toEqual(
      GENERATION_REFUSED,
    );
  });

  it("resolves Q through getAuthContext() with the proxy's page headers, which carry no claim (guard)", async () => {
    mocks.rows = Q;
    mocks.headers.set("x-asym-role-class", "staff");
    mocks.headers.set(NAME, TA);
    mocks.headers.set(NAME_GEN, "7");
    const context = await getAuthContext();
    expect(context.assignment?.assignmentId).toBe(Q_A.id);
  });

  it("gives tenant_mismatch when the tenant and the generation conflict together (guard)", async () => {
    for (const claim of ["7", "6", null]) {
      mocks.rpcCalls = 0;

      const context = await resolve(
        onName({
          "x-asym-tenant": TB,
          "x-asym-assignment": P_DEV_B.id,
          ...optionalHeader(CLAIM, claim),
        }),
      );

      expect(context.assignmentDenial).toBe("tenant_mismatch");
      expect(context.scopeRefused).toBe(true);
      expect(mocks.rpcCalls).toBe(0);
    }
  });
});

describe("on: the media route's <img> GET may omit the claim, never send another", () => {
  const media = {
    roleClass: "staff",
    expectedTenantId: TA,
    proposedAssignmentId: P_DEV_A.id,
    allowAbsentScopeGeneration: true,
  } as const;

  it("resolves an asset of A with no claim (guard)", async () => {
    const context = await resolve(onName(), media);
    expect(context.assignment?.assignmentId).toBe(P_DEV_A.id);
  });

  it("refuses a claim of 6", async () => {
    expect(
      generationOutcome(await resolve(onName({ [CLAIM]: "6" }), media)),
    ).toEqual(GENERATION_REFUSED);
  });
});

describe("on: a name without a trusted generation fails closed", () => {
  it.each([
    ["absent", null],
    ["x", "x"],
    ["0", "0"],
  ] as const)(
    "a valid name with the generation %s: the plain refusal, no row read",
    async (_label, generation) => {
      expect(
        plainOutcome(await resolve(onName({ [CLAIM]: "7" }, generation))),
      ).toEqual(PLAIN_REFUSAL);
      mocks.headers.set("x-asym-role-class", "staff");
      mocks.headers.set(NAME, TA);

      if (generation !== null) {
        mocks.headers.set(NAME_GEN, generation);
      }

      expect(plainOutcome(await getAuthContext())).toEqual(PLAIN_REFUSAL);
    },
  );

  it("under the donor app's empty base, an absent generation answers as without it (guard)", async () => {
    on("");
    mocks.rows = Q;
    const context = await resolve(onName({}, null));
    expect(context.assignment?.assignmentId).toBe(Q_A.id);
  });

  it("gives an anonymous caller claiming 6 the plain refusal (guard)", async () => {
    mocks.user = null;
    expect(plainOutcome(await resolve(onName({ [CLAIM]: "6" })))).toEqual(
      PLAIN_REFUSAL,
    );
  });

  it("leaves the assistant's routes as today with no claim (guard)", async () => {
    mocks.rows = Q;

    const context = await getAuthContext(
      new Request("http://localhost/eve/v1/x", { headers: onName() }),
      { roleClass: "staff", nameTenant: "ignore" },
    );

    expect(context.assignment?.assignmentId).toBe(Q_A.id);
  });
});

describe("on: the E2E bypass refuses the same conflicts", () => {
  let bypassCookie = "";

  beforeEach(async () => {
    mocks.user = null;
    vi.stubEnv("E2E_AUTH_BYPASS", "true");

    bypassCookie = await createE2EAuthCookieValue({
      userId: USER,
      role: "staff",
      tenantId: null,
      memberships: P.map(asMembership),
    });
  });

  function bypass(headers: Record<string, string>) {
    return getAuthContext(
      new Request("http://localhost/api/x", {
        headers: {
          cookie: `asym_e2e_auth=${bypassCookie}`,
          "x-asym-role-class": "staff",
          ...headers,
        },
      }),
    );
  }

  it("resolves the claimed row with 7 (guard) and refuses 6 or no claim", async () => {
    const claimed = await bypass(
      onName({ "x-asym-assignment": P_DEV_A.id, [CLAIM]: "7" }),
    );

    expect(claimed.assignment?.assignmentId).toBe(P_DEV_A.id);

    for (const claim of ["6", null]) {
      const context = await bypass(
        onName({
          "x-asym-assignment": P_DEV_A.id,
          ...optionalHeader(CLAIM, claim),
        }),
      );

      expect(context.isAuthenticated).toBe(false);
      expect(context.assignmentDenial).toBe("generation_mismatch");
      expect(context.scopeRefused).toBe(true);
    }
  });

  it("gives no bypass identity without a trusted generation", async () => {
    const context = await bypass(onName({ [CLAIM]: "7" }, null));
    expect(context.isAuthenticated).toBe(false);
    expect(context.userId).toBeNull();
    expect(context.scopeRefused).toBeFalsy();
  });
});

describe("on: what the generation does not cover still refuses (guards)", () => {
  it("refuses P's revoked finance row with a matching claim: not_owned_or_inactive, scope refused", async () => {
    mocks.rows = [P_DEV_A, P_DEV_B, P_MISS_A, P_MISS_B];

    const context = await resolve(
      onName({ "x-asym-assignment": P_FIN_A.id, [CLAIM]: "7" }),
    );

    expect(context.isAuthenticated).toBe(false);
    expect(context.assignmentDenial).toBe("not_owned_or_inactive");
    expect(context.scopeRefused).toBe(true);
  });

  it("resolves the development row after a call as finance: no current sub-role on the server", async () => {
    const finance = await resolve(
      onName({ "x-asym-assignment": P_FIN_A.id, [CLAIM]: "7" }),
    );

    expect(finance.assignment?.assignmentId).toBe(P_FIN_A.id);

    const development = await resolve(
      onName({ "x-asym-assignment": P_DEV_A.id, [CLAIM]: "7" }),
    );

    expect(development.assignment?.assignmentId).toBe(P_DEV_A.id);
  });
});

describe("on: readDocumentScope carries the name's generation (D-18, N2 part 2b: on, the proxy's prefix names the sub-role, never the organization)", () => {
  beforeEach(() => {
    mocks.headers.set(NAME, TA);
    mocks.headers.set("x-asym-address-prefix", "/~finance");
  });

  it("sets generation 7 from the trusted header (D-18, fix round 1, R3: and the server's signal for the request's session, none here)", async () => {
    mocks.headers.set(NAME_GEN, "7");
    const scope = await readDocumentScope(authOf(P_FIN_A));
    expect(scope).toEqual({
      userId: USER,
      tenantId: TA,
      assignmentId: P_FIN_A.id,
      addressPrefix: "/~finance",
      generation: 7,
      sessionSignal: null,
    });
  });

  it.each(["/admin", "/missionary"])(
    "under %s, throws on an absent or invalid generation",
    async (basePath) => {
      on(basePath);
      await expect(readDocumentScope(authOf(P_FIN_A))).rejects.toThrow(
        GENERATION_UNVERIFIED,
      );

      for (const value of ["", "07", "x", "9007199254740992"]) {
        mocks.headers.set(NAME_GEN, value);
        await expect(readDocumentScope(authOf(P_FIN_A))).rejects.toThrow(
          GENERATION_UNVERIFIED,
        );
      }
    },
  );
});

describe.each([
  ["unset", undefined],
  ["0", "0"],
] as const)(
  "off (switch %s): the generation headers change nothing",
  (_label, value) => {
    beforeEach(() => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);
      vi.stubEnv("CORE_APP_BASE_PATH", "");
    });

    const clientHeaders = { [NAME_GEN]: "6", [CLAIM]: "6" };

    it("getAuthContext(request) answers as without them, with or without other claims", async () => {
      for (const rows of [P, Q]) {
        const claimSets: Record<string, string>[] = [
          {},
          { "x-asym-tenant": TA },
          { "x-asym-tenant": TA, "x-asym-assignment": P_DEV_A.id },
        ];

        for (const claims of claimSets) {
          mocks.rows = rows;
          const without = await getAuthContext(apiRequest(claims));

          const withThem = await getAuthContext(
            apiRequest({ ...claims, ...clientHeaders }),
          );

          expect(withThem).toEqual(without);
        }
      }
    });

    it("getAuthContext() and readDocumentScope answer as without them, and the scope has today's keys (D-18, fix round 1, R3: and the server's signal for the request's session, none here)", async () => {
      mocks.rows = Q;
      mocks.headers.set("x-asym-role-class", "staff");
      const without = await getAuthContext();

      for (const [name, header] of Object.entries(clientHeaders)) {
        mocks.headers.set(name, header);
      }

      const withThem = await getAuthContext();
      expect(withThem).toEqual(without);
      mocks.headers.set("x-asym-address-prefix", `/${TA}`);
      const scope = await readDocumentScope(withThem);
      expect(scope).toEqual({
        userId: USER,
        tenantId: TA,
        assignmentId: Q_A.id,
        addressPrefix: `/${TA}`,
        sessionSignal: null,
      });
      expect(Object.keys(scope ?? {}).sort()).toEqual([
        "addressPrefix",
        "assignmentId",
        "sessionSignal",
        "tenantId",
        "userId",
      ]);
    });
  },
);

describe("readServerNameGeneration", () => {
  it("reads the trusted header on", async () => {
    mocks.headers.set(NAME_GEN, "7");
    await expect(readServerNameGeneration()).resolves.toEqual({
      kind: "valid",
      generation: 7,
    });
  });

  it("answers absent when the request's headers cannot be read", async () => {
    mocks.headersThrow = true;
    await expect(readServerNameGeneration()).resolves.toEqual({
      kind: "absent",
    });
  });

  it.each([undefined, "0"])(
    "answers off with the switch %j without calling headers()",
    async (value) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);
      mocks.headers.set(NAME_GEN, "7");
      await expect(readServerNameGeneration()).resolves.toEqual({
        kind: "off",
      });
      expect(mocks.headersCalls).toBe(0);
    },
  );
});
