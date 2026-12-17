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
import { z } from "zod";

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

  return {
    rows,
    readFails: false,
    challengeAndVerify: vi.fn(),
    lease: null as string | null,
  };
});

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "operator-ledger-fixture");
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Provide request stores for the operator code ledger without a running Next handler.
vi.mock("next/headers", () => ({
  cookies: async () => ({ getAll: () => [] }),
  headers: async () => new Headers({ host: "ops.example.test" }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Control the provider's factor list and verification result independently of real refusal accounting.
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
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

const rejected: unknown[] = [];

const database = async (request: Request) => {
  const url = new URL(request.url);

  if (
    url.origin !== "http://127.0.0.1:54321" ||
    request.headers.get("authorization") !== "Bearer operator-ledger-fixture"
  ) {
    throw new Error("Only the offline ledger may be reached");
  }

  if (url.pathname === "/rest/v1/audit_logs" && request.method === "GET") {
    const filters = url.searchParams;

    if (
      filters.get("select") !== "created_at" ||
      filters.get("tenant_id") !== "is.null" ||
      filters.get("user_id") !== `eq.${OPERATOR.id}` ||
      filters.get("action") !== "eq.operator_mfa_code_refused" ||
      filters.get("order") !== "created_at.desc" ||
      filters.get("limit") !== "30" ||
      !filters.has("created_at")
    ) {
      throw new Error("Unexpected audit filters");
    }

    if (h.readFails) {
      return Response.json({ code: "PGRST000" }, { status: 400 });
    }

    const since = z
      .string()
      .startsWith("gte.")
      .parse(url.searchParams.get("created_at"))
      .slice(4);

    return Response.json(
      h.rows
        .filter(
          (row) =>
            row.table === "audit_logs" &&
            row.tenant_id === null &&
            row.action === "operator_mfa_code_refused" &&
            row.user_id === OPERATOR.id &&
            row.created_at !== undefined &&
            row.created_at >= since,
        )
        .sort(
          (a, b) =>
            Date.parse(z.string().parse(b.created_at)) -
            Date.parse(z.string().parse(a.created_at)),
        )
        .slice(0, 30)
        .map(({ created_at }) => ({ created_at })),
    );
  }

  if (url.pathname === "/rest/v1/audit_logs" && request.method === "POST") {
    const row = z.record(z.string(), z.json()).parse(await request.json());
    h.rows.push({
      ...row,
      table: "audit_logs",
      created_at: new Date().toISOString(),
    });

    return new Response(null, { status: 201 });
  }

  if (request.method !== "POST") {
    throw new Error("Expected ledger command");
  }

  const args: unknown = await request.json();

  switch (url.pathname) {
    case "/rest/v1/rpc/take_link_issuance_lease": {
      z.strictObject({ p_account: z.literal(OPERATOR.email) }).parse(args);

      if (h.lease) {
        return Response.json(null);
      }

      h.lease = "00000000-0000-4000-8000-000000000001";

      return Response.json(h.lease);
    }

    case "/rest/v1/rpc/release_link_issuance_lease": {
      z.strictObject({
        p_account: z.literal(OPERATOR.email),
        p_token: z.literal(h.lease),
      }).parse(args);
      h.lease = null;

      return new Response(null, { status: 204 });
    }

    case "/rest/v1/rpc/reserve_sign_in_attempt": {
      z.strictObject({ p_account: z.string(), p_address: z.string() }).parse(
        args,
      );

      return Response.json("w-1");
    }

    case "/rest/v1/rpc/settle_sign_in_attempt": {
      z.strictObject({
        p_account: z.string(),
        p_address: z.string(),
        p_window: z.literal("w-1"),
        p_outcome: z.enum(["accepted", "refused", "provider_failed"]),
      }).parse(args);

      return new Response(null, { status: 204 });
    }

    default: {
      throw new Error(`Unexpected operator request ${url.pathname}`);
    }
  }
};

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
  rejected.length = 0;
  vi.stubEnv("SUPABASE_SECRET_KEY", undefined);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        return await database(new Request(input, init));
      } catch (error) {
        rejected.push(error);
        throw error;
      }
    }),
  );
  vi.stubEnv("OPERATIONS_NAMES", "ops.example.test");
  h.rows = [];
  h.readFails = false;
  h.challengeAndVerify.mockReset().mockResolvedValue({
    error: { code: "mfa_verification_failed", status: 422 },
  });
  h.lease = null;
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
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();

  if (rejected.length > 0) {
    throw new AggregateError(rejected.splice(0), "Unexpected offline request");
  }

  if (h.lease !== null) {
    throw new Error("Operator lease was not released");
  }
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
