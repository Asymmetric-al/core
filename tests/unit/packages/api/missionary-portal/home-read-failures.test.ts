import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defined } from "../../../../../packages/api/tests/fixtures/defined";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { NO_MONTHLY_SUPPORT } from "../../../../../packages/api/tests/fixtures/monthly-support";
import { getMissionaryPortalSnapshot } from "../../../../../packages/api/src/missionary-portal/service";
import {
  toApiHttpError,
  toErrorResponse,
} from "../../../../../packages/api/src/shared/http-errors";

const GIFT = "00000000-0000-4000-8000-000000000001";
const DONOR = "00000000-0000-4000-8000-000000000004";
const UPDATE = "00000000-0000-4000-8000-000000000002";
const TASK = "00000000-0000-4000-8000-000000000003";

const ADA = {
  displayName: "Ada",
  email: "ada@example.test",
  avatarUrl: "https://cdn.example.test/ada.png",
};

const LEGACY_GIFT = {
  id: GIFT,
  donor_id: DONOR,
  amount: 4200,
  refund_amount: 0,
  currency: "usd",
  status: "completed",
  donation_type: "one_time",
  is_recurring: false,
  gift_date: "2026-03-01",
  created_at: "2026-03-01T10:00:00+00:00",
};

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
  ["missionary_own_legacy_gifts", () => Response.json([LEGACY_GIFT])],
  [
    "missionary_named_partners",
    () =>
      Response.json([
        { id: DONOR, name: "Ada", email: ADA.email, avatar_url: ADA.avatarUrl },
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

type Answer = () => Response | Promise<Response>;

function homeWith(
  failures: ReadonlyMap<string, Answer>,
  assignment?: typeof ASSIGNMENT,
) {
  const sessionClient = createFakeSupabaseClient(async (input) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const read = defined(pathname.split("/").at(-1));
    const record = searchParams.get("record_type")?.replace("eq.", ":") ?? "";

    const answer =
      failures.get(`${read}${record}`) ?? failures.get(read) ?? READS.get(read);

    return (await answer?.()) ?? Response.json([]);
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

const home = (
  failing?: string,
  failure?: Answer,
  assignment?: typeof ASSIGNMENT,
) =>
  homeWith(new Map(failing && failure ? [[failing, failure]] : []), assignment);

const databaseError = (code: string, status: number, hint?: string) => () =>
  Response.json(
    { code, message: "no", details: null, hint: hint ?? null },
    { status },
  );

const timeout = databaseError("57014", 500);
const refused = databaseError("42501", 403);

const late = (answer: Answer) => async () => {
  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });

  return await answer();
};

const PART_READS = [
  "missionary_own_legacy_gifts",
  "missionary_recent_gifts",
  "missionary_named_partners",
  "field_policies:donors",
  "field_policies:missionaries",
  "missionary_task_page",
  "posts",
  "missionary_monthly_support",
];

const BEFORE_NAMES = new Set([
  "missionary_own_legacy_gifts",
  "missionary_recent_gifts",
  "field_policies:donors",
]);

const shown = (snapshot: Awaited<ReturnType<typeof home>>) => ({
  gifts: snapshot.recentGifts?.map((gift) => gift.id) ?? null,
  partners:
    snapshot.donorRelationships?.map((partner) => partner.displayName) ?? null,
  updates: snapshot.ministryUpdates?.map((update) => update.id) ?? null,
  tasks: snapshot.tasks?.map((task) => task.id) ?? null,
  monthlyPartners: snapshot.support.monthlyPartnerCount,
  monthlyCents: snapshot.support.recurringMonthlyCents,
});

const ALL = {
  gifts: [GIFT],
  partners: ["Ada"],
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
    ["missionary_recent_gifts", { gifts: null, partners: null }],
    ["missionary_named_partners", { gifts: null, partners: null }],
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

  it("lists the newest 250 gifts of the old and the new records together", async () => {
    const days = Array.from({ length: 300 }, (_, day) =>
      new Date(Date.UTC(2025, 0, 1 + day)).toISOString().slice(0, 10),
    );

    const { recentGifts } = await homeWith(
      new Map([
        [
          "missionary_own_legacy_gifts",
          () =>
            Response.json(
              days
                .filter((_, day) => day % 2 === 0)
                .map((day) => ({ ...LEGACY_GIFT, id: day, gift_date: day })),
            ),
        ],
        [
          "missionary_recent_gifts",
          () =>
            Response.json(
              days
                .filter((_, day) => day % 2 === 1)
                .map((day) => ({
                  posted_gift_id: day,
                  donor_id: null,
                  gift_date: day,
                  currency: "usd",
                  amount_cents: 100,
                  is_recurring: false,
                })),
            ),
        ],
      ]),
    );

    expect(recentGifts?.map((gift) => gift.id)).toEqual(
      days.toReversed().slice(0, 250),
    );
  });

  it.each<[string[], Record<string, string | null>]>([
    [["name", "email", "avatar_url"], ADA],
    [["email"], { displayName: ADA.email, email: ADA.email, avatarUrl: null }],
    [[], { displayName: "Donor", email: null, avatarUrl: null }],
  ])(
    "shows of a partner only what the field rules let a missionary see: %j",
    async (visible, partner) => {
      const rules = ["name", "email", "avatar_url"].map((field_key) => ({
        record_type: "donors",
        field_key,
        surface: "missionary",
        tenant_id: null,
        visible: visible.includes(field_key),
        editable: false,
        exportable: false,
        sensitivity_category: "contact",
      }));

      const { donorRelationships } = await home(
        "field_policies:donors",
        () => Response.json(rules),
        ASSIGNMENT,
      );

      expect(donorRelationships).toMatchObject([{ id: DONOR, ...partner }]);
    },
  );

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
      "missionary_recent_gifts",
      "missionary_named_partners",
      "missionary_task_page",
      "posts",
      "missionary_monthly_support",
    ]) {
      await expect(home(read, refusal), read).rejects.toMatchObject(expected);
    }
  });

  it.each(["field_policies:donors", "field_policies:missionaries"])(
    "still ends the page when %s is refused, and tells nothing about the database",
    async (read) => {
      const answers = [];

      for (const code of ["42501", "PGRST301"]) {
        const refusal = () =>
          Response.json(
            {
              code,
              message: "permission denied for table field_policies",
              details: "role authenticated",
              hint: "grant select",
            },
            { status: 403 },
          );

        const response = await home(read, refusal, ASSIGNMENT)
          .then(() => new Response(null, { status: 200 }))
          .catch((error: unknown) => toErrorResponse(error));

        answers.push([response.status, await response.text()]);
      }

      expect(answers).toEqual([
        [403, '{"error":"You do not have permission to perform this action."}'],
        [500, '{"error":"Internal error"}'],
      ]);
    },
  );

  it.each(
    PART_READS.flatMap((read) => [
      { read, order: "last", refusal: late(refused), failure: timeout },
      { read, order: "first", refusal: refused, failure: late(timeout) },
    ]),
  )(
    "ends the page when $read is refused and answers $order, whatever else fails",
    async ({ read, refusal, failure }) => {
      const failures = new Map<string, Answer>(
        PART_READS.flatMap((other) =>
          read === "missionary_named_partners" && BEFORE_NAMES.has(other)
            ? []
            : [[other, failure]],
        ),
      ).set(read, refusal);

      await expect(homeWith(failures, ASSIGNMENT)).rejects.toSatisfy(
        (error) => toApiHttpError(error).status === 403,
      );
    },
  );

  it.each(["profiles", "missionary_own_workspace_record"])(
    "still ends the page when %s, which says whose page it is, fails",
    async (read) => {
      await expect(home(read, timeout)).rejects.toMatchObject({ status: 500 });
    },
  );
});
