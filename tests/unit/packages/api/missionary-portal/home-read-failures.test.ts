import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defined } from "../../../../../packages/api/tests/fixtures/defined";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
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
  ["missionary_supporter_monthly", () => Response.json(SUPPORT)],
  ["missionary_own_legacy_gifts", () => Response.json([LEGACY_GIFT])],
  [
    "missionary_supporter_names",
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

type Answer = (searchParams: URLSearchParams) => Response | Promise<Response>;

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

    return (await answer?.(searchParams)) ?? Response.json([]);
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

const late = (answer: Answer) => async (searchParams: URLSearchParams) => {
  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });

  return await answer(searchParams);
};

const PART_READS = [
  "missionary_own_legacy_gifts",
  "missionary_supporter_recent_gifts",
  "missionary_supporter_names",
  "field_policies:donors",
  "field_policies:missionaries",
  "missionary_task_page",
  "posts",
  "missionary_supporter_monthly",
];

const BEFORE_NAMES = new Set([
  "missionary_own_legacy_gifts",
  "missionary_supporter_recent_gifts",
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

  it("keeps gift history without reading legacy fundraising figures or using gifts to replace missing support", async () => {
    const selections: string[] = [];

    const snapshot = await homeWith(
      new Map<string, Answer>([
        [
          "missionary_own_workspace_record",
          (params) => {
            selections.push(defined(params.get("select")));

            return Response.json({
              id: "worker",
              tenant_id: "tenant",
              current_funding: 93_157,
              funding_goal: 145_219,
            });
          },
        ],
        ["missionary_supporter_monthly", timeout],
      ]),
      ASSIGNMENT,
    );

    expect(selections).toHaveLength(1);
    expect(selections[0]).not.toMatch(/current_funding|funding_goal|\*/iu);
    expect(snapshot.recentGifts).toMatchObject([
      { id: GIFT, amountCents: 4200, currency: "USD" },
    ]);
    expect(snapshot.support).toStrictEqual({
      goalCents: null,
      goalCurrency: null,
      raisedCents: null,
      recurringMonthlyCents: null,
      recurringCurrency: null,
      monthlyPartnerCount: null,
      percentFunded: null,
      giftCount: 1,
      lastGiftAt: "2026-03-01",
    });
  });

  it.each([
    ["missionary_own_legacy_gifts", { gifts: null, partners: null }],
    ["missionary_supporter_recent_gifts", { gifts: null, partners: null }],
    ["missionary_supporter_names", { gifts: null, partners: null }],
    ["missionary_task_page", { tasks: null }],
    ["posts", { updates: null }],
    [
      "missionary_supporter_monthly",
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
    const { support } = await home("missionary_supporter_monthly", timeout);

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
          "missionary_supporter_recent_gifts",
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
      "missionary_supporter_recent_gifts",
      "missionary_supporter_names",
      "missionary_task_page",
      "posts",
      "missionary_supporter_monthly",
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
          read === "missionary_supporter_names" && BEFORE_NAMES.has(other)
            ? []
            : [[other, failure]],
        ),
      ).set(read, refusal);

      await expect(homeWith(failures, ASSIGNMENT)).rejects.toSatisfy(
        (error) => toApiHttpError(error).status === 403,
      );
      await vi.waitFor(() => {
        expect(logged).toHaveBeenCalledTimes(4);
      });
    },
  );

  it.each(["profiles", "missionary_own_workspace_record"])(
    "still ends the page when %s, which says whose page it is, fails",
    async (read) => {
      await expect(home(read, timeout)).rejects.toMatchObject({ status: 500 });
    },
  );
});

type PostRow = {
  id: string;
  tenant_id: string;
  ministry_assignment_id: string;
  title: string;
  content: string;
  status: string;
  review_state: string;
  created_at: string;
};

function postId(sequence: number): string {
  return `00000000-0000-4000-8000-${sequence.toString().padStart(12, "0")}`;
}

function strictPostsAnswer(all: readonly PostRow[]): Answer {
  const strict = strictTableClient({ posts: all });

  return async (searchParams) => {
    const query = strict.from("posts");

    for (const [column, filter] of searchParams) {
      if (column === "select") {
        query.select(filter);
      } else if (column === "order") {
        for (const clause of filter.split(",")) {
          const [key, direction, nulls] = clause.split(".");

          query.order(defined(key), {
            ascending: direction !== "desc",
            ...(nulls !== undefined && { nullsFirst: nulls === "nullsfirst" }),
          });
        }
      } else if (column === "limit") {
        query.limit(Number(filter));
      } else if (filter.startsWith("eq.")) {
        query.eq(column, filter.slice(3));
      } else {
        throw new Error(`Unexpected posts filter ${column}=${filter}`);
      }
    }

    const { data, error } = await query;

    if (error) {
      return Response.json(error, { status: 400 });
    }

    return Response.json(data);
  };
}

function homeWithPosts(all: readonly PostRow[]) {
  return homeWith(new Map([["posts", strictPostsAnswer(all)]]));
}

describe("H 5: Home's latest updates are the approved, published ones for this worker", () => {
  const BASE = {
    tenant_id: "tenant",
    ministry_assignment_id: "worker",
    title: "Update",
    content: "<p>Partners</p>",
  } as const;

  const OTHER_TENANT_POST: PostRow = {
    ...BASE,
    id: postId(901),
    tenant_id: "other-tenant",
    status: "published",
    review_state: "approved",
    created_at: "2026-12-01T09:00:00+00:00",
  };

  const OTHER_WORKER_POST: PostRow = {
    ...BASE,
    id: postId(902),
    ministry_assignment_id: "other-worker",
    status: "published",
    review_state: "approved",
    created_at: "2026-12-01T09:00:00+00:00",
  };

  it("lists only this worker's approved, published update when 10 newer drafts exist", async () => {
    const drafts = Array.from({ length: 10 }, (_, index) => ({
      ...BASE,
      id: postId(index + 1),
      status: "draft",
      review_state: "submitted",
      created_at: `2026-11-${(index + 10).toString().padStart(2, "0")}T09:00:00+00:00`,
    }));

    const approved = {
      ...BASE,
      id: postId(100),
      status: "published",
      review_state: "approved",
      created_at: "2026-10-01T09:00:00+00:00",
    };

    const snapshot = await homeWithPosts([
      ...drafts,
      OTHER_TENANT_POST,
      OTHER_WORKER_POST,
      approved,
    ]);

    expect(snapshot.ministryUpdates?.map((update) => update.id)).toEqual([
      approved.id,
    ]);
  });

  it("drops a submitted, a rejected and a withdrawn update and other tenants or workers", async () => {
    const approved = {
      ...BASE,
      id: postId(101),
      status: "published",
      review_state: "approved",
      created_at: "2026-10-01T09:00:00+00:00",
    };

    const submitted = {
      ...BASE,
      id: postId(102),
      status: "published",
      review_state: "submitted",
      created_at: "2026-11-05T09:00:00+00:00",
    };

    const rejected = {
      ...BASE,
      id: postId(103),
      status: "published",
      review_state: "rejected",
      created_at: "2026-11-04T09:00:00+00:00",
    };

    const withdrawn = {
      ...BASE,
      id: postId(104),
      status: "withdrawn",
      review_state: "approved",
      created_at: "2026-11-03T09:00:00+00:00",
    };

    const snapshot = await homeWithPosts([
      submitted,
      rejected,
      withdrawn,
      OTHER_TENANT_POST,
      OTHER_WORKER_POST,
      approved,
    ]);

    expect(snapshot.ministryUpdates?.map((update) => update.id)).toEqual([
      approved.id,
    ]);
  });

  it("orders equal created_at ties by descending id and limits to 10 rows", async () => {
    const sharedCreatedAt = "2026-11-01T09:00:00+00:00";

    const tiedPosts: PostRow[] = Array.from({ length: 11 }, (_, index) => ({
      ...BASE,
      id: postId(index + 1),
      status: "published",
      review_state: "approved",
      created_at: sharedCreatedAt,
    }));

    const snapshot = await homeWithPosts([
      ...tiedPosts,
      { ...OTHER_TENANT_POST, created_at: sharedCreatedAt },
      { ...OTHER_WORKER_POST, created_at: sharedCreatedAt },
    ]);

    expect(snapshot.ministryUpdates?.map((update) => update.id)).toEqual([
      postId(11),
      postId(10),
      postId(9),
      postId(8),
      postId(7),
      postId(6),
      postId(5),
      postId(4),
      postId(3),
      postId(2),
    ]);
  });
});

function legacyGift(day: number, overrides: Partial<typeof LEGACY_GIFT> = {}) {
  return {
    ...LEGACY_GIFT,
    id: `legacy-${day.toString().padStart(3, "0")}`,
    gift_date: new Date(Date.UTC(2025, 0, 1 + day)).toISOString().slice(0, 10),
    ...overrides,
  };
}

function postedGift(day: number) {
  return {
    posted_gift_id: `posted-${day.toString().padStart(3, "0")}`,
    donor_id: null,
    gift_date: new Date(Date.UTC(2025, 0, 1 + day)).toISOString().slice(0, 10),
    currency: "usd",
    amount_cents: 100,
    is_recurring: false,
  };
}

describe("J-11: giftHistoryComplete says whether the newest 250 hold every gift", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is true when both gift reads answer short of 250 and together fit in 250", async () => {
    const snapshot = await homeWith(
      new Map([
        ["missionary_own_legacy_gifts", () => Response.json([LEGACY_GIFT])],
        ["missionary_supporter_recent_gifts", () => Response.json([])],
      ]),
    );

    expect(snapshot.giftHistoryComplete).toBe(true);
  });

  it("is false when the legacy read hit its 250 cap, even if one of them failed", async () => {
    const rows = Array.from({ length: 250 }, (_, index) =>
      index === 0 ? legacyGift(index, { status: "failed" }) : legacyGift(index),
    );

    const snapshot = await homeWith(
      new Map([
        ["missionary_own_legacy_gifts", () => Response.json(rows)],
        ["missionary_supporter_recent_gifts", () => Response.json([])],
      ]),
    );

    expect(snapshot.giftHistoryComplete).toBe(false);
    expect(snapshot.recentGifts?.length).toBe(249);
  });

  it("is false when the posted read hit its 250 cap", async () => {
    const posted = Array.from({ length: 250 }, (_, index) => postedGift(index));

    const snapshot = await homeWith(
      new Map([
        ["missionary_own_legacy_gifts", () => Response.json([])],
        ["missionary_supporter_recent_gifts", () => Response.json(posted)],
      ]),
    );

    expect(snapshot.giftHistoryComplete).toBe(false);
    expect(snapshot.recentGifts?.length).toBe(250);
  });

  it("is false when the combined newest-250 drops older rows", async () => {
    const legacy = Array.from({ length: 150 }, (_, index) => legacyGift(index));

    const posted = Array.from({ length: 101 }, (_, index) =>
      postedGift(200 + index),
    );

    const snapshot = await homeWith(
      new Map([
        ["missionary_own_legacy_gifts", () => Response.json(legacy)],
        ["missionary_supporter_recent_gifts", () => Response.json(posted)],
      ]),
    );

    expect(snapshot.giftHistoryComplete).toBe(false);
    expect(snapshot.recentGifts?.length).toBe(250);
  });

  it("is false when gifts could not be read", async () => {
    const logged = vi.spyOn(console, "error").mockReturnValue(undefined);
    const snapshot = await home("missionary_own_legacy_gifts", timeout);

    expect(snapshot.giftHistoryComplete).toBe(false);
    expect(snapshot.recentGifts).toBeNull();
    expect(logged).toHaveBeenCalledOnce();
  });
});
