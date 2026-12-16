import { z } from "zod";
import type { Json } from "@asym/database/types";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH } from "../../../../../packages/api/src/donor-portal";
import { ApiHttpError } from "../../../../../packages/api/src/shared/http-errors";

type Row = Record<string, Json>;

const m = vi.hoisted(() => ({
  ctx: {} as Row,
  writes: [] as { table: string; values: Row }[],
  updateError: null as null | { message: string },
  refresh: vi.fn(),
}));

vi.mock("@asym/auth/context", () => ({
  getAuthContext: async () => m.ctx,
  requestScopeOf: (ctx: Row) => ({
    tenantId: ctx.tenantId,
    assignmentId: "assignment-1",
  }),
  requireAuth: () => undefined,
  requireRole: () => undefined,
  requireCapability: () => undefined,
  requireTenantAdministrator: () => undefined,
  requireRoleClass: () => undefined,
}));

const transport = vi.fn<typeof fetch>();

vi.mock("../../../../../packages/api/src/cms/public/site", () => ({
  readOrganizationGivingHost: async () => "giving.example.test",
}));

vi.mock("../../../../../packages/api/src/donor-portal/service", () => ({
  resolveDonorPortalContext: async () => ({
    profile: { id: "p-1", avatar_url: null },
    donor: { id: "d-1", avatar_url: null },
  }),
  getDonorPortalSnapshot: m.refresh,
}));

const T = "aaaaaaaa-0000-4000-8000-00000000000a";
const U = "dddddddd-0000-4000-8000-00000000000d";

async function patch(body: Row) {
  m.ctx = { userId: U, tenantId: T, profileId: "p-1", role: "donor" };
  transport.mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);

    if (
      url.origin !== "http://127.0.0.1:54321" ||
      request.headers.get("authorization") !== "Bearer test-token" ||
      request.headers.get("x-asym-tenant") !== T ||
      request.headers.get("x-asym-assignment") !== "assignment-1"
    ) {
      throw new Error(`Unexpected scope ${url}`);
    }

    if (
      request.method !== "POST" ||
      url.pathname !== "/rest/v1/rpc/update_donor_portal_profile" ||
      url.search
    ) {
      throw new Error(`Unexpected request ${url}`);
    }

    const args = z
      .looseObject({
        p_profile_patch: z.record(z.string(), z.json()).nullish(),
        p_donor_patch: z.record(z.string(), z.json()).nullish(),
      })
      .parse(await request.json());

    const pPatch = args.p_profile_patch ?? {};
    const dPatch = args.p_donor_patch ?? {};

    if (Object.keys(pPatch).length > 0) {
      m.writes.push({ table: "profiles", values: pPatch });
    }

    if (Object.keys(dPatch).length > 0) {
      m.writes.push({ table: "donors", values: dPatch });
    }

    return m.updateError
      ? Response.json(m.updateError, { status: 400 })
      : Response.json(null);
  });
  vi.stubGlobal("fetch", transport);

  const res = await PATCH(
    new NextRequest("https://app.test/api/donor/portal", {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer test-token",
        "x-asym-role-class": "donor",
      },
      body: JSON.stringify(body),
    }),
  );

  const payload: unknown = await res.json();

  return { status: res.status, body: payload };
}

beforeEach(() => {
  m.writes = [];
  m.updateError = null;
  m.refresh.mockReset();
  vi.spyOn(console, "error").mockReturnValue(undefined);
});

describe("saving donor email preferences when the history refresh fails (AL-2681 WP8c-2 Piece 7b)", () => {
  it("answers a committed save as saved and reports the refresh failure apart", async () => {
    m.refresh.mockRejectedValue(
      new ApiHttpError(503, "Giving history changed while it was read."),
    );
    const r = await patch({ doNotEmail: true, receiptEmailFrequency: "never" });
    const refreshError: unknown = expect.any(String);

    const savedValues: unknown = expect.objectContaining({
      do_not_email: true,
      receipt_email_frequency: "never",
    });

    expect(m.writes).toEqual([
      {
        table: "donors",
        values: savedValues,
      },
    ]);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      portal: null,
      saved: true,
      refreshError,
    });
  });

  it("returns the refreshed portal with the save when the refresh succeeds", async () => {
    m.refresh.mockResolvedValue({ summary: { giftCount: 1 } });
    const r = await patch({ doNotEmail: false });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      portal: {
        summary: { giftCount: 1 },
        organizationWebsiteHost: "giving.example.test",
      },
      saved: true,
    });
  });

  it("still answers an error when the save itself fails, without a refresh", async () => {
    m.updateError = { message: "write refused" };
    const r = await patch({ doNotEmail: true });
    expect(r.status).toBe(500);
    expect(m.refresh).not.toHaveBeenCalled();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected offline request", { cause: result.value });
    }
  }
});
