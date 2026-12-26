import { getDemoDonorPortalSnapshot } from "../../../../../packages/api/src/donor-portal/demo-snapshot";
import { donorAssignment, profileTransport } from "./profile-transport";
import type { getDonorPortalSnapshot as readSnapshot } from "../../../../../packages/api/src/donor-portal/service";
import { z } from "zod";
import type { Json } from "@asym/database/types";
import { NextRequest } from "next/server";
import type { Mock } from "vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDonorPortalPatchHandler } from "../../../../../packages/api/src/donor-portal";
import { ApiHttpError } from "../../../../../packages/api/src/shared/http-errors";

type Row = Record<string, Json>;

interface ProfileState {
  writes: { table: string; values: Row }[];
  updateError: null | { code?: string; hint?: string; message: string };
  refresh: Mock<typeof readSnapshot>;
}

const m = vi.hoisted((): ProfileState => ({
  writes: [],
  updateError: null,
  refresh: vi.fn<typeof readSnapshot>(),
}));

const PATCH = createDonorPortalPatchHandler({
  refresh: m.refresh,
  readHost: async () => "giving.example.test",
});

const transport = vi.fn<typeof fetch>();

const T = "aaaaaaaa-0000-4000-8000-00000000000a";
const U = "dddddddd-0000-4000-8000-00000000000d";

async function patch(body: Row, headers: Record<string, string> = {}) {
  transport.mockImplementation(
    profileTransport({
      userId: U,
      tenantId: T,
      profile: { id: "p-1" },
      donor: { id: "d-1" },
      email: "donor@example.test",
      command: async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);

        if (
          url.origin !== "http://127.0.0.1:54321" ||
          request.headers.get("authorization") !== "Bearer test-token" ||
          request.headers.get("x-asym-tenant") !== T ||
          request.headers.get("x-asym-assignment") !== donorAssignment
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
      },
    }),
  );
  vi.stubGlobal("fetch", transport);

  const res = await PATCH(
    new NextRequest("https://app.test/api/donor/portal", {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer test-token",
        "x-asym-role-class": "donor",
        ...headers,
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
    const r = await patch({ newsOptOut: true, receiptEmailFrequency: "never" });
    const refreshError: unknown = expect.any(String);

    const savedValues: unknown = expect.objectContaining({
      news_opt_out: true,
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
    const snapshot = getDemoDonorPortalSnapshot(T);

    const saved = {
      ...snapshot,
      summary: { ...snapshot.summary, giftCount: 1 },
    };

    m.refresh.mockResolvedValue(saved);
    const r = await patch({ newsOptOut: false });
    expect(r.status).toBe(200);
    expect(m.refresh.mock.calls[0]?.[0]).toMatchObject({
      profileId: "p-1",
      tenantId: T,
      loginEmail: "donor@example.test",
    });
    expect(r.body).toEqual({
      portal: {
        ...saved,
        summary: { ...snapshot.summary, giftCount: 1 },
        organizationWebsiteHost: "giving.example.test",
      },
      saved: true,
    });
  });

  it("keeps the saved snapshot readable by tabs that predate pledge methods", async () => {
    const snapshot = getDemoDonorPortalSnapshot(T);

    const offline = {
      id: "pledge:Card",
      label: "Card",
      source: "pledge" as const,
      stripeManaged: false,
      recurringGiftIds: ["offline-1"],
    };

    const paymentMethods = [...snapshot.paymentMethods, offline];
    m.refresh.mockResolvedValue({ ...snapshot, paymentMethods });

    const older = await patch({ newsOptOut: false });
    expect(older.body).toMatchObject({
      saved: true,
      portal: { paymentMethods: snapshot.paymentMethods },
    });

    const current = await patch(
      { newsOptOut: false },
      { "x-asym-pledge-methods": "1" },
    );

    expect(current.body).toMatchObject({
      saved: true,
      portal: { paymentMethods },
    });
  });

  it("refuses a request that carries do-not-email, and writes nothing", async () => {
    const r = await patch({ doNotEmail: true });
    expect(r.status).toBe(400);
    expect(m.writes).toEqual([]);
    expect(m.refresh).not.toHaveBeenCalled();
  });

  it("says that nothing was saved when the giving record has no address", async () => {
    m.updateError = {
      code: "22023",
      hint: "no_email_address",
      message: "update_donor_portal_profile: no email address for this donor",
    };
    const r = await patch({ newsOptOut: true });
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({
      code: "no_email_address",
      error:
        "We can’t find one email address for your giving record, so this choice can’t be saved.",
    });
    expect(m.refresh).not.toHaveBeenCalled();
  });

  it("still answers an error when the save itself fails, without a refresh", async () => {
    m.updateError = { message: "write refused" };
    const r = await patch({ newsOptOut: true });
    expect(r.status).toBe(500);
    expect(m.refresh).not.toHaveBeenCalled();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected offline request", { cause: result.value });
    }
  }
});
