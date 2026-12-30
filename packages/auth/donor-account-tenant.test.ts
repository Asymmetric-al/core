import type { Json } from "@asym/database/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAuthContextReader, scopeRefusedHeaders } from "./context";
import type { AuthSession } from "./context";
import {
  createRpcAssignmentReader,
  createRpcSuspendedDonorAssignmentReader,
} from "./principal/reader";
import { createTenantServerReader } from "./tenant-server";

const USER = "44444444-4444-4444-8444-444444444444";
const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";
const TC = "00000000-0000-0000-0000-000000000003";
const ACCOUNT = "x-asym-account-tenant";
const NAME = "x-asym-name-tenant";
const ROLE = "x-asym-role-class";

function row(tenant: string, n: number, role = "donor") {
  return {
    id: `00000000-0000-4000-8000-00000000000${n}`,
    user_id: USER,
    tenant_id: tenant,
    role,
    staff_role: role === "staff" ? "development" : null,
    is_tenant_admin: false,
    updated_at: "2026-12-28T09:00:00.000000+00:00",
  };
}

const D_A = row(TA, 1);
const D_B = row(TB, 2);
const STAFF_A = row(TA, 3, "staff");

const held = {
  rows: [] as Json[],
  suspended: [] as Json[],
  reads: 0,
  headers: new Headers(),
};

function session(): AuthSession {
  return {
    getUser: async () => ({ data: { user: { id: USER } }, error: null }),
    readProfile: async () => ({ data: { id: "profile" }, error: null }),
    assignments: createRpcAssignmentReader({
      rpc: async () => {
        held.reads += 1;

        return { data: held.rows, error: null };
      },
    }),
    suspendedDonorAssignments: createRpcSuspendedDonorAssignmentReader({
      rpc: async () => ({ data: held.suspended, error: null }),
    }),
    readOrganizationNames: async () => new Map(),
  };
}

const { getAuthContext } = createAuthContextReader({
  cookies: async () => ({
    getAll: () => [],
    get: () => undefined,
    set: () => undefined,
  }),
  headers: async () => held.headers,
  connection: async () => undefined,
  openSession: session,
  openBearerSession: session,
});

const { readPortalDocumentScope } = createTenantServerReader({
  headers: async () => held.headers,
  readSessionSignal: async () => null,
});

const request = (headers: Record<string, string>) =>
  new Request("https://give-hope-demo.donor.asymmetric.al/api/donor-portal", {
    headers: { [ROLE]: "donor", ...headers },
  });

const SUSPENDED = { roleClass: "donor", tenantStatus: "suspended" } as const;

beforeEach(() => {
  vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "unit-test-public-key");
  held.rows = [D_A, D_B];
  held.suspended = [];
  held.reads = 0;
  held.headers = new Headers();
});

afterEach(() => vi.unstubAllEnvs());

describe.each([
  ["off", "", {}],
  ["on", "1", { [NAME]: "core" }],
] as const)(
  "the organization of a donor account address, dashboards under paths %s",
  (_label, onPaths, core) => {
    beforeEach(() => vi.stubEnv("CORE_SERVE_UNDER_PATHS", onPaths));

    it.each([
      [TA, D_A],
      [TB, D_B],
    ])("opens the account at %s for the API and the page", async (id, own) => {
      const api = await getAuthContext(request({ ...core, [ACCOUNT]: id }));
      expect(api).toMatchObject({
        isAuthenticated: true,
        tenantId: id,
        assignment: { assignmentId: own.id },
      });

      held.headers = new Headers({ ...core, [ROLE]: "donor", [ACCOUNT]: id });
      const page = await getAuthContext();
      expect(page.tenantId).toBe(id);
      await expect(readPortalDocumentScope(page)).resolves.toMatchObject({
        tenantId: id,
        assignmentId: own.id,
      });
    });

    it("refuses a person who has no account at that organization, as it refuses one who has none", async () => {
      for (const rows of [[D_A, D_B], [], [{ ...STAFF_A, tenant_id: TC }]]) {
        held.rows = rows;

        const context = await getAuthContext(
          request({ ...core, [ACCOUNT]: TC }),
        );

        expect(context).toMatchObject({
          isAuthenticated: false,
          tenantId: null,
        });
        expect(context.scopeRefused).toBeFalsy();
      }
    });

    it("refuses another organization named by the request or the caller, before it reads a row", async () => {
      for (const [headers, options] of [
        [{ "x-asym-tenant": TB }, {}],
        [{}, { expectedTenantId: TB }],
      ] as const) {
        const context = await getAuthContext(
          request({ ...core, [ACCOUNT]: TA, ...headers }),
          options,
        );

        expect(context.isAuthenticated).toBe(false);
        expect(scopeRefusedHeaders(context)).toEqual({
          "x-asym-scope-refused": "tenant_mismatch",
        });
      }

      expect(held.reads).toBe(0);
    });

    it("refuses the person's own assignment at another organization", async () => {
      const context = await getAuthContext(
        request({ ...core, [ACCOUNT]: TA, "x-asym-assignment": D_B.id }),
      );

      expect(context).toMatchObject({
        isAuthenticated: false,
        assignmentDenial: "tenant_mismatch",
        scopeRefused: true,
      });
    });

    it("opens nothing for staff or a missionary, nor for a value that is no organization", async () => {
      held.rows = [STAFF_A, D_A];

      for (const [account, role] of [
        [TA, "staff"],
        [TA, "missionary"],
        ["core", "donor"],
        ["", "donor"],
      ] as const) {
        await expect(
          getAuthContext(
            request({ ...core, [ACCOUNT]: account, [ROLE]: role }),
          ),
        ).resolves.toMatchObject({ isAuthenticated: false, tenantId: null });
      }

      expect(held.reads).toBe(0);
    });

    it("opens a suspended organization's monthly gifts only at its own address", async () => {
      held.rows = [];
      held.suspended = [D_A, D_B];

      for (const id of [TA, TB]) {
        await expect(
          getAuthContext(request({ ...core, [ACCOUNT]: id }), SUSPENDED),
        ).resolves.toMatchObject({ isAuthenticated: true, tenantId: id });
      }

      await expect(
        getAuthContext(request({ ...core, [ACCOUNT]: TC }), SUSPENDED),
      ).resolves.toMatchObject({ isAuthenticated: false });
      await expect(
        getAuthContext(request({ ...core }), SUSPENDED),
      ).resolves.toMatchObject({
        isAuthenticated: false,
        assignmentDenial: "ambiguous",
      });
    });

    it("gives no document scope to a context of another organization", async () => {
      const atA = await getAuthContext(request({ ...core, [ACCOUNT]: TA }));

      for (const value of [TB, "core"]) {
        held.headers = new Headers({ ...core, [ACCOUNT]: value });
        await expect(readPortalDocumentScope(atA)).resolves.toBeNull();
      }
    });

    it.each(["donor", "staff", "missionary"])(
      "answers a %s request with the header exactly as one without it while no zone is set",
      async (role) => {
        vi.stubEnv("DONOR_ACCOUNT_ZONE", undefined);

        for (const rows of [[D_A], [D_A, D_B], [STAFF_A], []]) {
          held.rows = rows;

          const plain = await getAuthContext(
            request({ ...core, [ROLE]: role }),
          );

          for (const value of [TA, TB, "core", ""]) {
            await expect(
              getAuthContext(
                request({ ...core, [ROLE]: role, [ACCOUNT]: value }),
              ),
            ).resolves.toEqual(plain);
            held.headers = new Headers({ ...core, [ACCOUNT]: value });
            const named = await readPortalDocumentScope(plain);
            held.headers = new Headers(core);
            expect(named).toEqual(await readPortalDocumentScope(plain));
          }
        }
      },
    );

    it("is not read by a caller that ignores the address's organization", async () => {
      held.rows = [D_A];
      await expect(
        getAuthContext(request({ ...core, [ACCOUNT]: TB }), {
          nameTenant: "ignore",
        }),
      ).resolves.toMatchObject({ isAuthenticated: true, tenantId: TA });
    });

    it("keeps refusing two accounts where no organization is named", async () => {
      await expect(getAuthContext(request(core))).resolves.toMatchObject({
        isAuthenticated: false,
        assignmentDenial: "ambiguous",
      });
      held.rows = [D_A];
      await expect(getAuthContext(request(core))).resolves.toMatchObject({
        isAuthenticated: true,
        tenantId: TA,
      });
    });
  },
);

describe("an account organization beside an organization's own name", () => {
  it("is refused when the two differ", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    await expect(
      getAuthContext(request({ [NAME]: TB, [ACCOUNT]: TA })),
    ).resolves.toMatchObject({ isAuthenticated: false, tenantId: null });
    expect(held.reads).toBe(0);
  });
});
