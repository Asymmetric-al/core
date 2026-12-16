import { NextRequest } from "next/server";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { SESSION_CACHE_CONTROL } from "../../../packages/database/session-cookie";
import { POST as signOut } from "../../../packages/api/src/auth/signout";
import {
  admitOperationsSignIn,
  admitOperatorArea,
} from "../../../packages/auth/operator-area";

const state = vi.hoisted(() => ({ mockClient: false }));

vi.mock("@supabase/ssr", async (importOriginal) => {
  const real = await importOriginal<typeof import("@supabase/ssr")>();

  return {
    ...real,
    createServerClient: (...args: Parameters<typeof real.createServerClient>) =>
      state.mockClient
        ? ({
            auth: {
              getUser: async () => ({ data: { user: null }, error: null }),
            },
            rpc: async () => ({ data: null, error: null }),
          } as unknown as ReturnType<typeof real.createServerClient>)
        : real.createServerClient(...args),
  };
});

const REF = "example";
const LEGACY = `sb-${REF}-auth-token`;
const SIGNAL = "__Host-asym-session";
const RELEASE_DAY = `${LEGACY}=base64-eyJ9; ${SIGNAL}=orphaned-signal`;

function cleared(response: Response): Map<string, string> {
  const out = new Map<string, string>();

  for (const line of response.headers.getSetCookie()) {
    const [pair, ...attributes] = line.split(";").map((part) => part.trim());
    assert.isDefined(pair);
    const name = pair.slice(0, pair.indexOf("="));

    if (attributes.some((a) => /^max-age=0$/i.test(a))) {
      out.set(name, attributes.join("; ").toLowerCase());
    }
  }

  return out;
}

beforeEach(() => {
  state.mockClient = false;
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", `https://${REF}.supabase.co`);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("E2E_AUTH_BYPASS", "false");
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 204 })),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("AL-2671 N6 PR 1 fix round 1, R6: a path that ends or refuses a session leaves nothing behind, with the module's one cache header", () => {
  it("sign-out over HTTPS clears a pre-release session cookie and an orphaned signal, and answers the module's cache header", async () => {
    const response = await signOut(
      new Request("https://donor.asymmetric.al/api/auth/signout", {
        method: "POST",
        headers: {
          host: "donor.asymmetric.al",
          origin: "https://donor.asymmetric.al",
          cookie: RELEASE_DAY,
        },
      }),
    );

    expect(response.status).toBe(200);
    const clears = cleared(response);
    expect([...clears.keys()].sort()).toEqual([SIGNAL, LEGACY].sort());
    expect(clears.get(LEGACY)).toContain("secure");
    expect(clears.get(LEGACY)).toContain("path=/");
    expect(response.headers.get("cache-control")).toBe(SESSION_CACHE_CONTROL);
  });

  it("addendum 1, A8(a): the operations sign-in page, with the switch on, clears a pre-release session cookie and an orphaned signal", async () => {
    state.mockClient = true;
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");

    const response = await admitOperationsSignIn(
      new NextRequest("https://ops.example.test/login", {
        headers: { host: "ops.example.test", cookie: RELEASE_DAY },
      }),
      { OPERATIONS_NAMES: "ops.example.test" },
    );

    assert.isNotNull(response);
    const clears = cleared(response);
    expect([...clears.keys()].sort()).toEqual([SIGNAL, LEGACY].sort());
    expect(clears.get(LEGACY)).toContain("secure");
  });

  it.each([
    ["the operator area's page, sent to sign in", "/operator", 307],
    ["the operator area's API, answered 401", "/api/operator/mfa", 401],
  ])(
    "%s clears a pre-release session cookie and an orphaned signal with the module's cache header",
    async (_label, path, status) => {
      state.mockClient = true;

      const response = await admitOperatorArea(
        new NextRequest(`https://ops.example.test${path}`, {
          headers: { host: "ops.example.test", cookie: RELEASE_DAY },
        }),
        { OPERATIONS_NAMES: "ops.example.test" },
      );

      expect(response?.status).toBe(status);
      assert.isNotNull(response);
      const clears = cleared(response);
      expect([...clears.keys()].sort()).toEqual([SIGNAL, LEGACY].sort());
      expect(clears.get(LEGACY)).toContain("secure");
      expect(response?.headers.get("cache-control")).toBe(
        SESSION_CACHE_CONTROL,
      );
    },
  );
});
