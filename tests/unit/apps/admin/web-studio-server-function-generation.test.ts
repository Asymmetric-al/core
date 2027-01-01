import { NextRequest } from "next/server";
import {
  afterEach,
  beforeEach,
  onTestFinished,
  assert,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  runForWebStudioDocument,
  webStudioServerFunctionRefusal,
} from "../../../../apps/admin/src/cms/web-studio-server-function";

import {
  signWebStudioSelection,
  WEB_STUDIO_TENANT_COOKIE,
} from "../../../../packages/auth/web-studio";
import type { WebStudioSelectionState } from "../../../../apps/admin/src/cms/web-studio-access";

const TA = "00000000-0000-0000-0000-000000000001";
const ROW_A = "00000000-0000-4000-8000-0000000000a1";
const GENERATION = "x-asym-web-studio-generation";

const SECRET = "unit-test-web-studio-server-function-generation";
const USER = "00000000-0000-4000-8000-0000000000c1";

const session = {
  access_token: "studio-test-access",
  refresh_token: "studio-test-refresh",
  expires_at: 4_102_444_800,
  user: { id: USER },
};

const state = {
  headers: new Headers(),
  cookies: new NextRequest("https://admin.example.test/web-studio").cookies,
};

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The server action reads submitted scope claims and a separate signed tenant cookie. Vitest cannot supply Next action request storage.
vi.mock("next/headers", () => ({
  cookies: async () => state.cookies,
  headers: async () => state.headers,
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Resolving the live selection before a server function awaits connection. The test invokes the guard outside a Next action worker.
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  connection: async () => undefined,
}));

async function installSession() {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://studio.example.test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "test-anon-key");
  vi.stubEnv("PAYLOAD_SECRET", SECRET);
  state.cookies.set(
    "__Host-sb-studio-auth-token",
    `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`,
  );
  state.cookies.set(
    WEB_STUDIO_TENANT_COOKIE,
    await signWebStudioSelection({ tenantId: TA, assignmentId: ROW_A }, SECRET),
  );
  const unexpected: string[] = [];
  onTestFinished(() => expect(unexpected).toEqual([]));
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      let request: Request;

      try {
        request = new Request(input, init);
      } catch (error) {
        unexpected.push("Malformed request");
        throw error;
      }

      const call = `${request.method} ${request.url}`;

      if (
        request.headers.get("authorization") ===
        `Bearer ${session.access_token}`
      ) {
        if (call === "GET https://studio.example.test/auth/v1/user") {
          return Response.json(session.user);
        }

        if (
          call ===
          "POST https://studio.example.test/rest/v1/rpc/current_user_organizations"
        ) {
          return Response.json([]);
        }

        if (
          call ===
          "POST https://studio.example.test/rest/v1/rpc/current_user_assignments"
        ) {
          return Response.json([
            {
              id: ROW_A,
              user_id: USER,
              tenant_id: TA,
              updated_at: "r",
              role: "staff",
              staff_role: "development",
              is_tenant_admin: false,
            },
          ]);
        }
      }

      unexpected.push(call);
      throw new Error(`Unexpected request: ${call}`);
    },
  );
}

function claims(generation?: string): Headers {
  const headers = new Headers({
    "x-asym-web-studio-tenant": TA,
    "x-asym-web-studio-assignment": ROW_A,
  });

  if (generation !== undefined) {
    headers.set(GENERATION, generation);
  }

  headers.set("x-asym-name-tenant", TA);
  headers.set("x-asym-name-generation", "7");

  return headers;
}

const SELECTED = {
  kind: "selected",
  tenantId: TA,
  assignmentId: ROW_A,
  generation: 7,
} as const satisfies WebStudioSelectionState;

beforeEach(async () => {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
  await installSession();
});

afterEach(() => {
  state.cookies.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("on: a server function carries the name's generation byte for byte", () => {
  it.each([
    ["6", "6"],
    ["7 and a no-break space", "7\u00A0"],
    ["07", "07"],
    ["7.0", "7.0"],
    ["no generation", undefined],
  ])(
    "refuses %s with scope_mismatch before any handler runs (base: run)",
    async (_label, generation) => {
      expect(webStudioServerFunctionRefusal(claims(generation), SELECTED)).toBe(
        "scope_mismatch",
      );
      state.headers = claims(generation);
      const handler = vi.fn(async () => "ran");

      const refused = await runForWebStudioDocument(
        handler,
        async () => [],
      ).catch((error: unknown) => error);

      expect(handler).not.toHaveBeenCalled();
      assert.instanceOf(refused, Error);
      expect(refused).toHaveProperty(
        "digest",
        expect.stringMatching(/ASYM_WEB_STUDIO_REFUSAL;scope_mismatch/),
      );
    },
  );

  it("runs one with 7 and the cookie's tenant and row (guard)", async () => {
    state.headers = claims("7");
    const handler = vi.fn(async () => "ran");
    await expect(
      runForWebStudioDocument(handler, async () => []),
    ).resolves.toBe("ran");
    expect(handler).toHaveBeenCalledOnce();
  });
});

describe("off: a selection without a generation reads none (guard)", () => {
  it("runs one with tenant and row only, whatever generation the client sends", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");

    for (const generation of [undefined, "6"]) {
      state.headers = claims(generation);
      const handler = vi.fn(async () => "ran");
      await expect(
        runForWebStudioDocument(handler, async () => []),
      ).resolves.toBe("ran");
    }
  });
});
