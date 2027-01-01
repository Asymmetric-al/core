import { isRedirectError } from "next/dist/client/components/redirect-error";
import { getURLFromRedirectError } from "next/dist/client/components/redirect";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  signWebStudioSelection,
  WEB_STUDIO_TENANT_COOKIE,
} from "../../../../packages/auth/web-studio";

const USER = "00000000-0000-4000-8000-0000000000c1";
const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";
const NAME = "x-asym-name-tenant";
const SECRET = "unit-test-web-studio-name-secret";

interface AccessState {
  signedIn: ReturnType<typeof signedIn>;
  cookie?: string;
  headers: Headers;
  set: { name: string; value: string; path?: string }[];
}

const state = vi.hoisted((): AccessState => ({
  signedIn: {
    kind: "signed_in",
    userId: "",
    assignments: [],
    organizationNames: new Map(),
  },
  cookie: undefined,
  headers: new Headers(),
  set: [],
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The assignment reader calls Next connection outside a rendering request while testing verified-name selection.
vi.mock("next/server", () => ({ connection: async () => undefined }));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The chooser and action need mutable Next request cookies and verified-name headers across multiple organizations without a server.
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [
      {
        name: "__Host-sb-admin-auth-token",
        value: JSON.stringify({
          access_token: "fixture",
          refresh_token: "offline",
          expires_at: 4_102_444_800,
        }),
      },
    ],
    get: (name: string) =>
      name === WEB_STUDIO_TENANT_COOKIE && state.cookie !== undefined
        ? { name, value: state.cookie }
        : undefined,
    set: (cookie: AccessState["set"][number]) => state.set.push(cookie),
  }),
  headers: async () => state.headers,
}));

const { requireWebStudioAccess, readWebStudioSelection } =
  await import("../../../../apps/admin/src/cms/web-studio-access");

const { chooseWebStudioOrganization } =
  await import("../../../../apps/admin/app/(auth)/web-studio/organization/actions");

const { loadOrganizationChoices, loadWebStudioOrganizationChoices } =
  await import("../../../../packages/api/src/auth/organization-choices");

function assignment(
  id: number,
  tenantId: string,
  membershipRole = "staff",
  staffRole: string | null = "development",
) {
  return {
    assignmentId: `00000000-0000-4000-8000-${id.toString(16).padStart(12, "0")}`,
    userId: USER,
    tenantId,
    revision: "r",
    membershipRole,
    staffRole: membershipRole === "staff" ? staffRole : null,
    isTenantAdmin: false,
  };
}

const P_DEV_A = assignment(0x8_01, TA);
const P_FIN_A = assignment(0x8_02, TA, "staff", "finance");
const P_DEV_B = assignment(0x8_03, TB);
const P_MISS_A = assignment(0x8_04, TA, "missionary");
const P_MISS_B = assignment(0x8_05, TB, "missionary");
const P = [P_DEV_A, P_FIN_A, P_DEV_B, P_MISS_A, P_MISS_B];
const Q_CARE = assignment(0x8_11, TA, "staff", "member_care");
const Q = [Q_CARE];
const R = [assignment(0x8_21, TA), assignment(0x8_22, TB)];

function signedIn(assignments: ReturnType<typeof assignment>[]) {
  return {
    kind: "signed_in",
    userId: USER,
    assignments,
    organizationNames: new Map([
      [TA, "Alpha Mission"],
      [TB, "Bravo Mission"],
    ]),
  };
}

async function selectCookie(tenantId: string, assignmentId: string) {
  state.cookie = await signWebStudioSelection(
    { tenantId, assignmentId },
    SECRET,
  );
}

function onName(tenantId: string | null) {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
  state.headers = new Headers(
    tenantId === null
      ? { "next-action": "choose" }
      : {
          [NAME]: tenantId,
          "x-asym-name-generation": "7",
          "next-action": "choose",
        },
  );
}

async function redirectOf<T>(run: () => Promise<T>) {
  try {
    await run();
  } catch (error) {
    if (isRedirectError(error)) {
      return getURLFromRedirectError(error);
    }

    throw error;
  }

  throw new Error("expected a redirect");
}

function choose(tenantId: string, assignmentId: string) {
  const form = new FormData();
  form.set("tenant", tenantId);
  form.set("assignment", assignmentId);
  form.set("next", "/web-studio");

  return chooseWebStudioOrganization(form);
}

const unexpected: string[] = [];

beforeEach(() => {
  vi.stubEnv("PAYLOAD_SECRET", SECRET);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://admin.invalid");
  unexpected.length = 0;

  const offline: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const key = `${request.method} ${url.pathname}`;

    if (
      url.origin === "https://admin.invalid" &&
      request.headers.get("authorization") === "Bearer fixture" &&
      !url.search
    ) {
      const { userId, assignments, organizationNames } = state.signedIn;

      if (key === "GET /auth/v1/user") {
        return Response.json({ id: userId });
      }

      if (key === "POST /rest/v1/rpc/current_user_assignments") {
        return Response.json(
          assignments.map((row) => ({
            id: row.assignmentId,
            user_id: row.userId,
            tenant_id: row.tenantId,
            role: row.membershipRole,
            staff_role: row.staffRole,
            is_tenant_admin: row.isTenantAdmin,
            updated_at: row.revision,
          })),
        );
      }

      if (key === "POST /rest/v1/rpc/current_user_organizations") {
        return Response.json(
          Array.from(organizationNames, ([tenant_id, name]) => ({
            tenant_id,
            name,
          })),
        );
      }
    }

    unexpected.push(key);
    throw new Error(`Unexpected Web Studio request ${key}`);
  };

  vi.stubGlobal("fetch", offline);
  state.signedIn = signedIn(P);
  state.cookie = undefined;
  state.headers = new Headers();
  state.set = [];
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected assignment requests ${unexpected.join(", ")}`);
  }
});

describe("on: Web Studio's render gate takes the name (D-18, N2 part 2a: the name's fixture carries its generation, 7)", () => {
  it("sends P with a cookie for B to the chooser with refused=1 on name A, and selects nothing", async () => {
    onName(TA);
    await selectCookie(TB, P_DEV_B.assignmentId);
    await expect(
      redirectOf(() => requireWebStudioAccess("/web-studio", async () => [])),
    ).resolves.toBe("/web-studio/organization?next=%2Fweb-studio&refused=1");
    await expect(readWebStudioSelection(async () => [])).resolves.toEqual({
      kind: "none",
    });
  });

  it("sends Q to /no-access on name B, never the chooser", async () => {
    onName(TB);
    state.signedIn = signedIn(Q);
    const Q1 = Q[0];
    assert.isDefined(Q1);
    await selectCookie(TA, Q1.assignmentId);
    await expect(
      redirectOf(() => requireWebStudioAccess("/web-studio", async () => [])),
    ).resolves.toBe("/no-access");
  });

  it("lets Q with no cookie in on name A", async () => {
    onName(TA);
    state.signedIn = signedIn(Q);
    await expect(
      requireWebStudioAccess("/web-studio", async () => []),
    ).resolves.toMatchObject({
      scope: { tenantId: TA, assignmentId: Q_CARE.assignmentId },
      organization: { canSwitch: false },
    });
  });

  it("counts the name's staff rows only for canSwitch: false for R on A, true for P", async () => {
    onName(TA);
    state.signedIn = signedIn(R);
    await expect(
      requireWebStudioAccess("/web-studio", async () => []),
    ).resolves.toMatchObject({
      scope: { tenantId: TA },
      organization: { canSwitch: false },
    });
    state.signedIn = signedIn(P);
    await selectCookie(TA, P_FIN_A.assignmentId);
    await expect(
      requireWebStudioAccess("/web-studio", async () => []),
    ).resolves.toMatchObject({
      scope: { tenantId: TA, assignmentId: P_FIN_A.assignmentId },
      organization: { canSwitch: true },
    });
  });

  it.each([
    ["absent", null],
    ["invalid", "not-a-uuid"],
  ] as const)(
    "fails closed when the name is %s: /no-access, and no selection",
    async (_l, name) => {
      onName(null);

      if (name) {
        state.headers = new Headers({ [NAME]: name });
      }

      state.signedIn = signedIn(Q);
      await expect(
        redirectOf(() => requireWebStudioAccess("/web-studio", async () => [])),
      ).resolves.toBe("/no-access");
      await expect(readWebStudioSelection(async () => [])).resolves.toEqual({
        kind: "none",
      });
    },
  );

  it("refuses on name B a person whose rows there are suspended or revoked", async () => {
    onName(TB);
    state.signedIn = signedIn([P_DEV_A, P_FIN_A, P_MISS_A]);
    await expect(
      redirectOf(() => requireWebStudioAccess("/web-studio", async () => [])),
    ).resolves.toBe("/no-access");
  });
});

describe("on: the choice action takes the name", () => {
  it("refuses B and signs A on name A", async () => {
    onName(TA);
    await expect(
      redirectOf(() => choose(TB, P_DEV_B.assignmentId)),
    ).resolves.toBe("/web-studio/organization?next=%2Fweb-studio&refused=1");
    expect(state.set).toEqual([]);
    await expect(
      redirectOf(() => choose(TA, P_FIN_A.assignmentId)),
    ).resolves.toBe("/web-studio");
    expect(state.set).toHaveLength(2);
    expect(state.set[1]).toMatchObject({
      name: "asym_clipboard_reset",
      value: "1",
    });
    const entry = state.set[0];
    assert.isDefined(entry);
    expect(entry.value).toContain(`${TA}.${P_FIN_A.assignmentId}`);
  });

  it.each([
    ["absent", null],
    ["invalid", "not-a-uuid"],
  ] as const)("signs nothing when the name is %s", async (_l, name) => {
    onName(null);

    if (name) {
      state.headers = new Headers({ [NAME]: name, "next-action": "choose" });
    }

    await expect(
      redirectOf(() => choose(TA, P_FIN_A.assignmentId)),
    ).resolves.toBe("/no-access");
    expect(state.set).toEqual([]);
  });
});

describe("on: both choosers list the name's rows only", () => {
  it("Web Studio's chooser lists A's staff rows on name A", async () => {
    onName(TA);
    const choices = await loadWebStudioOrganizationChoices();
    expect(choices).toMatchObject({ kind: "ok" });

    if (choices.kind !== "ok") {
      assert.fail("Expected organization choices");
    }

    expect(
      choices.organizations.map((organization) => organization.tenantId),
    ).toEqual([TA]);
  });

  it("Mission Control's chooser shows nothing of B, whatever ?tenant= says", async () => {
    onName(TA);

    for (const tenantId of [TB, null]) {
      const choices = await loadOrganizationChoices({
        roleClass: "staff",
        tenantId,
        next: "/donors",
      });

      expect(JSON.stringify(choices), String(tenantId)).not.toContain(TB);
      expect(choices).toMatchObject({
        kind: "ok",
        organizations: [{ tenantId: TA }],
      });
    }
  });

  it.each([
    ["absent", null],
    ["invalid", "not-a-uuid"],
  ] as const)("both list nothing when the name is %s", async (_l, name) => {
    onName(null);

    if (name) {
      state.headers = new Headers({ [NAME]: name });
    }

    await expect(loadWebStudioOrganizationChoices()).resolves.toEqual({
      kind: "ok",
      organizations: [],
    });
    await expect(
      loadOrganizationChoices({ roleClass: "staff" }),
    ).resolves.toEqual({ kind: "ok", organizations: [] });
  });
});

describe.each([
  ["unset", undefined],
  ["0", "0"],
] as const)(
  "off (switch %s): a client's name header changes nothing",
  (_label, value) => {
    beforeEach(() => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);
      vi.stubEnv("CORE_APP_BASE_PATH", "");
    });

    async function gate() {
      try {
        return await requireWebStudioAccess("/web-studio", async () => []);
      } catch (error) {
        if (isRedirectError(error)) {
          return getURLFromRedirectError(error);
        }

        throw error;
      }
    }

    it("the gate, the selection, the action and the choosers answer as without it", async () => {
      await selectCookie(TB, P_DEV_B.assignmentId);

      const without = {
        gate: await gate(),
        selection: await readWebStudioSelection(async () => []),
        studio: await loadWebStudioOrganizationChoices(),
        chooser: await loadOrganizationChoices({ roleClass: "staff" }),
      };

      state.headers = new Headers({ [NAME]: TA });
      expect({
        gate: await gate(),
        selection: await readWebStudioSelection(async () => []),
        studio: await loadWebStudioOrganizationChoices(),
        chooser: await loadOrganizationChoices({ roleClass: "staff" }),
      }).toEqual(without);
      expect(without.selection).toMatchObject({ tenantId: TB });

      state.cookie = "v1.x.y.z";
      await expect(gate()).resolves.toBe(
        "/web-studio/organization?next=%2Fweb-studio",
      );
      await redirectOf(() => choose(TB, P_DEV_B.assignmentId));
      expect(state.set).toHaveLength(2);
      expect(state.set[1]).toMatchObject({
        name: "asym_clipboard_reset",
        value: "1",
      });
    });
  },
);

describe("on: Web Studio's scope carries the name's generation", () => {
  it("gives Q's document on name A generation 7, so its own-API calls send it", async () => {
    onName(TA);
    state.signedIn = signedIn(Q);
    const access = await requireWebStudioAccess("/web-studio", async () => []);
    const Q2 = Q[0];
    assert.isDefined(Q2);
    expect(access.scope).toEqual({
      userId: USER,
      tenantId: TA,
      assignmentId: Q2.assignmentId,
      addressPrefix: "",
      generation: 7,
      sessionSignal: null,
    });
  });

  it.each([
    ["absent", null],
    ["invalid", "07"],
  ] as const)(
    "refuses a valid name whose generation is %s: /no-access, and selects nothing",
    async (_label, generation) => {
      onName(TA);
      state.headers.delete("x-asym-name-generation");

      if (generation !== null) {
        state.headers.set("x-asym-name-generation", generation);
      }

      state.signedIn = signedIn(Q);
      await expect(
        redirectOf(() => requireWebStudioAccess("/web-studio", async () => [])),
      ).resolves.toBe("/no-access");
      await expect(readWebStudioSelection(async () => [])).resolves.toEqual({
        kind: "none",
      });
    },
  );
});

describe.each([
  ["unset", undefined],
  ["0", "0"],
] as const)(
  "off (switch %s): a client's generation headers change nothing",
  (_label, value) => {
    it("the gate's scope has today's keys (D-18, fix round 1, R3: and the server's signal for the request's session)", async () => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);
      vi.stubEnv("CORE_APP_BASE_PATH", "");
      state.signedIn = signedIn(Q);

      const without = await requireWebStudioAccess(
        "/web-studio",
        async () => [],
      );

      state.headers = new Headers({
        "x-asym-name-generation": "6",
        "x-asym-scope-generation": "6",
      });

      const withThem = await requireWebStudioAccess(
        "/web-studio",
        async () => [],
      );

      expect(withThem).toEqual(without);
      expect(Object.keys(withThem.scope).sort()).toEqual([
        "addressPrefix",
        "assignmentId",
        "sessionSignal",
        "tenantId",
        "userId",
      ]);
    });
  },
);
