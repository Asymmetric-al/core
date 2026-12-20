import { z } from "zod";
import type { Mock } from "vitest";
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
  GET as readState,
  enrolPOST,
  removePOST,
  verifyPOST,
} from "../../../../packages/api/src/operator/mfa";

const OPERATOR = {
  id: "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
  email: "owner@example.test",
};

const GOOD = "492039";
const LEASE_MS = 2 * 60 * 1000;

interface Gate {
  method: string;
  factorId?: string;
  reached: () => void;
  opened: Promise<void>;
}

interface MfaState {
  factors: Map<string, string>;
  levels: string[];
  gates: Gate[];
  calls: string[];
  seq: number;
  lease: string | null;
  leases: number;
  transport: Mock<(transport: { fetch?: typeof fetch }) => void>;
}

const h = vi.hoisted((): MfaState => ({
  factors: new Map<string, string>(),
  levels: [],
  gates: [],
  calls: [],
  seq: 0,
  lease: null,
  leases: 0,
  transport: vi.fn<(transport: { fetch?: typeof fetch }) => void>(),
}));

async function pass(method: string, factorId?: string) {
  const index = h.gates.findIndex(
    (gate) =>
      gate.method === method &&
      (gate.factorId === undefined || gate.factorId === factorId),
  );

  if (index === -1) {
    return;
  }

  const [gate] = h.gates.splice(index, 1);
  assert.isDefined(gate);
  gate.reached();
  await gate.opened;
}

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "operator-ledger-fixture");
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Provide request stores for concurrent operator sessions without a running Next handler.
vi.mock("next/headers", () => ({
  cookies: async () => ({ getAll: () => [] }),
  headers: async () => new Headers({ host: "ops.example.test" }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Pause individual provider factor operations to reproduce overlapping enrolment and removal without changing real factors.
vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    options: { global: { fetch?: typeof fetch } },
  ) => {
    h.transport(options.global);
    const session = { level: h.levels.shift() ?? "aal1" };

    return {
      auth: {
        getUser: async () => ({ data: { user: OPERATOR }, error: null }),
        refreshSession: async () => ({ error: null }),
        mfa: {
          listFactors: async () => {
            await pass("listFactors");

            return {
              data: {
                all: [...h.factors].map(([id, status]) => ({
                  id,
                  status,
                  factor_type: "totp",
                  friendly_name: id,
                  created_at: "2026-12-01T00:00:00Z",
                })),
              },
              error: null,
            };
          },
          getAuthenticatorAssuranceLevel: async () => ({
            data: { currentLevel: session.level },
            error: null,
          }),
          enroll: async () => {
            await pass("enroll");
            h.seq += 1;
            const id = `f-new-${h.seq}`;
            h.factors.set(id, "unverified");
            h.calls.push(`enroll:${id}`);

            return {
              data: { id, totp: { qr_code: "<svg/>", secret: "S" } },
              error: null,
            };
          },
          challengeAndVerify: async ({
            factorId,
            code,
          }: {
            factorId: string;
            code: string;
          }) => {
            await pass("challengeAndVerify", factorId);
            h.calls.push(`verify:${factorId}`);

            if (!h.factors.has(factorId)) {
              return { error: { code: "mfa_factor_not_found", status: 404 } };
            }

            if (code !== GOOD) {
              return {
                error: { code: "mfa_verification_failed", status: 422 },
              };
            }

            h.factors.set(factorId, "verified");
            session.level = "aal2";

            return { error: null };
          },
          unenroll: async ({ factorId }: { factorId: string }) => {
            await pass("unenroll", factorId);

            if (
              h.factors.get(factorId) === "verified" &&
              session.level !== "aal2"
            ) {
              return { error: { code: "insufficient_aal", status: 403 } };
            }

            h.calls.push(`unenroll:${factorId}`);
            h.factors.delete(factorId);

            return { error: null };
          },
        },
      },
      rpc: async (fn: string) =>
        fn === "caller_is_platform_operator"
          ? { data: true, error: null }
          : { data: null, error: { code: "42883" } },
    };
  },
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

    return Response.json([]);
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

      h.leases += 1;
      h.lease = `00000000-0000-4000-8000-00000000000${h.leases}`;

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

function call(path: string, body?: unknown) {
  return new Request(`https://ops.example.test${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      host: "ops.example.test",
      "content-type": "application/json",
      "x-forwarded-for": "198.51.100.7",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const enrol = () => enrolPOST(call("/api/operator/mfa/enrol", {}));

const remove = (factorId: string) =>
  removePOST(call("/api/operator/mfa/remove", { factorId }));

const verify = (factorId: string, code = GOOD) =>
  verifyPOST(call("/api/operator/mfa/verify", { factorId, code }));

function hold(method: string, factorId?: string) {
  let release!: () => void;
  let reached!: () => void;

  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });

  const arrived = new Promise<void>((resolve) => {
    reached = resolve;
  });

  h.gates.push({ method, factorId, reached, opened });

  return { arrived, release };
}

const ids = (status: string) =>
  [...h.factors].flatMap(([id, s]) => (s === status ? [id] : []));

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
  h.factors = new Map();
  h.levels = [];
  h.gates = [];
  h.calls = [];
  h.seq = 0;
  h.lease = null;
  h.leases = 0;
  h.transport.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();

  if (rejected.length > 0) {
    throw new AggregateError(rejected.splice(0), "Unexpected offline request");
  }

  if (h.lease !== null) {
    throw new Error("Operator lease was not released");
  }
});

describe("AL-2671 N6 PR 1 addendum 1, A1: every change to an operator's factors is one serialized section, re-read before each change", () => {
  it.each([
    ["a cancellation of F2", () => remove("f-2")],
    ["an enrolment whose clean-up removes F2", () => enrol()],
  ])(
    "%s that read F2 as pending, then waited while F2 was verified and F1 removed, never leaves the operator without a verified factor",
    async (_label, request) => {
      h.factors = new Map([
        ["f-1", "verified"],
        ["f-2", "unverified"],
      ]);
      h.levels = ["aal2", "aal2", "aal2"];
      const paused = hold("unenroll", "f-2");
      const first = request();
      await paused.arrived;
      await verify("f-2");
      await remove("f-1");
      paused.release();
      await first;
      expect(ids("verified")).not.toEqual([]);
      expect(h.lease).toBeNull();
    },
  );

  it.each([
    ["a cancellation of F2", () => remove("f-2")],
    ["an enrolment whose clean-up removes pending factors", () => enrol()],
  ])(
    "%s that comes after F2 was verified and F1 removed leaves F2, now the last verified factor",
    async (_label, request) => {
      h.factors = new Map([
        ["f-1", "verified"],
        ["f-2", "unverified"],
      ]);
      h.levels = ["aal2", "aal2", "aal2"];
      await verify("f-2");
      await remove("f-1");
      await request();
      expect(ids("verified")).toEqual(["f-2"]);
    },
  );

  it("a verification in flight holds the section: a removal at the same moment waits its turn and changes nothing", async () => {
    h.factors = new Map([
      ["f-1", "verified"],
      ["f-3", "verified"],
      ["f-2", "unverified"],
    ]);
    h.levels = ["aal2", "aal2"];
    const paused = hold("challengeAndVerify", "f-2");
    const first = verify("f-2");
    await paused.arrived;
    const second = await remove("f-1");
    paused.release();
    await first;
    expect(second.status).toBe(409);
    await expect(second.json()).resolves.toMatchObject({
      ok: false,
      reread: true,
    });
    expect(ids("verified").sort()).toEqual(["f-1", "f-2", "f-3"]);
  });

  it("a stalled provider call ends well before the section's lease would", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await readState(call("/api/operator/mfa"));

    const send = h.transport.mock.calls.at(-1)?.[0].fetch;
    expect(send).toBeTypeOf("function");
    assert.isDefined(send);
    vi.stubGlobal(
      "fetch",
      (_input: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(
              init.signal?.reason instanceof Error
                ? init.signal.reason
                : new Error("aborted", { cause: init.signal?.reason }),
            ),
          );
        }),
    );
    let settled = false;

    const pending = send("https://example.supabase.co/auth/v1/factors/f-1", {
      method: "DELETE",
    })
      .catch(() => undefined)
      .finally(() => {
        settled = true;
      });

    await vi.advanceTimersByTimeAsync(LEASE_MS / 2);
    await pending;
    expect(settled).toBe(true);
  });
});

describe("AL-2671 N6 PR 1 addendum 1, A2: no second factor is verified at the first level once one is verified", () => {
  it("two first enrolments at the same moment leave at most one pending factor", async () => {
    h.levels = ["aal1", "aal1"];
    await Promise.all([enrol(), enrol()]);
    expect(ids("unverified").length).toBeLessThanOrEqual(1);
    expect(ids("verified")).toEqual([]);
  });

  it("a new first enrolment replaces the pending one", async () => {
    h.levels = ["aal1", "aal1"];
    await enrol();
    await enrol();
    expect(ids("unverified")).toEqual(["f-new-2"]);
  });

  it("with a verified factor, a first-level session cannot verify another pending factor: 403, and the provider is not asked", async () => {
    h.factors = new Map([
      ["f-1", "verified"],
      ["f-2", "unverified"],
    ]);
    h.levels = ["aal1"];
    const response = await verify("f-2");
    expect(response.status).toBe(403);
    expect(h.calls).not.toContain("verify:f-2");
    expect(ids("verified")).toEqual(["f-1"]);
  });

  it("the first verification removes every other factor that was pending at that moment", async () => {
    h.factors = new Map([
      ["f-1", "unverified"],
      ["f-2", "unverified"],
    ]);
    h.levels = ["aal1"];
    const response = await verify("f-1");
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect([...h.factors]).toEqual([["f-1", "verified"]]);
  });

  it("the sign-in challenge of a verified factor is still answered at the first level", async () => {
    h.factors = new Map([["f-1", "verified"]]);
    h.levels = ["aal1"];
    const response = await verify("f-1");
    await expect(response.json()).resolves.toEqual({ ok: true });
  });

  it("a factor id that is not the caller's own is answered as unknown before any code is judged", async () => {
    h.factors = new Map([["f-1", "verified"]]);
    h.levels = ["aal1"];
    const response = await verify("someone-elses-factor");
    expect(response.status).toBe(404);
    expect(h.calls).toEqual([]);
  });
});
