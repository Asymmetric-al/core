import { z } from "zod";
import { NextRequest } from "next/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { mergeHistoryYearOptions } from "../../../../../apps/donor/app/(dashboard)/donor-dashboard/history/history-year-options";
import { buildDonorPortalSnapshot } from "../../../../../packages/api/src/donor-portal/model";
import { getDonorPortalSnapshot } from "../../../../../packages/api/src/donor-portal/service";
import {
  buildDonorProfileSettingsPatch,
  buildProfileFormState,
} from "../../../../../packages/api/src/donor-portal/settings-patch";

import type * as ServiceModule from "../../../../../packages/api/src/donor-portal/service";
import type { Json } from "@asym/database/types";
import { PATCH } from "../../../../../packages/api/src/donor-portal";

type DonorContext = {
  userId: string;
  tenantId: string;
  profileId: string;
  role: "donor";
};

const seams = vi.hoisted(() => {
  const ctx: Partial<DonorContext> = {};

  return {
    ctx,
    sessionRpc: vi.fn<
      (
        name: string,
        args: { p_profile_patch?: object },
      ) => Promise<{
        data:
          | boolean
          | { tenant_id: string; donor_id: string; profile_id: string }
          | null;
        error: { code: string; hint: string; message: string } | null;
      }>
    >(),
    profile: {
      id: "profile-1",
      first_name: "Mary Ann",
      last_name: "Lee",
      full_name: "Mary Ann Lee",
      display_name: null,
      email: "maryann@example.test",
      phone: "+1-555-0100",
      avatar_url: null,
    },
    donor: {
      id: "donor-1",
      tenant_id: "11111111-1111-4111-8111-111111111111",
      name: "The Lee Household",
      avatar_url: null,
    },
  };
});

vi.mock("@asym/auth/context", () => ({
  getAuthContext: async () => seams.ctx,
  requestScopeOf: (ctx: DonorContext) => ({
    tenantId: ctx.tenantId,
    userId: ctx.userId,
    assignmentId: "donor-assignment",
  }),
  requireAuth: () => undefined,
  requireCapability: () => undefined,
  requireTenantAdministrator: () => undefined,
  requireRoleClass: () => undefined,
  hasContextRoleClass: () => true,
}));

vi.mock(
  "../../../../../packages/api/src/donor-portal/service",
  async (importOriginal) => {
    const actual = await importOriginal<typeof ServiceModule>();

    return {
      ...actual,
      resolveDonorPortalContext: async () => ({
        profile: seams.profile,
        donor: seams.donor,
        loginId: "user-1",
      }),
      readCurrentDonorAvatarState: async () => ({
        state: "none" as const,
        url: null,
      }),
      getDonorPortalSnapshot: vi.fn(actual.getDonorPortalSnapshot),
    };
  },
);

const transport = vi.fn<typeof fetch>(async (input, init) => {
  const request = new Request(input, init);

  if (new URL(request.url).origin !== process.env.NEXT_PUBLIC_SUPABASE_URL) {
    throw new Error("Unexpected database destination");
  }

  const { pathname } = new URL(request.url);
  const name = pathname.slice("/rest/v1/rpc/".length);

  if (
    request.method !== "POST" ||
    !pathname.startsWith("/rest/v1/rpc/") ||
    ![
      "resolve_signed_in_media_access",
      "admit_donor_avatar_finalize",
      "update_donor_portal_profile",
    ].includes(name) ||
    request.headers.get("authorization") !== "Bearer test-token" ||
    request.headers.get("x-asym-tenant") !== TENANT ||
    request.headers.get("x-asym-assignment") !== "donor-assignment"
  ) {
    throw new Error(`Unexpected profile request ${pathname}`);
  }

  const args = z
    .looseObject({ p_profile_patch: z.looseObject({}).optional() })
    .parse(await request.json());

  const { data, error } = await seams.sessionRpc(name, args);

  return Response.json(error ?? data, { status: error === null ? 200 : 400 });
});

beforeEach(() => {
  vi.stubEnv("PUBLIC_RELEASES_ENABLED", "false");
  vi.stubGlobal("fetch", transport);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected profile request", { cause: result.value });
    }
  }
});

const TENANT = "11111111-1111-4111-8111-111111111111";
const ASSET = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const baseProfile = {
  id: "profile-1",
  email: "maryann@example.test",
  first_name: "Mary Ann",
  last_name: "Lee",
  full_name: "Mary Ann Lee",
  display_name: null,
  phone: "+1-555-0100",
  avatar_url: null,
};

const baseDonor = {
  id: "donor-1",
  tenant_id: TENANT,
  missionary_id: null,
  name: "The Lee Household",
  email: "maryann@example.test",
  phone: "+1-555-0100",
  mobile: null,
  preferred_contact: "email",
  avatar_url: null,
  location: null,
  status: "active",
  giving_preferences: {},
  total_given: null,
  first_gift_date: null,
  last_gift_date: null,
  last_gift_amount: null,
  gift_count: null,
  frequency: null,
  joined_date: null,
  receipt_email_frequency: "per_gift",
  default_update_frequency: null,
  preferred_language: "en",
  do_not_contact: false,
  do_not_email: false,
  has_active_pledge: false,
};

function savedPortalSnapshot() {
  return buildDonorPortalSnapshot({
    profile: baseProfile,
    donor: baseDonor,
    donations: [],
    pledges: [],
    feedPreferences: null,
  });
}

describe("Audit 3 H3 + M5: donor structured name separation and atomic settings save", () => {
  beforeEach(() => {
    vi.mocked(getDonorPortalSnapshot).mockResolvedValue(savedPortalSnapshot());
    seams.ctx = {
      userId: "user-1",
      tenantId: TENANT,
      profileId: "profile-1",
      role: "donor",
    };
    seams.sessionRpc.mockReset();
    seams.sessionRpc.mockImplementation(async (fn: string) => {
      if (fn === "admit_donor_avatar_finalize") {
        return { data: null, error: null };
      }

      if (fn === "resolve_signed_in_media_access") {
        return { data: true, error: null };
      }

      if (fn === "update_donor_portal_profile") {
        return {
          data: {
            tenant_id: TENANT,
            donor_id: "donor-1",
            profile_id: "profile-1",
          },
          error: null,
        };
      }

      return { data: null, error: null };
    });
  });

  it("exposes structured personal firstName/lastName separately from tenant donor.name and prefills settings without splitting donor label", () => {
    const snapshot = buildDonorPortalSnapshot({
      profile: baseProfile,
      donor: baseDonor,
      donations: [],
      pledges: [],
      feedPreferences: null,
    });

    expect(snapshot.profile.firstName).toBe("Mary Ann");
    expect(snapshot.profile.lastName).toBe("Lee");
    expect(snapshot.donor.name).toBe("The Lee Household");

    const prefill = buildProfileFormState(snapshot.profile);
    expect(prefill).toEqual({
      firstName: "Mary Ann",
      lastName: "Lee",
      email: "maryann@example.test",
      phone: "+1-555-0100",
      avatarUrl: "",
    });
  });

  it("sends only dirty fields on phone-only edits for multi-word given names, mononyms, and distinct donor labels", () => {
    const multiWordBaseline = buildProfileFormState({
      firstName: "Mary Ann",
      lastName: "Lee",
      displayName: "The Lee Household",
      email: "maryann@example.test",
      phone: "+1-555-0100",
      avatarUrl: null,
    });

    const multiWordResult = buildDonorProfileSettingsPatch(
      { ...multiWordBaseline, phone: "+1-555-0199" },
      multiWordBaseline,
    );

    expect(multiWordResult).toEqual({
      ok: true,
      patch: { phone: "+1-555-0199" },
    });

    const mononymBaseline = buildProfileFormState({
      firstName: "Cher",
      lastName: null,
      displayName: "Cher",
      email: "cher@example.test",
      phone: "",
      avatarUrl: null,
    });

    expect(mononymBaseline.firstName).toBe("Cher");
    expect(mononymBaseline.lastName).toBe("");

    const mononymResult = buildDonorProfileSettingsPatch(
      { ...mononymBaseline, phone: "+1-555-0222" },
      mononymBaseline,
    );

    expect(mononymResult).toEqual({
      ok: true,
      patch: { phone: "+1-555-0222" },
    });
  });

  it("commits combined profile, donor, and avatar changes in one atomic update_donor_portal_profile RPC and surfaces rollback errors cleanly", async () => {
    const res = await PATCH(
      new NextRequest("https://app.test/api/donor/portal", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer test-token",
        },
        body: JSON.stringify({
          phone: "+1-555-0999",
          avatarUrl: `/api/media/${ASSET}`,
        }),
      }),
    );

    expect(res.status).toBe(200);
    expect(seams.sessionRpc).toHaveBeenCalledWith(
      "update_donor_portal_profile",
      {
        p_tenant_id: TENANT,
        p_profile_patch: { phone: "+1-555-0999" },
        p_donor_patch: {
          phone: "+1-555-0999",
          avatar_asset_id: ASSET,
        },
      },
    );
    expect(seams.sessionRpc).not.toHaveBeenCalledWith(
      "set_donor_avatar",
      expect.anything(),
    );

    seams.sessionRpc.mockReset();
    seams.sessionRpc.mockImplementation(async (fn: string) => {
      if (fn === "admit_donor_avatar_finalize") {
        return { data: null, error: null };
      }

      if (fn === "resolve_signed_in_media_access") {
        return { data: true, error: null };
      }

      if (fn === "update_donor_portal_profile") {
        return {
          data: null,
          error: {
            code: "22023",
            hint: "invalid_avatar_asset",
            message: "avatar asset is not a ready upload",
          },
        };
      }

      return { data: null, error: null };
    });

    const rolledBack = await PATCH(
      new NextRequest("https://app.test/api/donor/portal", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer test-token",
        },
        body: JSON.stringify({
          phone: "+1-555-0888",
          avatarUrl: `/api/media/${ASSET}`,
        }),
      }),
    );

    expect(rolledBack.status).toBe(400);
  });

  it("Audit C1 F7: answers 400 when the one save carrying a profile field, a donor field and an owned photo is refused after its writes", async () => {
    seams.sessionRpc.mockImplementation(async (fn: string) => {
      if (fn === "admit_donor_avatar_finalize") {
        return { data: null, error: null };
      }

      if (fn === "resolve_signed_in_media_access") {
        return { data: true, error: null };
      }

      if (fn === "update_donor_portal_profile") {
        return {
          data: null,
          error: {
            code: "22023",
            hint: "invalid_avatar_asset",
            message:
              "update_donor_portal_profile: the photo is not a finished upload of yours",
          },
        };
      }

      return { data: null, error: null };
    });

    const res = await PATCH(
      new NextRequest("https://app.test/api/donor/portal", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer test-token",
        },
        body: JSON.stringify({
          firstName: "Marianne",
          phone: "+1-555-0777",
          avatarUrl: `/api/media/${ASSET}`,
        }),
      }),
    );

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({
      error: "Choose a profile photo from your uploads.",
    });

    const saves = seams.sessionRpc.mock.calls.filter(
      ([fn]) => fn === "update_donor_portal_profile",
    );

    const expectedPatch: unknown = expect.objectContaining({
      first_name: "Marianne",
      phone: "+1-555-0777",
    });

    expect(saves).toEqual([
      [
        "update_donor_portal_profile",
        {
          p_tenant_id: TENANT,
          p_profile_patch: expectedPatch,
          p_donor_patch: { phone: "+1-555-0777", avatar_asset_id: ASSET },
        },
      ],
    ]);
    expect(seams.sessionRpc.mock.calls.map(([fn]) => fn)).not.toContain(
      "set_donor_avatar",
    );
    expect(getDonorPortalSnapshot).not.toHaveBeenCalled();
  });
});

describe("Audit C1 F8.2: a profile with a personal full name but no structured name parts", () => {
  const fullNameOnly = {
    ...baseProfile,
    first_name: null,
    last_name: null,
    full_name: "Mary Ann Lee",
  };

  beforeEach(() => {
    vi.mocked(getDonorPortalSnapshot).mockResolvedValue(savedPortalSnapshot());
    seams.ctx = {
      userId: "user-1",
      tenantId: TENANT,
      profileId: "profile-1",
      role: "donor",
    };
    seams.sessionRpc.mockReset();
    seams.sessionRpc.mockResolvedValue({
      data: { tenant_id: TENANT, donor_id: "donor-1", profile_id: "profile-1" },
      error: null,
    });
  });

  it("prefills the settings form from the personal full name, never from the donor label, and builds no patch until a field changes", () => {
    const snapshot = buildDonorPortalSnapshot({
      profile: fullNameOnly,
      donor: baseDonor,
      donations: [],
      pledges: [],
      feedPreferences: null,
    });

    expect(snapshot.profile.firstName).toBeNull();
    expect(snapshot.profile.lastName).toBeNull();
    expect(snapshot.profile.fullName).toBe("Mary Ann Lee");

    const prefill = buildProfileFormState(snapshot.profile);
    expect(prefill).toEqual({
      firstName: "Mary",
      lastName: "Ann Lee",
      email: "maryann@example.test",
      phone: "+1-555-0100",
      avatarUrl: "",
    });
    expect(buildDonorProfileSettingsPatch(prefill, prefill)).toEqual({
      ok: true,
      patch: {},
    });
    expect(
      buildDonorProfileSettingsPatch(
        { ...prefill, phone: "+1-555-0199" },
        prefill,
      ),
    ).toEqual({ ok: true, patch: { phone: "+1-555-0199" } });

    const labelOnly = buildDonorPortalSnapshot({
      profile: { ...fullNameOnly, full_name: null },
      donor: baseDonor,
      donations: [],
      pledges: [],
      feedPreferences: null,
    });

    expect(labelOnly.profile.displayName).toBe("The Lee Household");
    expect(buildProfileFormState(labelOnly.profile)).toMatchObject({
      firstName: "",
      lastName: "",
    });
  });

  it("sends only the changed last name of a prefilled full name and leaves the first name to the database", async () => {
    const stored = { ...seams.profile };
    Object.assign(seams.profile, {
      first_name: null,
      last_name: null,
      full_name: "Mary Ann Lee",
    });

    try {
      const res = await PATCH(
        new NextRequest("https://app.test/api/donor/portal", {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer test-token",
          },
          body: JSON.stringify({ lastName: "Smith" }),
        }),
      );

      expect(res.status).toBe(200);
      expect(seams.sessionRpc).toHaveBeenCalledWith(
        "update_donor_portal_profile",
        {
          p_tenant_id: TENANT,
          p_profile_patch: { last_name: "Smith" },
          p_donor_patch: {},
        },
      );
    } finally {
      Object.assign(seams.profile, stored);
    }
  });
});

describe("Audit C1 G3: a display label is never written to the personal full name", () => {
  beforeEach(() => {
    vi.mocked(getDonorPortalSnapshot).mockResolvedValue(savedPortalSnapshot());
    seams.ctx = {
      userId: "user-1",
      tenantId: TENANT,
      profileId: "profile-1",
      role: "donor",
    };
    seams.sessionRpc.mockReset();
    seams.sessionRpc.mockResolvedValue({
      data: { tenant_id: TENANT, donor_id: "donor-1", profile_id: "profile-1" },
      error: null,
    });
  });

  async function save(body: Record<string, Json>) {
    const res = await PATCH(
      new NextRequest("https://app.test/api/donor/portal", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer test-token",
        },
        body: JSON.stringify(body),
      }),
    );

    expect(res.status).toBe(200);

    return seams.sessionRpc.mock.calls.filter(
      ([fn]) => fn === "update_donor_portal_profile",
    );
  }

  it.each([
    ["no name parts and a personal full name", null, null, "Mary Ann Lee"],
    ["no name at all", null, null, null],
    ["structured name parts", "Mary Ann", "Lee", "Mary Ann Lee"],
  ])(
    "a label-only patch for a donor with %s writes display_name and donor.name, never full_name",
    async (_label, firstName, lastName, fullName) => {
      const stored = { ...seams.profile };
      Object.assign(seams.profile, {
        first_name: firstName,
        last_name: lastName,
        full_name: fullName,
      });

      try {
        await expect(
          save({ displayName: "The Lee Household" }),
        ).resolves.toEqual([
          [
            "update_donor_portal_profile",
            {
              p_tenant_id: TENANT,
              p_profile_patch: { display_name: "The Lee Household" },
              p_donor_patch: { name: "The Lee Household" },
            },
          ],
        ]);
      } finally {
        Object.assign(seams.profile, stored);
      }
    },
  );

  it("a patch with a label and a personal name part sends the part and the label, never full_name", async () => {
    await expect(
      save({ displayName: "The Lee Household", firstName: "Ada" }),
    ).resolves.toEqual([
      [
        "update_donor_portal_profile",
        {
          p_tenant_id: TENANT,
          p_profile_patch: {
            first_name: "Ada",
            display_name: "The Lee Household",
          },
          p_donor_patch: { name: "The Lee Household" },
        },
      ],
    ]);
  });
});

describe("Audit C1 G4: the route sends only the name parts the donor changed", () => {
  beforeEach(() => {
    vi.mocked(getDonorPortalSnapshot).mockResolvedValue(savedPortalSnapshot());
    seams.ctx = {
      userId: "user-1",
      tenantId: TENANT,
      profileId: "profile-1",
      role: "donor",
    };
    seams.sessionRpc.mockReset();
    seams.sessionRpc.mockResolvedValue({
      data: { tenant_id: TENANT, donor_id: "donor-1", profile_id: "profile-1" },
      error: null,
    });
  });

  it.each([
    ["a personal full name only", null, null, "Mary Ann Lee"],
    ["structured name parts", "Mary Ann", "Lee", "Mary Ann Lee"],
    ["no name at all", null, null, null],
  ])(
    "for a donor with %s, each name change sends that part alone",
    async (_label, firstName, lastName, fullName) => {
      const stored = { ...seams.profile };
      Object.assign(seams.profile, {
        first_name: firstName,
        last_name: lastName,
        full_name: fullName,
      });

      try {
        const sent: unknown[] = [];

        for (const body of [
          { firstName: "Grace" },
          { lastName: "Smith" },
          { firstName: "" },
          { firstName: "Grace", lastName: "Smith" },
        ]) {
          seams.sessionRpc.mockClear();

          const res = await PATCH(
            new NextRequest("https://app.test/api/donor/portal", {
              method: "PATCH",
              headers: {
                "content-type": "application/json",
                authorization: "Bearer test-token",
              },
              body: JSON.stringify(body),
            }),
          );

          expect(res.status).toBe(200);
          sent.push(
            ...seams.sessionRpc.mock.calls
              .filter(([fn]) => fn === "update_donor_portal_profile")
              .map(([, args]) => args.p_profile_patch),
          );
        }

        expect(sent).toEqual([
          { first_name: "Grace" },
          { last_name: "Smith" },
          { first_name: null },
          { first_name: "Grace", last_name: "Smith" },
        ]);
      } finally {
        Object.assign(seams.profile, stored);
      }
    },
  );
});

describe("Audit 3 M10 + L3: currency minor-unit exponent, per-currency YTD totals, and accurate receiptCount", () => {
  it("converts zero-decimal JPY and two-decimal USD amounts using minorUnitExponent and groups YTD totals by currency without currency-blind scalar sums", () => {
    const snapshot = buildDonorPortalSnapshot({
      profile: baseProfile,
      donor: baseDonor,
      now: new Date("2026-11-15T00:00:00.000Z"),
      donations: [
        {
          id: "gift-jpy",
          amount: 1000,
          refund_amount: 0,
          currency: "jpy",
          status: "completed",
          donation_type: "one_time",
          payment_method: "card",
          is_recurring: false,
          recurring_interval: null,
          gift_date: "2026-06-10T00:00:00.000Z",
          created_at: "2026-06-10T00:00:00.000Z",
          completed_at: "2026-06-10T00:00:00.000Z",
          processed_at: null,
          fund: null,
          missionary: null,
          intake_format: "legacy_header",
        },
        {
          id: "gift-usd",
          amount: 1050,
          refund_amount: 0,
          currency: "usd",
          status: "completed",
          donation_type: "one_time",
          payment_method: "card",
          is_recurring: false,
          recurring_interval: null,
          gift_date: "2026-07-10T00:00:00.000Z",
          created_at: "2026-07-10T00:00:00.000Z",
          completed_at: "2026-07-10T00:00:00.000Z",
          processed_at: null,
          fund: null,
          missionary: null,
          intake_format: "legacy_header",
        },
      ],
      pledges: [
        {
          id: "pledge-jpy",
          amount: 5000,
          currency: "JPY",
          frequency: "monthly",
          status: "active",
          start_date: "2026-01-01",
          end_date: null,
          next_payment_date: "2026-12-01",
          next_charge_at: null,
          payment_method: "card",
          total_paid: 5000,
          total_expected: 60_000,
          payments_completed: 1,
          payments_remaining: 11,
          fund: null,
          missionary: null,
        },
      ],
      feedPreferences: null,
    });

    const jpyGift = snapshot.donations.find((d) => d.id === "gift-jpy");
    assert.isDefined(jpyGift, "the yen gift is in the snapshot");
    const usdGift = snapshot.donations.find((d) => d.id === "gift-usd");
    assert.isDefined(usdGift, "the dollar gift is in the snapshot");
    expect(jpyGift.amountCents).toBe(1000);
    expect(jpyGift.amount).toBe(1000);
    expect(usdGift.amountCents).toBe(1050);
    expect(usdGift.amount).toBe(10.5);
    const recurringGift = snapshot.recurringGifts[0];
    assert.isDefined(recurringGift);
    expect(recurringGift.amountCents).toBe(5000);
    const recurringGift1 = snapshot.recurringGifts[0];
    assert.isDefined(recurringGift1);
    expect(recurringGift1.amount).toBe(5000);

    expect(snapshot.summary.yearToDateCents).toBeNull();
    expect(snapshot.summary.yearToDateByCurrency).toEqual([
      { currency: "JPY", amountCents: 1000, amount: 1000 },
      { currency: "USD", amountCents: 1050, amount: 10.5 },
    ]);
  });

  it("counts ready posted-gift receipt files alongside settled legacy gifts while excluding pending and reissuing files", () => {
    const snapshot = buildDonorPortalSnapshot({
      profile: baseProfile,
      donor: baseDonor,
      now: new Date("2026-11-15T00:00:00.000Z"),
      donations: [
        {
          id: "don-ready",
          amount: 5000,
          refund_amount: 0,
          currency: "USD",
          status: "completed",
          donation_type: "one_time",
          payment_method: "card",
          is_recurring: false,
          recurring_interval: null,
          gift_date: "2026-08-01T00:00:00.000Z",
          created_at: "2026-08-01T00:00:00.000Z",
          completed_at: "2026-08-01T00:00:00.000Z",
          processed_at: null,
          fund: null,
          missionary: null,
          intake_format: "line_based",
          staged_gift: { status: "posted" },
        },
        {
          id: "don-pending",
          amount: 4000,
          refund_amount: 0,
          currency: "USD",
          status: "completed",
          donation_type: "one_time",
          payment_method: "card",
          is_recurring: false,
          recurring_interval: null,
          gift_date: "2026-08-02T00:00:00.000Z",
          created_at: "2026-08-02T00:00:00.000Z",
          completed_at: "2026-08-02T00:00:00.000Z",
          processed_at: null,
          fund: null,
          missionary: null,
          intake_format: "line_based",
          staged_gift: { status: "posted" },
        },
        {
          id: "don-reissuing",
          amount: 3000,
          refund_amount: 0,
          currency: "USD",
          status: "completed",
          donation_type: "one_time",
          payment_method: "card",
          is_recurring: false,
          recurring_interval: null,
          gift_date: "2026-08-03T00:00:00.000Z",
          created_at: "2026-08-03T00:00:00.000Z",
          completed_at: "2026-08-03T00:00:00.000Z",
          processed_at: null,
          fund: null,
          missionary: null,
          intake_format: "line_based",
          staged_gift: { status: "posted" },
        },
      ],
      postedGiftLines: [
        {
          tenant_id: TENANT,
          posted_gift_id: "pg-ready",
          donation_id: "don-ready",
          donor_id: "donor-1",
          legal_entity_id: "le-1",
          fund_id: "f-1",
          missionary_id: null,
          gift_date: "2026-08-01",
          currency: "USD",
          effective_amount_cents: 5000,
          fee_cover_amount_cents: 0,
          recorded_outside_asym: false,
          is_anonymous: false,
        },
        {
          tenant_id: TENANT,
          posted_gift_id: "pg-pending",
          donation_id: "don-pending",
          donor_id: "donor-1",
          legal_entity_id: "le-1",
          fund_id: "f-1",
          missionary_id: null,
          gift_date: "2026-08-02",
          currency: "USD",
          effective_amount_cents: 4000,
          fee_cover_amount_cents: 0,
          recorded_outside_asym: false,
          is_anonymous: false,
        },
        {
          tenant_id: TENANT,
          posted_gift_id: "pg-reissuing",
          donation_id: "don-reissuing",
          donor_id: "donor-1",
          legal_entity_id: "le-1",
          fund_id: "f-1",
          missionary_id: null,
          gift_date: "2026-08-03",
          currency: "USD",
          effective_amount_cents: 3000,
          fee_cover_amount_cents: 0,
          recorded_outside_asym: false,
          is_anonymous: false,
        },
      ],
      receiptFiles: new Map([
        ["pg-ready", { state: "ready", url: "/api/donor/receipts/pg-ready" }],
        ["pg-pending", { state: "pending" }],
        ["pg-reissuing", { state: "reissuing" }],
      ]),
      pledges: [],
      feedPreferences: null,
    });

    expect(snapshot.summary.receiptCount).toBe(1);
  });
});

describe("Audit 3 M7: authorized available giving years outside 250-row recent window", () => {
  it("merges authorized statementYears older than 5 years into history year options", () => {
    const merged = mergeHistoryYearOptions({
      now: new Date(2026, 5, 1),
      loadedYears: [2026],
      statementYears: [2026, 2018, 2015],
    });

    expect(merged).toEqual([
      "2026",
      "2025",
      "2024",
      "2023",
      "2022",
      "2018",
      "2015",
    ]);
  });

  it("includes availableStatementYears passed to buildDonorPortalSnapshot in summary.statementYears", () => {
    const snapshot = buildDonorPortalSnapshot({
      profile: baseProfile,
      donor: baseDonor,
      donations: [],
      pledges: [],
      feedPreferences: null,
      donationsComplete: false,
      availableStatementYears: [2026, 2018],
    });

    expect(snapshot.summary.statementYears).toEqual([2026, 2018]);
  });
});
