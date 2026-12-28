import type { Database } from "@asym/database/types";
import { callerFetch } from "../admin/organization-funds-fixture";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const state = vi.hoisted(() => ({
  getAdminClient: vi.fn(),
  session: vi.fn(),
  provider: vi.fn(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Detect the API workspace Stripe constructor even when no payment method request follows. Transport starts after construction.
vi.mock(
  "../../../../../packages/api/node_modules/stripe/esm/stripe.esm.node.js",
  () => ({
    Stripe: state.provider,
  }),
);

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "forbidden-admin-fixture");
});

afterAll(() => {
  vi.unstubAllEnvs();
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Detect a privileged billing client before it can read even a configured tenant key.
vi.mock("@supabase/supabase-js", async (importOriginal) => {
  const sdk = await importOriginal<typeof import("@supabase/supabase-js")>();

  return {
    ...sdk,
    createClient: (...args: Parameters<typeof sdk.createClient<Database>>) => {
      if (args[1] === "forbidden-admin-fixture") {
        state.getAdminClient();
        throw new Error("Unexpected service-role client");
      }

      return sdk.createClient<Database>(...args);
    },
  };
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Check the billing bearer and assignment headers and refuse client construction before authentication.
vi.mock("@supabase/ssr", () => ({
  createServerClient: state.session,
}));

const TENANT = "6f1c2a4e-9b3d-4c5e-8f7a-0b1c2d3e4f5a";
const PROFILE = "00000000-0000-4000-8000-0000000000aa";

const donor = {
  userId: "00000000-0000-4000-8000-000000000501",
  email: null,
  tenantId: TENANT,
  role: "donor",
  profileId: PROFILE,
  assignmentId: "00000000-0000-4000-8000-0000000000b1",
  revision: "r1",
  staffRole: null,
  isTenantAdmin: false,
} as const;

const rejected: unknown[] = [];
let authenticated = true;

function seed(
  key: string | null,
  owner = "00000000-0000-4000-8000-000000000501",
) {
  vi.stubEnv("STRIPE_SECRET_KEY", key ?? undefined);

  const tables = {
    tenants: [{ id: TENANT }],
    account_links: [
      { tenant_id: TENANT, user_id: owner, party_id: "party" },
      {
        tenant_id: "other",
        user_id: "00000000-0000-4000-8000-000000000501",
        party_id: "foreign",
      },
    ],
  };

  const client =
    strictTableClient<(typeof tables)[keyof typeof tables][number]>(tables);

  const rpc = vi.fn((name: string) => {
    if (name !== "donor_own_record") {
      throw new Error(`Unexpected billing reader ${name}`);
    }

    return {
      maybeSingle: async () => ({
        data:
          owner === donor.userId
            ? { id: "donor", stripe_customer_configured: true }
            : null,
        error: null,
      }),
    };
  });

  state.session.mockReturnValue({ ...client, rpc });

  return { client, rpc };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
  authenticated = true;

  const session = callerFetch(donor, async (url) => {
    throw new Error(`Unexpected billing request ${url.pathname}`);
  });

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        const request = new Request(input, init);
        const url = new URL(request.url);

        if (
          url.origin !== "http://127.0.0.1:54321" ||
          request.headers.get("authorization") !== "Bearer fixture" ||
          request.method !==
            (url.pathname.startsWith("/rest/v1/rpc/") ? "POST" : "GET")
        ) {
          throw new Error("Unexpected billing credential or destination");
        }

        if (!authenticated && url.pathname === "/auth/v1/user") {
          return Response.json({ message: "Expired session" }, { status: 401 });
        }

        return await session(request);
      } catch (error) {
        rejected.push(error);
        throw error;
      }
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();

  if (rejected.length > 0) {
    throw new AggregateError(rejected.splice(0), "Unexpected offline request");
  }

  if (state.provider.mock.calls.length) {
    throw new Error("Unexpected billing provider");
  }

  if (state.getAdminClient.mock.calls.length > 0) {
    throw new Error("Unexpected billing admin client");
  }
});

describe.each(["GET", "POST"] as const)("donor billing %s", (method) => {
  async function call() {
    const billing =
      await import("../../../../../packages/api/src/donor-portal/billing");

    return await billing[method](
      new NextRequest("https://donor.example.test/api/donor/billing", {
        method,
        headers: {
          authorization: "Bearer fixture",
          "x-asym-role-class": "donor",
        },
      }),
    );
  }

  it.each([null, "sk_test_fixture"])(
    "serves the owning donor without using the configured key (%s)",
    async (key) => {
      const { client, rpc } = seed(key);
      const response = await call();

      const unavailable: unknown = expect.objectContaining({
        code: "billing_unavailable",
      });

      expect(response.status).toBe(method === "GET" ? 200 : 503);
      await expect(response.json()).resolves.toEqual(
        method === "GET" ? { status: "not_linked", methods: [] } : unavailable,
      );
      expect(client.calls).toEqual(["from:account_links"]);
      expect(rpc.mock.calls).toEqual([["donor_own_record"]]);
      const transport: unknown = expect.any(Function);
      expect(state.session).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        expect.objectContaining({
          global: {
            fetch: transport,
            headers: {
              Authorization: "Bearer fixture",
              "x-asym-tenant": TENANT,
              "x-asym-assignment": "00000000-0000-4000-8000-0000000000b1",
            },
          },
        }),
      );
      expect(state.getAdminClient).not.toHaveBeenCalled();
      expect(state.provider).not.toHaveBeenCalled();
    },
  );

  it("refuses another login's donor and a link in another tenant", async () => {
    const { rpc } = seed(null, "someone-else");
    expect((await call()).status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
    expect(state.provider).not.toHaveBeenCalled();
  });

  it("refuses an unauthenticated caller before looking up a donor", async () => {
    authenticated = false;
    expect((await call()).status).toBe(401);
    expect(state.session).not.toHaveBeenCalled();
    expect(state.provider).not.toHaveBeenCalled();
  });
});
