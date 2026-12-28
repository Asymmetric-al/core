import type { Database } from "@asym/database/types";
import { callerFetch } from "../admin/organization-funds-fixture";
import { isRecord } from "../../../../../packages/api/src/shared/json-coerce";
import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { POST } from "../../../../../packages/api/src/missionary-portal/add-partner";

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const ROW = "00000000-0000-4000-8000-00000000a0a1";
const KEY = "88888888-8888-4888-8888-888888888888";

const h = vi.hoisted(() => ({
  rpc: vi.fn<
    (name: string, args: unknown) => Promise<{ data: unknown; error: unknown }>
  >(),
  serviceKeyUsed: vi.fn(),
}));

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "add-partner-forbidden");
});

afterAll(() => vi.unstubAllEnvs());

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Reject constructing a service client for a caller-only partner command. A client discarded before its RPC makes no request.
vi.mock("@supabase/supabase-js", async (importOriginal) => {
  const sdk = await importOriginal<typeof import("@supabase/supabase-js")>();

  return {
    ...sdk,
    createClient: (...args: Parameters<typeof sdk.createClient<Database>>) => {
      if (args[1] === "add-partner-forbidden") {
        h.serviceKeyUsed();
        throw new Error("Unexpected service-role client");
      }

      return sdk.createClient<Database>(...args);
    },
  };
});

const transport = vi.fn<typeof fetch>();

let roleClass: "missionary" | "donor";

function signIn(role: "missionary" | "donor" = "missionary") {
  roleClass = role;
  const userId = "00000000-0000-4000-9000-000000000001";

  const dispatch = callerFetch(
    {
      userId,
      email: "worker@example.org",
      tenantId: TENANT,
      profileId: userId,
      assignmentId: ROW,
      revision: "1",
      role,
      staffRole: null,
      isTenantAdmin: false,
    },
    async (url, request) => {
      if (url.pathname !== "/rest/v1/rpc/add_partner" || url.search) {
        throw new Error(`Unexpected request ${url}`);
      }

      const { data, error } = await h.rpc(
        url.pathname.slice("/rest/v1/rpc/".length),
        await request.json(),
      );

      return Response.json(error ?? data, {
        status: error === null ? 200 : 400,
      });
    },
    "caller-token",
  );

  transport.mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);

    const read =
      url.pathname === "/auth/v1/user" || url.pathname === "/rest/v1/profiles";

    if (
      url.origin !== "http://127.0.0.1:54321" ||
      request.method !== (read ? "GET" : "POST")
    ) {
      throw new Error(`Unexpected ${request.method} ${url}`);
    }

    return await dispatch(request);
  });
  vi.stubGlobal("fetch", transport);
}

const PARTNER = {
  name: "Partner Pat",
  phone: "",
  type: "Individual",
  frequency: "Monthly",
  location: "Kampala",
};

function partnerRequest(body: unknown, key: string | null = KEY) {
  const headers = new Headers({
    authorization: "Bearer caller-token",
    "x-asym-role-class": roleClass,
    "content-type": "application/json",
    "sec-fetch-site": "same-origin",
  });

  if (key) {
    headers.set("idempotency-key", key);
  }

  return new NextRequest("http://localhost/api/missionary/donors", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

describe("POST /api/missionary/donors (Add Partner; AL-2678 WP5 rest, D-16 ruling item 7): public.add_partner on the caller's token with the request's scope, nothing of tenant, owner, assignment, Party or profile from the body, refusals in plain words; the database is the authority (issue-2678/add-partner)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    signIn();
  });

  it.each(["Person", "Church", "Organization", "Individual"])(
    "calls add_partner for %s on the caller's token with the request's tenant, the submission key and the partner (no e-mail), and answers 201 with the pair (fix round F1 rule 2; red: an e-mail is required)",
    async (type) => {
      h.rpc.mockResolvedValue({
        data: {
          donorId: "d-1",
          partyId: "p-1",
          commandLogId: "l-1",
          duplicate: false,
        },
        error: null,
      });

      const response = await POST(partnerRequest({ ...PARTNER, type }));

      expect(response.status).toBe(201);
      await expect(response.json()).resolves.toMatchObject({
        donorId: "d-1",
        partyId: "p-1",
        duplicate: false,
      });
      const args: unknown = h.rpc.mock.calls[0]?.[1];
      assert(isRecord(args));
      expect(args).toHaveProperty("p_request_id", expect.any(String));
      expect(h.rpc).toHaveBeenCalledWith("add_partner", {
        p_tenant_id: TENANT,
        p_idempotency_key: KEY,
        p_name: "Partner Pat",
        p_phone: null,
        p_type: type,
        p_frequency: "Monthly",
        p_location: "Kampala",
        p_request_id: args.p_request_id,
      });
      expect(h.serviceKeyUsed).not.toHaveBeenCalled();
    },
  );

  it("answers 200 with the original pair for a retried submission", async () => {
    h.rpc.mockResolvedValue({
      data: {
        donorId: "d-1",
        partyId: "p-1",
        commandLogId: "l-1",
        duplicate: true,
      },
      error: null,
    });

    const response = await POST(partnerRequest(PARTNER));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ duplicate: true });
  });

  it.each([
    ["tenantId", "00000000-0000-4000-8000-0000000000b1"],
    ["tenant_id", "00000000-0000-4000-8000-0000000000b1"],
    ["missionaryId", "00000000-0000-4000-8000-0000000000c1"],
    ["ownerId", "00000000-0000-4000-8000-0000000000c1"],
    ["assignmentId", "00000000-0000-4000-8000-0000000000c1"],
    ["partyId", "00000000-0000-4000-8000-0000000000d1"],
    ["profileId", "00000000-0000-4000-8000-0000000000e1"],
    ["email", "pat@example.test"],
    ["givingPreferences", { defaultAnonymousToRecipient: true }],
    ["defaultAnonymousToRecipient", true],
  ])(
    "refuses a body that carries %s (400) and calls nothing (fix round F1 rule 2 and F7 item 2: no e-mail, and no request sets the preference)",
    async (field, value) => {
      const response = await POST(
        partnerRequest({ ...PARTNER, [field]: value }),
      );

      expect(response.status).toBe(400);
      expect(h.rpc).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["is not a UUID", "not-a-key"],
    ["is missing", null],
  ])(
    "refuses a submission key that %s (400) and calls nothing",
    async (_case, key) => {
      const response = await POST(partnerRequest(PARTNER, key));

      expect(response.status).toBe(400);
      expect(h.rpc).not.toHaveBeenCalled();
    },
  );

  it("refuses a request without a session (401) and calls nothing", async () => {
    const unsigned = new NextRequest("http://localhost/api/missionary/donors", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": KEY,
      },
      body: JSON.stringify(PARTNER),
    });

    const response = await POST(unsigned);

    expect(response.status).toBe(401);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("refuses a caller whose assignment is not a missionary's before any call", async () => {
    signIn("donor");

    const response = await POST(partnerRequest(PARTNER));

    expect(response.status).toBe(403);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["42501", null, 403],
    ["22023", null, 400],
    ["XX000", null, 500],
    ["23505", null, 500],
  ])(
    "maps the command's %s (hint %s) to %i, in plain words; a unique violation that is not the key is a server error (fix round F1 rule 5)",
    async (code, hint, status) => {
      h.rpc.mockResolvedValue({
        data: null,
        error: { code, hint, message: "tenant_guard: internal detail" },
      });

      const response = await POST(partnerRequest(PARTNER));
      const body: unknown = await response.json();

      expect(response.status).toBe(status);
      expect(JSON.stringify(body)).not.toContain("tenant_guard");
      expect(JSON.stringify(body)).not.toContain("This form was already used");
    },
  );

  it("answers a true key conflict (23505 with the hint add_partner_key) 409 with the form's words, and no other failure with them (fix round F1 rule 5; red: the key's old words)", async () => {
    h.rpc.mockResolvedValue({
      data: null,
      error: {
        code: "23505",
        hint: "add_partner_key",
        message:
          "tenant_guard: this submission key was used for another partner",
      },
    });

    const response = await POST(partnerRequest(PARTNER));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error:
        "This form was already used for a different partner. Press Add Partner again.",
    });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();

  if (h.serviceKeyUsed.mock.calls.length) {
    throw new Error("Unexpected service client");
  }

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected offline request", { cause: result.value });
    }
  }
});
