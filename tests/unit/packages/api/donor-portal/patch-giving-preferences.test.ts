import { donorAssignment, profileTransport } from "./profile-transport";
import type { getDonorPortalSnapshot as readSnapshot } from "../../../../../packages/api/src/donor-portal/service";
import { z } from "zod";
import type { Json } from "@asym/database/types";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDonorPortalPatchHandler } from "../../../../../packages/api/src/donor-portal";
import { donorPortalPatchSchema } from "../../../../../packages/api/src/donor-portal/settings-patch";

type Row = Record<string, Json>;

const m = vi.hoisted(() => ({
  calls: [] as Row[],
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
        request.headers.get("x-asym-tenant") !== T ||
        request.headers.get("x-asym-assignment") !== donorAssignment
      ) {
        throw new Error(
          `Unexpected donor profile request: ${request.method} ${url.pathname}`,
        );
      }

      m.calls.push(z.record(z.string(), z.json()).parse(await request.json()));

      return Response.json(
        { code: "P0002", message: "Donor profile not found" },
        { status: 404 },
      );
    },
  }),
);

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

  return res.status;
}

beforeEach(() => {
  vi.stubGlobal("fetch", transport);
  m.calls = [];
  m.refresh.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a donor's giving-preference save (ISM-07, AL-3339)", () => {
  it("sends only the visibility choice the donor changed, for the command to merge", async () => {
    await patch({ givingPreferences: { defaultAnonymousToRecipient: false } });

    expect(m.calls).toEqual([
      {
        p_tenant_id: T,
        p_profile_patch: {},
        p_donor_patch: {
          giving_preferences: { defaultAnonymousToRecipient: false },
        },
      },
    ]);
  });

  it.each([
    ["a staff-owned key", { causes: [] }],
    ["another staff-owned key", { preferred_channel: "sms" }],
    [
      "a visibility key that is not a boolean",
      { defaultAnonymousToRecipient: "false" },
    ],
    ["a cleared visibility key", { defaultAnonymousToPublic: null }],
  ])(
    "refuses %s before reaching the command",
    async (_label, givingPreferences) => {
      await expect(patch({ givingPreferences })).resolves.toBe(400);
      expect(m.calls).toEqual([]);
    },
  );

  it("accepts each visibility boolean alone or together", () => {
    for (const givingPreferences of [
      {},
      { defaultAnonymousToRecipient: true },
      { defaultAnonymousToPublic: false },
      { defaultAnonymousToRecipient: false, defaultAnonymousToPublic: true },
    ]) {
      expect(donorPortalPatchSchema.parse({ givingPreferences })).toEqual({
        givingPreferences,
      });
    }
  });
});
