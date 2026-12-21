import { deepStrictEqual } from "node:assert";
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

import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";
import { resetFrontConfigLogForTests } from "../../../packages/auth/front";

const USER = "00000000-0000-4000-8000-0000000000e1";
const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";
const NAME_GEN = "x-asym-name-generation";
const PREFIX = "x-asym-address-prefix";
const PAYLOAD_SECRET = "unit-test-address-without-id-secret";

let nextId = 0xe_00;

function row(
  tenant: string,
  role: "donor" | "missionary" | "staff",
  staffRole: string | null = null,
) {
  nextId += 1;

  return {
    id: `00000000-0000-4000-8000-${nextId.toString(16).padStart(12, "0")}`,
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
const Q_CARE_A = row(TA, "staff", "member_care");
const Q = [Q_CARE_A];

const network = vi.hoisted(() => {
  const reached: string[] = [];

  const fetchSpy = vi.fn(async (input: unknown) => {
    reached.push(String(input));
    throw new Error("a test reached the network");
  });

  vi.stubGlobal("fetch", fetchSpy);

  return { reached, fetchSpy };
});

const state = vi.hoisted<{
  userId: string | null;
  rows: unknown[];
  sessionReads: number;
  lookups: string[];
}>(() => ({
  userId: null,
  rows: [],
  sessionReads: 0,
  lookups: [],
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: With path routing off, the staff and Studio redirects depend on the fixture's assignment rows and signed-in identity, unavailable from a local cookie.
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => {
        state.sessionReads += 1;

        return {
          data: { user: state.userId ? { id: state.userId } : null },
          error: null,
        };
      },
    },
    rpc: async (fn: string) => {
      if (fn === "caller_is_platform_operator") {
        return { data: false, error: null };
      }

      if (fn !== "current_user_assignments") {
        throw new Error(fn);
      }

      return { data: state.rows, error: null };
    },
  }),
  parseCookieHeader: () => [],
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The ID-addressed route must skip resolve_verified_host even when the supplied host would resolve. Record those calls independently of session reads.
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    rpc: (fn: string, args: { p_host: string }) => {
      if (fn !== "resolve_verified_host") {
        throw new Error(fn);
      }

      state.lookups.push(args.p_host);

      return {
        abortSignal: () =>
          Promise.resolve({
            data: [
              {
                tenant_id: TA,
                site_id: null,
                generation: 7,
                surfaces: ["website", "donor_account", "staff", "missionary"],
                state: "active",
                is_home: true,
              },
            ],
            error: null,
          }),
      };
    },
  }),
}));

const adminModule = await import("../../../apps/admin/proxy");

function forwarded(response: Response, name: string) {
  return response.headers.get(`x-middleware-request-${name}`);
}

function location(response: Response) {
  return response.headers.get("location");
}

beforeEach(() => {
  stubSupabasePublicEnv();
  resetFrontConfigLogForTests();
  state.userId = USER;
  state.rows = P;
  state.sessionReads = 0;
  state.lookups = [];
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("FRONT_STAMP_KEY_PREVIOUS", "");
  vi.stubEnv("PAYLOAD_SECRET", PAYLOAD_SECRET);
  vi.stubEnv("OPERATIONS_NAMES", "ops.example.test");
  vi.stubGlobal("fetch", network.fetchSpy);
});

afterEach(() => {
  vi.unstubAllEnvs();
  deepStrictEqual(network.reached.splice(0), []);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("off: every case above is as today (guards)", () => {
  async function plain(path: string) {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    vi.stubEnv("CORE_APP_BASE_PATH", "");

    return await adminModule.proxy(
      new NextRequest(`http://localhost:3030${path}`, {
        headers: { host: "localhost:3030", [PREFIX]: "", [NAME_GEN]: "6" },
      }),
    );
  }

  it("lands, decides and rewrites with the organization in the address, and reads no name", async () => {
    expect(location(await plain("/gifts"))).toBe(
      "http://localhost:3030/choose-organization?next=%2Fgifts",
    );
    expect(location(await plain(`/${TA}/donors`))).toBe(
      `http://localhost:3030/choose-organization?tenant=${TA}&next=%2Fdonors`,
    );
    const rewrite = await plain(`/${TA}~finance/gifts`);
    expect(rewrite.headers.get("x-middleware-rewrite")).toBe(
      "http://localhost:3030/gifts",
    );
    expect(forwarded(rewrite, PREFIX)).toBe(`/${TA}~finance`);
    expect(forwarded(rewrite, NAME_GEN)).toBeNull();
    expect(location(await plain("/~finance/x"))).toBe(
      "http://localhost:3030/choose-organization?next=%2F%7Efinance%2Fx",
    );
    state.rows = Q;
    expect(location(await plain("/donors"))).toBe(
      `http://localhost:3030/${TA}/donors`,
    );
    expect(state.lookups).toEqual([]);
  });

  it("keeps today's Web Studio entry: organization and assignment, and from", async () => {
    const response = await plain(
      `/web-studio?organization=${TA}&assignment=${P_DEV_A.id}`,
    );

    expect(location(response)).toBe(
      `http://localhost:3030/web-studio/organization?next=%2Fweb-studio&from=${TA}`,
    );
    const role = await plain("/web-studio?role=finance");
    expect(location(role)).toBe(
      "http://localhost:3030/web-studio/organization?next=%2Fweb-studio%3Frole%3Dfinance",
    );
  });
});
