import { NextRequest } from "next/server";
import {
  afterEach,
  beforeEach,
  onTestFinished,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  signWebStudioSelection,
  WEB_STUDIO_TENANT_COOKIE,
} from "../../../../packages/auth/web-studio";

const TA = "00000000-0000-0000-0000-000000000001";
const ROW = "00000000-0000-4000-8000-000000000b01";
const SECRET = "unit-test-web-studio-selection-generation";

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

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Selection needs a signed Studio cookie and verified name headers in one request. The unit runner has no Next request store.
vi.mock("next/headers", () => ({
  cookies: async () => state.cookies,
  headers: async () => state.headers,
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Assignment resolution waits for a Next connection before reading the selection cookie. This test supplies the signed request offline.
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
    await signWebStudioSelection({ tenantId: TA, assignmentId: ROW }, SECRET),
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
              id: ROW,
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

async function readSelection() {
  vi.resetModules();

  const { readWebStudioSelection } =
    await import("../../../../apps/admin/src/cms/web-studio-access");

  return await readWebStudioSelection(async () => []);
}

beforeEach(installSession);

afterEach(() => {
  state.cookies.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("the row a server function must have been rendered for", () => {
  it("carries the name's generation with the switch on (base: none)", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
    state.headers = new Headers({
      "x-asym-name-tenant": TA,
      "x-asym-name-generation": "7",
    });
    await expect(readSelection()).resolves.toEqual({
      kind: "selected",
      tenantId: TA,
      assignmentId: ROW,
      generation: 7,
    });
  });

  it("carries none with the switch off (guard)", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    state.headers = new Headers({ "x-asym-name-generation": "7" });
    await expect(readSelection()).resolves.toEqual({
      kind: "selected",
      tenantId: TA,
      assignmentId: ROW,
    });
  });
});
