import { donorAssignment, profileTransport } from "./profile-transport";
import type { getDonorPortalSnapshot as readSnapshot } from "../../../../../packages/api/src/donor-portal/service";
import { z } from "zod";
import type { Json } from "@asym/database/types";
import { NextRequest } from "next/server";
import type { Mock } from "vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDonorPortalPatchHandler } from "../../../../../packages/api/src/donor-portal";

type Row = Record<string, Json>;

type RpcError = { code?: string; hint?: string; message: string };

interface ProfileState {
  calls: Row[];
  updateError: null | RpcError;
  refresh: Mock<typeof readSnapshot>;
}

const m = vi.hoisted((): ProfileState => ({
  calls: [],
  updateError: null,
  refresh: vi.fn<typeof readSnapshot>(),
}));

const PATCH = createDonorPortalPatchHandler({ refresh: m.refresh });

const T = "aaaaaaaa-0000-4000-8000-00000000000a";
const U = "dddddddd-0000-4000-8000-00000000000d";

const transport = vi.fn<typeof fetch>(
  profileTransport({
    userId: U,
    tenantId: T,
    profile: { id: "p-1" },
    donor: { id: "d-1" },
    command: async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);

      if (
        request.method !== "POST" ||
        url.pathname !== "/rest/v1/rpc/update_donor_portal_profile" ||
        url.search ||
        request.headers.get("x-asym-tenant") !== T ||
        request.headers.get("x-asym-assignment") !== donorAssignment
      ) {
        throw new Error(
          `Unexpected donor profile request: ${request.method} ${url.pathname}`,
        );
      }

      const args = z.record(z.string(), z.json()).parse(await request.json());
      m.calls.push(args);

      return m.updateError
        ? Response.json(m.updateError, { status: 404 })
        : Response.json(null);
    },
  }),
);

function checkTransport() {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected donor profile transport", {
        cause: result.value,
      });
    }
  }
}

async function patch(body: Row) {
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
  vi.stubGlobal("fetch", transport);
  m.calls = [];
  m.updateError = null;
  m.refresh.mockReset();
  vi.spyOn(console, "error").mockReturnValue(undefined);
});

afterEach(checkTransport);

describe("a donor profile save for a login whose profile row is gone (AL-2671 lane A4, audit C1 #8)", () => {
  it("answers the command's typed profile_not_found refusal as its own not-found answer", async () => {
    m.updateError = {
      code: "P0002",
      hint: "profile_not_found",
      message: "Profile not found for this account",
    };
    const r = await patch({ firstName: "Ada" });

    const expectedPatch: unknown = expect.objectContaining({
      first_name: "Ada",
    });

    expect(m.calls).toEqual([
      expect.objectContaining({
        p_tenant_id: T,
        p_profile_patch: expectedPatch,
      }),
    ]);
    const requestId: unknown = expect.any(String);
    expect(r).toEqual({
      status: 404,
      body: {
        error: "Your account profile was not found. Nothing was saved.",
        code: "profile_not_found",
        requestId,
      },
    });
    expect(m.refresh).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });

  it("keeps the donor-record answer for a not-found refusal without that hint", async () => {
    m.updateError = { code: "P0002", message: "Donor profile not found" };
    const r = await patch({ newsOptOut: true });
    const requestId: unknown = expect.any(String);
    expect(r).toEqual({
      status: 404,
      body: { error: "Donor profile not found", requestId },
    });
    expect(m.refresh).not.toHaveBeenCalled();
  });
});
