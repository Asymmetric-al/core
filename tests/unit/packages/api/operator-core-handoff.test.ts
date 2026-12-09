import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  session: vi.fn(),
  generate: vi.fn(),
  lease: vi.fn(),
}));
vi.mock(
  "../../../../packages/api/src/shared/request-session-client",
  async (original) => ({
    ...(await original<
      typeof import("../../../../packages/api/src/shared/request-session-client")
    >()),
    createRequestSessionClient: h.session,
  }),
);
vi.mock("../../../../packages/api/src/auth/auth-links", () => ({
  generateProviderToken: h.generate,
}));
vi.mock("../../../../packages/api/src/identity/protected-links", () => ({
  takeLinkIssuanceLease: h.lease,
  releaseLinkIssuanceLease: vi.fn(),
}));
import { POST } from "../../../../packages/api/src/operator/core-handoff";

const tenantId = crypto.randomUUID();
const targetId = crypto.randomUUID();
const operatorId = crypto.randomUUID();
const email = "alex@missions.org";
function call(kind: string, admitted = true, valid = true, newLogin = false) {
  vi.stubEnv("OPERATIONS_NAMES", "ops.asymmetric.al");
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
  const rpc = vi.fn(async (name: string) => {
    if (name === "platform_operator_session")
      return {
        data: admitted ? { operator_id: operatorId } : null,
        error: null,
      };
    if (!valid) return { data: null, error: { code: "42501" } };
    if (name === "operator_handoff_target")
      return {
        data: {
          surface: "staff",
          email,
          user_id: newLogin ? null : targetId,
          invitation_selector: kind === "invitation" ? "i".repeat(32) : null,
        },
        error: null,
      };
    return {
      data: { host: "admin.core.org", expires_at: "2026-01-01T00:15:00Z" },
      error: null,
    };
  });
  h.session.mockResolvedValue({
    auth: { getUser: async () => ({ data: { user: { id: operatorId } } }) },
    rpc,
  });
  h.generate.mockResolvedValue({
    userId: targetId,
    email,
    tokenHash: "provider-only",
  });
  h.lease.mockResolvedValue("leased");
  return POST(
    new NextRequest("https://internal-proxy.local/api/operator/core-handoff", {
      method: "POST",
      headers: {
        host: "ops.asymmetric.al",
        origin: "https://ops.asymmetric.al",
        authorization: "Bearer fixture",
        "content-type": "application/json",
      },
      body: JSON.stringify({ tenantId, targetId, kind, email }),
    }),
  );
}
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});
it.each(["invitation", "recovery"])(
  "returns only a Core protected %s URL in an uncached response",
  async (kind) => {
    const response = await call(kind);
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({
      url: expect.stringMatching(
        /^https:\/\/admin\.core\.org\/auth\/link\/[\w-]{43}#v1\.[\w-]{43}$/,
      ),
    });
  },
);
it.each([
  [false, true],
  [true, false],
])(
  "refuses inadmissible session or tenant target before provider issuance",
  async (session, target) => {
    expect((await call("recovery", session, target)).status).toBe(403);
    expect(h.generate).not.toHaveBeenCalled();
  },
);

it("prepares a new first administrator's account without sending mail", async () => {
  expect((await call("invitation", true, true, true)).status).toBe(201);
  expect(h.generate).toHaveBeenCalledExactlyOnceWith("signup", email, null);
});
