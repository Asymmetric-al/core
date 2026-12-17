import { NextRequest } from "next/server";
import { afterEach, assert, expect, test, vi } from "vitest";
import { z } from "zod";
import { openWithVerifier } from "../../../../packages/api/src/auth/link-seal";
import { POST } from "../../../../packages/api/src/operator/core-handoff";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "handoff-lease-fixture");
});

const transportErrors: unknown[] = [];

const h = vi.hoisted(() => ({
  generate: vi.fn(),
  rpc: vi.fn<
    (
      name: string,
      args: unknown,
    ) => Promise<{ data: unknown; error: { code: string } | null }>
  >(),
}));

const tenantId = crypto.randomUUID();
const targetId = crypto.randomUUID();
const operatorId = crypto.randomUUID();
const email = "alex@missions.org";

function call(kind: string, admitted = true, valid = true, newLogin = false) {
  vi.stubEnv("SUPABASE_SECRET_KEY", "handoff-provider");
  vi.stubEnv("OPERATIONS_NAMES", "ops.asymmetric.al");
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");

  const rpc = h.rpc.mockImplementation(async (name: string) => {
    if (name === "platform_operator_session") {
      return {
        data: admitted ? { operator_id: operatorId } : null,
        error: null,
      };
    }

    if (!valid) {
      return { data: null, error: { code: "42501" } };
    }

    if (name === "operator_handoff_target") {
      return {
        data: {
          surface: "staff",
          email,
          user_id: newLogin ? null : targetId,
          invitation_selector: kind === "invitation" ? "i".repeat(32) : null,
        },
        error: null,
      };
    }

    return {
      data: { host: "admin.core.org", expires_at: "2026-01-01T00:15:00Z" },
      error: null,
    };
  });

  const lease = crypto.randomUUID();
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        const request = new Request(input, init);
        const url = new URL(request.url);
        const token = request.headers.get("authorization");

        if (url.origin !== "http://127.0.0.1:54321") {
          throw new Error("Unexpected handoff origin");
        }

        if (
          token === "Bearer fixture" &&
          request.method === "GET" &&
          url.pathname === "/auth/v1/user"
        ) {
          return Response.json({ id: operatorId });
        }

        if (
          token === "Bearer handoff-provider" &&
          request.headers.get("apikey") === "handoff-provider" &&
          request.method === "POST" &&
          url.pathname === "/auth/v1/admin/generate_link" &&
          !url.search
        ) {
          const body = z
            .discriminatedUnion("type", [
              z.strictObject({
                type: z.literal("signup"),
                email: z.literal(email),
                password: z.string().min(1),
              }),
              z.strictObject({
                type: z.literal("recovery"),
                email: z.literal(email),
              }),
            ])
            .parse(await request.json());

          h.generate(
            body.type,
            body.email,
            request.headers.get("sb-forwarded-for"),
          );

          return Response.json({
            id: targetId,
            email,
            hashed_token: "provider-only",
          });
        }

        if (
          request.method !== "POST" ||
          !url.pathname.startsWith("/rest/v1/rpc/")
        ) {
          throw new Error("Unexpected handoff operation");
        }

        const name = url.pathname.slice("/rest/v1/rpc/".length);
        const args = z.record(z.string(), z.json()).parse(await request.json());

        if (
          token === "Bearer handoff-lease-fixture" &&
          args.p_account === email
        ) {
          if (name === "take_link_issuance_lease") {
            return Response.json(lease);
          }

          if (
            name === "release_link_issuance_lease" &&
            args.p_token === lease
          ) {
            return Response.json(null);
          }
        }

        if (
          token !== "Bearer fixture" ||
          ![
            "platform_operator_session",
            "operator_handoff_target",
            "issue_operator_handoff",
          ].includes(name) ||
          request.headers.has("x-asym-tenant") ||
          request.headers.has("x-asym-assignment")
        ) {
          throw new Error(`Unexpected handoff RPC: ${name}`);
        }

        const result = await rpc(name, args);

        return result.error
          ? Response.json(result.error, { status: 403 })
          : Response.json(result.data);
      } catch (error) {
        transportErrors.push(error);
        throw error;
      }
    },
  );

  return POST(
    new NextRequest("https://internal-proxy.local/api/operator/core-handoff", {
      method: "POST",
      headers: {
        host: "ops.asymmetric.al",
        origin: "https://ops.asymmetric.al",
        authorization: "Bearer fixture",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        tenantId: tenantId.toUpperCase(),
        targetId: targetId.toUpperCase(),
        kind,
        email,
      }),
    }),
  );
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();

  if (transportErrors.length > 0) {
    throw new AggregateError(
      transportErrors.splice(0),
      "Unexpected handoff transport",
    );
  }
});

test.each(["invitation", "recovery"])(
  "returns only a Core protected %s URL in an uncached response",
  async (kind) => {
    const response = await call(kind);
    expect(response.status).toBe(201);
    expect(h.generate).toHaveBeenCalledTimes(kind === "invitation" ? 0 : 1);
    expect(response.headers.get("cache-control")).toContain("no-store");

    const handoffUrl: unknown = expect.stringMatching(
      /^https:\/\/admin\.core\.org\/auth\/link\/[\w-]{43}#v1\.[\w-]{43}$/,
    );

    await expect(response.json()).resolves.toEqual({
      url: handoffUrl,
    });
  },
);

test.each([
  [false, true],
  [true, false],
])(
  "refuses inadmissible session or tenant target before provider issuance",
  async (session, target) => {
    expect((await call("recovery", session, target)).status).toBe(403);
    expect(h.generate).not.toHaveBeenCalled();
  },
);

test("prepares a new first administrator's account without sending mail", async () => {
  expect((await call("invitation", true, true, true)).status).toBe(201);
  expect(h.generate).toHaveBeenCalledExactlyOnceWith("signup", email, null);
});

test("opens a handoff issued with uppercase UUIDs using the database tenant ID", async () => {
  const response = await call("recovery");
  expect(response.status).toBe(201);
  const handoff = z.object({ url: z.string() }).parse(await response.json());
  const url = new URL(handoff.url);
  const selector = url.pathname.split("/").at(-1);
  assert.isDefined(selector);

  const verifier = url.hash.slice("#v1.".length);
  const ids = { p_tenant_id: tenantId, p_target_id: targetId };
  expect(h.rpc).toHaveBeenCalledWith(
    "operator_handoff_target",
    expect.objectContaining(ids),
  );
  expect(h.rpc).toHaveBeenCalledWith(
    "issue_operator_handoff",
    expect.objectContaining(ids),
  );

  const issued = h.rpc.mock.calls.find(
    ([name]) => name === "issue_operator_handoff",
  );

  assert.isDefined(issued);

  const args = z.object({ p_sealed: z.string() }).parse(issued[1]);

  expect(
    openWithVerifier(Buffer.from(args.p_sealed.slice(2), "hex"), verifier, {
      tenantId,
      nameGeneration: 0,
      surface: "staff",
      kind: "recovery",
      selector,
    }),
  ).toBe("provider-only");
});
