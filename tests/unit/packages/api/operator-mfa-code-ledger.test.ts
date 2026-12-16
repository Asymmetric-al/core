import type { Json } from "@asym/database/types";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { verifyPOST } from "../../../../packages/api/src/operator/mfa";
import type { SignInLimitKey } from "../../../../packages/api/src/identity/sign-in-limits";

const OPERATOR = {
  id: "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
  email: "owner@example.test",
};

const CODE = "492039";
const VISITOR = "198.51.100.7";
const HOUR = 60 * 60 * 1000;

type Row = Record<string, Json | undefined> & { created_at?: string };

const h = vi.hoisted(() => {
  const rows: Row[] = [];

  return { rows, readFails: false, challengeAndVerify: vi.fn(), take: vi.fn() };
});

vi.mock("@asym/database/supabase/admin", () => {
  function query(table: string) {
    const filters: ((row: Row) => boolean)[] = [];
    let limit = Infinity;

    const builder = Object.assign(
      Promise.resolve().then(() =>
        h.readFails
          ? { data: null, error: { code: "PGRST000" } }
          : {
              data: h.rows
                .filter((row) => row.table === table)
                .filter((row) => filters.every((keep) => keep(row)))
                .slice(0, limit),
              error: null,
            },
      ),
      {
        select: () => builder,
        is: (column: string, value: unknown) => {
          filters.push((row) => (row[column] ?? null) === value);

          return builder;
        },
        eq: (column: string, value: unknown) => {
          filters.push((row) => row[column] === value);

          return builder;
        },
        gte: (column: "created_at", value: string) => {
          filters.push((row) => String(row[column]) >= value);

          return builder;
        },
        order: () => builder,
        limit: (count: number) => {
          limit = count;

          return builder;
        },
        insert: async (row: Row) => {
          h.rows.push({
            ...row,
            table,
            created_at: new Date().toISOString(),
          });

          return { error: null };
        },
      },
    );

    return builder;
  }

  const client = { from: query };

  return {
    getAdminClient: () => ({ client }),
    createAdminClient: () => client,
  };
});

vi.mock("@asym/database/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: OPERATOR }, error: null }),
      refreshSession: async () => ({ error: null }),
      mfa: {
        listFactors: async () => ({
          data: {
            all: [
              {
                id: "f-1",
                status: "verified",
                factor_type: "totp",
                created_at: "2026-12-01T00:00:00Z",
              },
            ],
          },
          error: null,
        }),
        getAuthenticatorAssuranceLevel: async () => ({
          data: { currentLevel: "aal1" },
          error: null,
        }),
        enroll: vi.fn(),
        challengeAndVerify: h.challengeAndVerify,
        unenroll: vi.fn(),
      },
    },
    rpc: async (fn: string) =>
      fn === "caller_is_platform_operator"
        ? { data: true, error: null }
        : { data: null, error: { code: "42883" } },
  }),
}));

vi.mock("../../../../packages/api/src/identity/protected-links", () => ({
  takeLinkIssuanceLease: async () => "00000000-0000-4000-8000-000000000001",
  releaseLinkIssuanceLease: async () => undefined,
}));

vi.mock("../../../../packages/api/src/identity/sign-in-limits", () => ({
  takeSignInAttempt: h.take,
  settleSignInAttempt: async () => undefined,
}));

vi.mock("../../../../packages/api/src/auth/auth-links", () => ({
  visitorForwardingFetch: () => undefined,
}));

const verify = (code = CODE) =>
  verifyPOST(
    new Request("https://ops.example.test/api/operator/mfa/verify", {
      method: "POST",
      headers: {
        host: "ops.example.test",
        "content-type": "application/json",
        "x-forwarded-for": VISITOR,
      },
      body: JSON.stringify({ factorId: "f-1", code }),
    }),
  );

const refusedRows = () =>
  h.rows.filter((row) => row.action === "operator_mfa_code_refused");

function refusedEarlier(count: number, ago: number) {
  for (let index = 0; index < count; index += 1) {
    h.rows.push({
      table: "audit_logs",
      tenant_id: null,
      user_id: OPERATOR.id,
      action: "operator_mfa_code_refused",
      resource_type: "operator_mfa",
      created_at: new Date(Date.now() - ago).toISOString(),
    });
  }
}

let logged: unknown[][] = [];

beforeEach(() => {
  vi.stubEnv("OPERATIONS_NAMES", "ops.example.test");
  h.rows = [];
  h.readFails = false;
  h.challengeAndVerify.mockReset().mockResolvedValue({
    error: { code: "mfa_verification_failed", status: 422 },
  });
  h.take.mockReset().mockImplementation(async (key: SignInLimitKey) => ({
    ...key,
    window: "w-1",
  }));
  logged = [];

  const capture = (...args: unknown[]) => {
    logged.push(args);
  };

  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation(capture);
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("AL-2671 N6 PR 1 addendum 1, A6 (ruled): guessing the operator's code is slow and leaves a trace", () => {
  it("a refused code writes one audit row with the operator, the time and the address block, never the code", async () => {
    const response = await verify("000000");
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      mismatch: true,
    });
    const rows = refusedRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tenant_id: null,
      user_id: OPERATOR.id,
      resource_type: "operator_mfa",
      ip_address: VISITOR,
    });
    const row1 = rows[0];
    assert.isDefined(row1);
    expect(row1.created_at).toBeTypeOf("string");
    expect(JSON.stringify(rows[0])).not.toContain("000000");
    expect(JSON.stringify(logged)).not.toContain("000000");
  });

  it("a correct code writes no refusal row", async () => {
    h.challengeAndVerify.mockResolvedValue({ error: null });
    await expect((await verify()).json()).resolves.toEqual({ ok: true });
    expect(refusedRows()).toEqual([]);
  });

  it("ten refusals in the past hour answer 429 before any code is judged, even a correct one", async () => {
    refusedEarlier(10, HOUR / 2);
    h.challengeAndVerify.mockResolvedValue({ error: null });
    const response = await verify();
    expect(response.status).toBe(429);
    expect(h.challengeAndVerify).not.toHaveBeenCalled();
  });

  it("with room in the hour, a correct code is still judged", async () => {
    refusedEarlier(9, HOUR / 2);
    refusedEarlier(10, 2 * HOUR);
    h.challengeAndVerify.mockResolvedValue({ error: null });
    await expect((await verify()).json()).resolves.toEqual({ ok: true });
  });

  it("thirty refusals in the past day answer 429 though the hour has room", async () => {
    refusedEarlier(30, 3 * HOUR);
    const response = await verify();
    expect(response.status).toBe(429);
    expect(h.challengeAndVerify).not.toHaveBeenCalled();
  });

  it("refusals older than a day no longer count", async () => {
    refusedEarlier(30, 25 * HOUR);
    h.challengeAndVerify.mockResolvedValue({ error: null });
    await expect((await verify()).json()).resolves.toEqual({ ok: true });
  });

  it("a count that cannot be read refuses before any code is judged", async () => {
    h.readFails = true;
    const response = await verify();
    expect(response.status).toBe(503);
    expect(h.challengeAndVerify).not.toHaveBeenCalled();
  });
});
