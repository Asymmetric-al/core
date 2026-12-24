import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defined } from "../../../../../packages/api/tests/fixtures/defined";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { NO_MONTHLY_SUPPORT } from "../../../../../packages/api/tests/fixtures/monthly-support";
import { getMissionaryPortalSnapshot } from "../../../../../packages/api/src/missionary-portal/service";

const GIFT = "00000000-0000-4000-8000-000000000001";
const UPDATE = "00000000-0000-4000-8000-000000000002";
const TASK = "00000000-0000-4000-8000-000000000003";

const SUPPORT = {
  ...NO_MONTHLY_SUPPORT,
  current: { giver_count: 3, monthly: [{ currency: "usd", cents: 10_000 }] },
  paused: { giver_count: 1, monthly: [{ currency: "usd", cents: 2500 }] },
  named_donor_ids: [],
};

const READS = new Map<string, () => Response>([
  ["profiles", () => Response.json({ id: "profile", full_name: "Jo Field" })],
  [
    "missionary_own_workspace_record",
    () => Response.json({ id: "worker", phone: "555 0100", location: "Peru" }),
  ],
  ["missionary_monthly_support", () => Response.json(SUPPORT)],
  [
    "missionary_own_legacy_gifts",
    () =>
      Response.json([
        {
          id: GIFT,
          donor_id: null,
          amount: 4200,
          refund_amount: 0,
          currency: "usd",
          status: "completed",
          donation_type: "one_time",
          is_recurring: false,
          gift_date: "2026-03-01",
          created_at: "2026-03-01T10:00:00+00:00",
        },
      ]),
  ],
  [
    "posts",
    () =>
      Response.json([{ id: UPDATE, title: "News", content: "All is well" }]),
  ],
  [
    "missionary_task_page",
    () =>
      Response.json({
        tasks: [
          {
            id: TASK,
            donor_id: null,
            title: "Call",
            description: null,
            description_cut: false,
            task_type: "call",
            status: "not_started",
            priority: "none",
            sort_key: 0,
            due_date: null,
            completed_at: null,
            created_at: null,
            updated_at: null,
            row_version: 1,
            donor_named: false,
            donor_name: null,
            donor_email: null,
            donor_avatar_url: null,
          },
        ],
        next: null,
      }),
  ],
]);

const ASSIGNMENT = {
  assignmentId: "assignment",
  userId: "profile",
  tenantId: "tenant",
  revision: "1",
  membershipRole: "missionary",
  staffRole: null,
  isTenantAdmin: false,
} as const;

function home(
  failing?: string,
  failure?: () => Response,
  assignment?: typeof ASSIGNMENT,
) {
  const sessionClient = createFakeSupabaseClient(async (input) => {
    const read = defined(postgrestRequestUrl(input).pathname.split("/").at(-1));

    if (read === failing && failure) {
      return failure();
    }

    return READS.get(read)?.() ?? Response.json([]);
  });

  return getMissionaryPortalSnapshot({
    sessionClient,
    assignmentId: "assignment",
    profileId: "profile",
    tenantId: "tenant",
    assignment,
    loginEmail: null,
  });
}

const databaseError = (code: string, status: number, hint?: string) => () =>
  Response.json(
    { code, message: "no", details: null, hint: hint ?? null },
    { status },
  );

const timeout = databaseError("57014", 500);

const shown = (snapshot: Awaited<ReturnType<typeof home>>) => ({
  gifts: snapshot.recentGifts?.map((gift) => gift.id) ?? null,
  partners: snapshot.donorRelationships,
  updates: snapshot.ministryUpdates?.map((update) => update.id) ?? null,
  tasks: snapshot.tasks?.map((task) => task.id) ?? null,
  monthlyPartners: snapshot.support.monthlyPartnerCount,
  monthlyCents: snapshot.support.recurringMonthlyCents,
});

const ALL = {
  gifts: [GIFT],
  partners: [],
  updates: [UPDATE],
  tasks: [TASK],
  monthlyPartners: 3,
  monthlyCents: 10_000,
};

describe("one failed read on Home", () => {
  let logged: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logged = vi.spyOn(console, "error").mockReturnValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows every part when every read answers", async () => {
    expect(shown(await home())).toEqual(ALL);
    expect(logged).not.toHaveBeenCalled();
  });

  it.each([
    ["missionary_own_legacy_gifts", { gifts: null, partners: null }],
    ["missionary_posted_gift_history", { gifts: null, partners: null }],
    ["missionary_own_partners", { gifts: null, partners: null }],
    ["missionary_task_page", { tasks: null }],
    ["posts", { updates: null }],
    [
      "missionary_monthly_support",
      { monthlyPartners: null, monthlyCents: null },
    ],
  ])(
    "marks only its own part as not loaded when %s fails",
    async (read, own) => {
      expect(shown(await home(read, timeout))).toEqual({ ...ALL, ...own });
      expect(logged).toHaveBeenCalledOnce();
    },
  );

  it("never passes off failed monthly support as none", async () => {
    const { support } = await home("missionary_monthly_support", timeout);

    expect(support).toMatchObject({
      monthlyPartnerCount: null,
      recurringMonthlyCents: null,
      recurringCurrency: null,
    });
    expect(support).not.toHaveProperty("pausedSupport");
    expect(support).not.toHaveProperty("uncollectedSupport");
    expect(support).not.toHaveProperty("unnamedMonthlyPartnerCount");
  });

  it("shows nothing the field rules could hide when those rules can't be read", async () => {
    const snapshot = await home("field_policies", timeout, ASSIGNMENT);

    expect(shown(snapshot)).toEqual({ ...ALL, gifts: null, partners: null });
    expect(snapshot.publicPage).toBeNull();
    expect(JSON.stringify(snapshot)).not.toMatch(/555 0100|Peru/u);
  });

  it.each([
    ["access is gone", databaseError("42501", 403), { status: 403 }],
    [
      "the worker record is not set up",
      databaseError("42501", 403, "worker_record_not_set_up"),
      { status: 409, code: "WORKER_RECORD_NOT_SET_UP" },
    ],
    ["the session is refused", databaseError("PGRST301", 401), { status: 500 }],
  ])("still ends the page when %s", async (_label, refusal, expected) => {
    for (const read of [
      "missionary_own_legacy_gifts",
      "missionary_posted_gift_history",
      "missionary_own_partners",
      "missionary_task_page",
      "posts",
      "missionary_monthly_support",
    ]) {
      await expect(home(read, refusal), read).rejects.toMatchObject(expected);
    }
  });

  it.each(["profiles", "missionary_own_workspace_record"])(
    "still ends the page when %s, which says whose page it is, fails",
    async (read) => {
      await expect(home(read, timeout)).rejects.toMatchObject({ status: 500 });
    },
  );
});
