import type { Database } from "@asym/database/types";
import type { CookieMethodsServer } from "@supabase/ssr";
import type { SupabaseClientOptions } from "@supabase/supabase-js";
import { z } from "zod";
import { isText } from "../../../../../packages/auth/guards";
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
import { POST } from "../../../../../packages/api/src/invitations/accept";

const h = vi.hoisted(() => ({
  hasSession: true,
  user: true,
  rpc: vi.fn<
    (name: string, body: unknown) => Promise<{ data: unknown; error: unknown }>
  >(),
  createSessionClient: vi.fn(),
  serviceKeyUsed: vi.fn(),
}));

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "acceptance-fixture");
});

afterAll(() => vi.unstubAllEnvs());

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Invitation acceptance must use the invitee session. Record any service-client method lookup before it can issue a query.
vi.mock("@supabase/supabase-js", () => ({
  createClient: () =>
    new Proxy(
      {},
      {
        get: (_target, key) => {
          h.serviceKeyUsed(String(key));
          throw new Error(`service-key client used: ${String(key)}`);
        },
      },
    ),
}));

afterEach(() => {
  vi.unstubAllGlobals();

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected invitation transport", {
        cause: result.value,
      });
    }
  }

  if (h.serviceKeyUsed.mock.calls.length > 0) {
    throw new Error("Invitation acceptance used the service-key client");
  }
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Reject session construction without a credential and verify the initial unscoped headers. An unused SSR client never reaches transport.
vi.mock("@supabase/ssr", async (importOriginal) => {
  const sdk = await importOriginal<typeof import("@supabase/ssr")>();

  return {
    ...sdk,
    createServerClient: (
      url: string,
      key: string,
      options: SupabaseClientOptions<"public"> & {
        cookies: CookieMethodsServer;
      },
    ) => {
      h.createSessionClient(options.global?.headers);

      return sdk.createServerClient<Database>(url, key, options);
    },
  };
});

const transport = vi.fn<typeof fetch>(async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);

  if (
    !h.hasSession ||
    url.origin !== "http://127.0.0.1:54321" ||
    url.search ||
    request.headers.get("authorization") !== "Bearer invitation-fixture" ||
    request.headers.has("x-asym-tenant") ||
    request.headers.has("x-asym-assignment")
  ) {
    throw new Error("Unexpected invitation scope");
  }

  if (request.method === "GET" && url.pathname === "/auth/v1/user") {
    return h.user
      ? Response.json({ id: USER })
      : Response.json({ message: "Signed out" }, { status: 401 });
  }

  if (
    request.method !== "POST" ||
    url.pathname !== "/rest/v1/rpc/accept_membership_invitation"
  ) {
    throw new Error(`Unexpected invitation request ${url.pathname}`);
  }

  const args = z
    .strictObject({ p_selector: z.string(), p_verifier: z.string() })
    .parse(await request.json());

  const { data, error } = await h.rpc("accept_membership_invitation", args);

  return Response.json(error ?? data, { status: error === null ? 200 : 400 });
});

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const USER = "00000000-0000-4000-8000-0000000000b1";
const INV_ID = "00000000-0000-4000-8000-0000000000c1";
const MEM_ID = "00000000-0000-4000-8000-0000000000d1";

function jsonPost(body: unknown, contentType = "application/json") {
  return new NextRequest("https://admin.example.test/api/invitations/accept", {
    method: "POST",
    headers: h.hasSession
      ? {
          "content-type": contentType,
          authorization: "Bearer invitation-fixture",
        }
      : { "content-type": contentType },
    body: isText(body) ? body : JSON.stringify(body),
  });
}

describe("POST /api/invitations/accept", () => {
  beforeEach(() => {
    h.hasSession = true;
    h.user = true;
    h.rpc.mockReset();
    vi.stubGlobal("fetch", transport);
    h.createSessionClient.mockReset();
    h.serviceKeyUsed.mockReset();
  });

  it("refuses requests without a real Supabase session before touching the database", async () => {
    h.hasSession = false;

    const res = await POST(
      jsonPost({ selector: "a".repeat(32), verifier: "b".repeat(43) }),
    );

    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe("no-store");
    await expect(res.json()).resolves.toMatchObject({
      code: "UNAUTHENTICATED",
    });
    expect(h.createSessionClient).not.toHaveBeenCalled();
    expect(h.serviceKeyUsed).not.toHaveBeenCalled();
  });

  it("refuses unauthenticated getUser responses with 401 and no RPC call", async () => {
    const rpc = vi.fn();
    h.user = false;
    h.rpc.mockImplementation(rpc);

    const res = await POST(
      jsonPost({ selector: "a".repeat(32), verifier: "b".repeat(43) }),
    );

    expect(res.status).toBe(401);
    expect(h.createSessionClient).toHaveBeenCalledExactlyOnceWith({
      Authorization: "Bearer invitation-fixture",
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("calls accept_membership_invitation on the caller token with null scope and returns redirectPath", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: {
        invitation_id: INV_ID,
        tenant_id: TENANT,
        membership_id: MEM_ID,
        user_id: USER,
        role: "staff",
        staff_role: "finance",
        is_tenant_admin: false,
        revived: false,
        accepted_at: "2026-11-23T09:00:00.000Z",
      },
      error: null,
    });

    h.rpc.mockImplementation(rpc);

    const selector = "a".repeat(32);
    const verifier = "b".repeat(43);
    const res = await POST(jsonPost({ selector, verifier }));

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(h.createSessionClient).toHaveBeenCalledExactlyOnceWith({
      Authorization: "Bearer invitation-fixture",
    });
    expect(rpc).toHaveBeenCalledWith("accept_membership_invitation", {
      p_selector: selector,
      p_verifier: verifier,
    });
    await expect(res.json()).resolves.toMatchObject({
      invitation_id: INV_ID,
      tenant_id: TENANT,
      membership_id: MEM_ID,
      role: "staff",
      staff_role: "finance",
      redirectPath: `/${TENANT}`,
    });
    expect(h.serviceKeyUsed).not.toHaveBeenCalled();
  });

  it("maps generic refusal (42501), inactive tenant (55000), and duplicate live membership (23505) distinctly", async () => {
    for (const [pgCode, pgMessage, expectedStatus, expectedCode] of [
      [
        "42501",
        "Invitation is invalid or no longer available",
        403,
        "INVITATION_INVALID",
      ],
      [
        "55000",
        "This organization is not currently active and cannot accept invitations",
        409,
        "TENANT_INACTIVE",
      ],
      [
        "23505",
        "You already hold this active membership in this organization",
        409,
        "ALREADY_MEMBER",
      ],
    ] as const) {
      const rpc = vi.fn().mockResolvedValue({
        data: null,
        error: { code: pgCode, message: pgMessage },
      });

      h.rpc.mockImplementation(rpc);

      const res = await POST(
        jsonPost({ selector: "a".repeat(32), verifier: "b".repeat(43) }),
      );

      expect(res.status, pgCode).toBe(expectedStatus);
      await expect(res.json(), pgCode).resolves.toMatchObject({
        code: expectedCode,
      });
    }
  });

  it("maps a worker invitation's refusals distinctly: a worker that already has a login (55006) to 409 WORKER_HAS_LOGIN and a login tied to another person there (21000) to 409 LOGIN_TIED_ELSEWHERE, each with a fixed text and never the database's; READ COMMITTED's 25001 is the generic failure (WP5 rest 2b, invariant 11; red: both are 500)", async () => {
    for (const [pgCode, expectedStatus, expectedCode, text] of [
      [
        "55006",
        409,
        "WORKER_HAS_LOGIN",
        "This worker already has a login. Ask your organization for help.",
      ],
      [
        "21000",
        409,
        "LOGIN_TIED_ELSEWHERE",
        "This account already belongs to another person in this organization. Ask your organization for help.",
      ],
      ["25001", 500, "INVITATION_ACCEPT_FAILED", "Could not accept invitation"],
    ] as const) {
      const rpc = vi.fn().mockResolvedValue({
        data: null,
        error: { code: pgCode, message: "database text" },
      });

      h.rpc.mockImplementation(rpc);

      const res = await POST(
        jsonPost({ selector: "a".repeat(32), verifier: "b".repeat(43) }),
      );

      expect(res.status, pgCode).toBe(expectedStatus);
      expect(res.headers.get("cache-control"), pgCode).toBe("no-store");
      await expect(res.json(), pgCode).resolves.toEqual({
        error: text,
        code: expectedCode,
      });
    }
  });

  it("a worker invitation's acceptance answers its Party and worker with the redirect (WP5 rest 2b, invariant 11; guard)", async () => {
    const PARTY = "00000000-0000-4000-8000-0000000000e1";
    const WORKER = "00000000-0000-4000-8000-0000000000f1";
    h.rpc.mockResolvedValue({
      data: {
        invitation_id: INV_ID,
        tenant_id: TENANT,
        membership_id: MEM_ID,
        user_id: USER,
        role: "missionary",
        staff_role: null,
        is_tenant_admin: false,
        revived: false,
        accepted_at: "2026-11-28T09:00:00.000Z",
        party_id: PARTY,
        assignment_id: WORKER,
      },
      error: null,
    });

    const res = await POST(
      jsonPost({ selector: "a".repeat(32), verifier: "b".repeat(43) }),
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      role: "missionary",
      party_id: PARTY,
      assignment_id: WORKER,
      redirectPath: `/${TENANT}`,
    });
  });

  it.each(["55P03", "40001", "40P01"])(
    "W3 (fix round of 2869): an acceptance stopped by contention (%s: a lock wait, a serialization failure, a deadlock) wrote nothing, so it answers 503 RETRY, no-store, with the busy sentence, never the invalid or the failed answer (red: 500 INVITATION_ACCEPT_FAILED)",
    async (pgCode) => {
      h.rpc.mockResolvedValue({
        data: null,
        error: { code: pgCode, message: "database text" },
      });

      const res = await POST(
        jsonPost({ selector: "a".repeat(32), verifier: "b".repeat(43) }),
      );

      expect(res.status).toBe(503);
      expect(res.headers.get("cache-control")).toBe("no-store");
      await expect(res.json()).resolves.toEqual({
        error: "This organization is busy right now. Try again.",
        code: "RETRY",
      });
    },
  );

  it("refuses malformed JSON and non-JSON media types", async () => {
    const badJson = await POST(jsonPost("{bad", "application/json"));
    expect(badJson.status).toBe(400);

    const wrongType = await POST(jsonPost("selector=1", "text/plain"));
    expect(wrongType.status).toBe(415);
  });
});
