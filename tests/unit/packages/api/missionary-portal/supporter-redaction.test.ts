import { NO_MONTHLY_SUPPORT } from "../../../../../packages/api/tests/fixtures/monthly-support";
import type { MissionaryDonorSourceRow } from "../../../../../packages/api/src/missionary-portal/donors";
import type { MissionaryPortalTaskRow } from "../../../../../packages/api/src/missionary-portal/model";
import { isObjectValue } from "../../../../../packages/auth/guards";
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
import { z } from "zod";

import * as followers from "../../../../../packages/api/src/follower-requests";
import * as follower from "../../../../../packages/api/src/follower-requests/request";
import { redactAnonymousGiftDonors } from "../../../../../packages/api/src/missionaries/metrics";
import { buildMissionaryDonorRows } from "../../../../../packages/api/src/missionary-portal/donors";
import {
  buildMissionaryPortalSnapshot,
  mapMissionaryTask,
} from "../../../../../packages/api/src/missionary-portal/model";
import { callerFetch } from "../admin/organization-funds-fixture";

let followerRows: unknown[];
let decision: ReturnType<typeof followerRow> | null;

const tenant = "00000000-0000-4000-8000-0000000000a1";
const caller = "00000000-0000-4000-8000-0000000000a2";
const assignment = "00000000-0000-4000-8000-0000000000a3";
const requestId = "00000000-0000-4000-8000-0000000000a4";

const rejected: unknown[] = [];

const missionaryCaller = {
  userId: caller,
  profileId: caller,
  tenantId: tenant,
  assignmentId: assignment,
  role: "missionary",
  isTenantAdmin: false,
  staffRole: null,
  revision: "1",
  email: null,
} as const;

const send = callerFetch(
  missionaryCaller,
  async ({ pathname, origin }, request) => {
    if (origin !== "http://127.0.0.1:54321" || request.method !== "POST") {
      throw new Error("Unexpected follower request");
    }

    switch (pathname) {
      case "/rest/v1/rpc/missionary_own_workspace_record": {
        return Response.json([{ id: caller }]);
      }

      case "/rest/v1/rpc/decide_follower_request": {
        return Response.json(decision === null ? [] : [decision]);
      }

      case "/rest/v1/rpc/missionary_own_follower_requests": {
        return Response.json(followerRows);
      }

      default: {
        throw new Error(`Unexpected follower call: ${pathname}`);
      }
    }
  },
  "test-token",
);

const ROOK = "donor-rook";
const SAGE = "donor-sage";

const FORBIDDEN = [
  "Donor Rook",
  "rook@example.test",
  "+1-555-0177",
  "+1-555-0178",
  "+1-555-0179",
  "1 Rook Lane",
  "Rookton",
  "https://example.test/rook.png",
  "https://rook.example.test",
  "Rook Org",
  "Rook Title",
  "1970-01-01",
  "1990-02-02",
  "Spouse Rook",
  "Note Rook",
  "tag-rook",
  "Call Rook",
];

const notShown = (value: unknown) => {
  const body = JSON.stringify(value).toLowerCase();

  for (const text of FORBIDDEN) {
    expect(body).not.toContain(text.toLowerCase());
  }
};

const rookDonor = {
  id: ROOK,
  missionary_id: caller,
  ministry_assignment_id: caller,
  name: "Donor Rook",
  email: "rook@example.test",
  phone: "+1-555-0177",
  mobile: "+1-555-0178",
  work_phone: "+1-555-0179",
  preferred_contact: "phone",
  avatar_url: "https://example.test/rook.png",
  location: "Rookton",
  address: { street: "1 Rook Lane", city: "Rookton" },
  work_address: { street: "1 Rook Lane", city: "Rookton" },
  website: "https://rook.example.test",
  organization: "Rook Org",
  title: "Rook Title",
  type: "Individual",
  status: "Active",
  total_given: 3333,
  last_gift_date: "2026-11-01",
  last_gift_amount: 2222,
  gift_count: 2,
  frequency: "Monthly",
  joined_date: "2026-01-05",
  created_at: "2026-01-05",
  birthday: "1970-01-01",
  anniversary: "1990-02-02",
  spouse: "Spouse Rook",
  notes: "Note Rook",
  tags: ["tag-rook"],
  score: 7,
  has_active_pledge: true,
  giving_preferences: { defaultAnonymousToRecipient: false },
  named_to_worker: true,
  donor_is_restricted_party: true,
};

const sageDonor = {
  ...rookDonor,
  id: SAGE,
  name: "Donor Sage",
  email: "sage@example.test",
  phone: "+1-555-0199",
  mobile: null,
  work_phone: null,
  avatar_url: null,
  location: "Sageville",
  address: { street: "3 Sage Way", city: "Sageville" },
  work_address: null,
  website: null,
  organization: null,
  title: null,
  birthday: null,
  anniversary: null,
  spouse: null,
  notes: "Note Sage",
  tags: ["tag-sage"],
  donor_is_restricted_party: false,
};

const { donor_is_restricted_party: _missingFact, ...rookWithoutFact } =
  rookDonor;

const activities = [
  {
    id: "act-rook",
    donor_id: ROOK,
    type: "call",
    date: "2026-11-02",
    created_at: "2026-11-02",
    title: "Call Rook",
    note: "Note Rook",
  },
  {
    id: "act-sage",
    donor_id: SAGE,
    type: "note",
    date: "2026-11-02",
    created_at: "2026-11-02",
    title: "Thanked",
    note: "Note Sage",
  },
];

const pledges = [
  {
    id: "pledge-rook",
    donor_id: ROOK,
    amount: 1500,
    currency: "usd",
    frequency: "monthly",
    status: "active",
    start_date: "2026-02-01",
    created_at: "2026-02-01",
    total_paid: 0,
    total_expected: 0,
  },
];

describe("AL-2678 WP5 part 2-r2s, D2: the Partners row of a restricted person is an anonymous partner", () => {
  const build = (donor: MissionaryDonorSourceRow) =>
    buildMissionaryDonorRows({
      workerId: caller,
      monthlyDonorIds: [],
      donors: [
        { ...donor, has_gift_history: true },
        { ...sageDonor, has_gift_history: true },
      ],
      activities,
      pledges,
    });

  it.each([
    ["true", rookDonor],
    ["null", { ...rookDonor, donor_is_restricted_party: null }],
    ["missing", rookWithoutFact],
  ])(
    "a donor whose fact is %s is hidden field by field; the stats stay",
    (_label, donor) => {
      const rows = build(donor);
      const rook = rows.find((row) => row.id === ROOK);
      assert.isDefined(rook);
      expect(rook).toEqual({
        id: ROOK,
        type: null,
        status: "Active",
        total_given: null,
        last_gift_date: "2026-11-01",
        last_gift_amount: null,
        has_gift_history: null,
        frequency: "Monthly",
        score: 7,
        joined_date: "2026-01-05",
        has_active_pledge: true,
        name: "Anonymous partner",
        initials: "AP",
        email: "",
        phone: "",
        mobile: undefined,
        work_phone: undefined,
        preferred_contact: "email",
        avatar_url: undefined,
        location: "",
        address: {},
        work_address: undefined,
        website: undefined,
        organization: undefined,
        title: undefined,
        birthday: undefined,
        anniversary: undefined,
        spouse: undefined,
        notes: undefined,
        tags: [],
        activities: [],
        recurring_donations: [],
        is_anonymous: true,
      });
      notShown(rook);
    },
  );

  it("a donor whose fact is false and who chose to be named is shown by name", () => {
    const sage = build(rookDonor).find((row) => row.id === SAGE);
    assert.isDefined(sage);
    expect(sage.name).toBe("Donor Sage");
    expect(sage.email).toBe("sage@example.test");
    expect(sage.is_anonymous).toBe(false);
    expect(sage.has_gift_history).toBe(true);
    expect(sage.activities.map((a) => a.id)).toEqual(["act-sage"]);
  });
});

const profile = {
  id: caller,
  email: "cole@example.test",
  first_name: "Cole",
  last_name: "Worker",
  full_name: null,
  display_name: null,
  phone: null,
  avatar_url: null,
};

const missionary = {
  id: "assignment-cole",
  tenant_id: tenant,
  profile_id: caller,
  bio: null,
  mission_field: null,
  funding_goal: null,
  current_funding: null,
  tagline: null,
  location: null,
  phone: null,
  timezone: null,
  region: null,
  cover_url: null,
  social_links: null,
};

const gift = (id: string, donorId: string | null, amount: number) => ({
  id,
  donor_id: donorId,
  amount,
  currency: "usd",
  status: "completed",
  donation_type: "one_time",
  is_recurring: false,
  gift_date: "2026-11-03",
  created_at: "2026-11-03",
});

const taskFor = (id: string, donor: MissionaryPortalTaskRow["donor"]) => ({
  id,
  missionary_id: caller,
  donor_id: donor?.id ?? null,
  title: "Follow up",
  description: null,
  task_type: "call",
  status: "not_started",
  priority: "none",
  sort_key: 1,
  due_date: null,
  completed_at: null,
  created_at: "2026-11-03",
  updated_at: "2026-11-03",
  donor,
});

const namedByReader = (
  donor: Pick<
    MissionaryDonorSourceRow,
    "giving_preferences" | "donor_is_restricted_party"
  >,
) =>
  donor.donor_is_restricted_party === false &&
  isObjectValue(donor.giving_preferences) &&
  "defaultAnonymousToRecipient" in donor.giving_preferences &&
  donor.giving_preferences.defaultAnonymousToRecipient === false;

const embedOf = (donor: typeof rookDonor | typeof sageDonor) => ({
  id: donor.id,
  name: donor.name,
  email: donor.email,
  avatar_url: donor.avatar_url,
  named_to_worker: namedByReader(donor),
});

describe("AL-2678 WP5 part 2-r2s, D3 and D4: the portal snapshot and the tasks", () => {
  const snapshot = () =>
    buildMissionaryPortalSnapshot({
      profile,
      missionary,
      donations: [
        gift("gift-rook-1", ROOK, 1111),
        gift("gift-rook-2", ROOK, 2222),
        gift("gift-sage", SAGE, 3333),
        gift("gift-unread", "donor-not-read", 4444),
      ],
      donors: [rookDonor, sageDonor],
      monthlySupport: NO_MONTHLY_SUPPORT,
      tasks: [
        taskFor("task-rook", embedOf(rookDonor)),
        taskFor("task-sage", embedOf(sageDonor)),
      ],
      posts: [],
    });

  it("a restricted donor's relationship is an anonymous partner; the stats stay", () => {
    const rook = snapshot().donorRelationships?.find((d) => d.id === ROOK);
    assert.isDefined(rook);
    expect(rook).toMatchObject({
      displayName: "Anonymous partner",
      email: null,
      phone: null,
      avatarUrl: null,
      location: null,
      preferredContact: "anonymous",
      tags: [],
      status: "Active",
      lastGiftAt: "2026-11-01",
      giftCount: 2,
      frequency: "Monthly",
      totalGivenCents: null,
      lastGiftAmountCents: null,
    });
    notShown(rook);
  });

  it("a gift keeps its donor id only when its donor was read and is shown (Q1): amounts and dates stay", () => {
    const gifts = snapshot().recentGifts;
    expect(
      gifts?.map(({ id, donorId, amountCents, date }) => ({
        id,
        donorId,
        amountCents,
        date,
      })),
    ).toEqual([
      {
        id: "gift-rook-1",
        donorId: null,
        amountCents: 1111,
        date: "2026-11-03",
      },
      {
        id: "gift-rook-2",
        donorId: null,
        amountCents: 2222,
        date: "2026-11-03",
      },
      { id: "gift-sage", donorId: SAGE, amountCents: 3333, date: "2026-11-03" },
      {
        id: "gift-unread",
        donorId: null,
        amountCents: 4444,
        date: "2026-11-03",
      },
    ]);
  });

  it("a task keeps the donor id and hides the restricted donor's name, e-mail and photo", () => {
    const tasks = snapshot().tasks;
    expect(tasks?.find((t) => t.id === "task-rook")).toHaveProperty("donor", {
      id: ROOK,
      name: "Anonymous partner",
      email: null,
      avatar_url: null,
    });
    expect(tasks?.find((t) => t.id === "task-sage")).toHaveProperty("donor", {
      id: SAGE,
      name: "Donor Sage",
      email: "sage@example.test",
      avatar_url: null,
    });
    notShown(snapshot());
  });

  it.each([
    ["false", false],
    ["null", null],
    ["missing", undefined],
  ])(
    "mapMissionaryTask hides a donor whose reader flag is %s (AL-2671 lane A4b: the task reader decides restriction and anonymity in SQL)",
    (_label, flag) => {
      const donor: NonNullable<MissionaryPortalTaskRow["donor"]> =
        embedOf(sageDonor);

      if (flag === undefined) {
        delete donor.named_to_worker;
      } else {
        donor.named_to_worker = flag;
      }

      expect(mapMissionaryTask(taskFor("task-sage", donor)).donor).toEqual({
        id: SAGE,
        name: "Anonymous partner",
        email: null,
        avatar_url: null,
      });
    },
  );
});

describe("AL-2678 WP5 part 2-r2s, D7: a metrics gift keeps its donor id only for a shown donor", () => {
  it("nulls the restricted donor's id, keeps the shown donor's and every amount", () => {
    const gifts = [
      { id: "g1", donor_id: ROOK, amount: 1111 },
      { id: "g2", donor_id: SAGE, amount: 3333 },
    ];

    const donors = [
      {
        id: ROOK,
        named_to_worker: true,
        donor_is_restricted_party: true,
      },
      {
        id: SAGE,
        named_to_worker: true,
        donor_is_restricted_party: false,
      },
    ];

    expect(redactAnonymousGiftDonors(gifts, donors)).toEqual([
      { id: "g1", donor_id: null, amount: 1111 },
      { id: "g2", donor_id: SAGE, amount: 3333 },
    ]);
  });

  it("a donor row read without the fact hides the gift's donor", () => {
    expect(
      redactAnonymousGiftDonors(
        [{ id: "g1", donor_id: SAGE }],
        [
          {
            id: SAGE,
            named_to_worker: true,
          },
        ],
      ),
    ).toEqual([{ id: "g1", donor_id: null }]);
  });
});

const followerEmbed = (donor: typeof rookDonor | typeof sageDonor) => ({
  id: donor.id,
  name: donor.name,
  avatar_url: donor.avatar_url ?? "https://example.test/sage.png",
  status: "active",
  total_given: 3333,
  last_gift_date: "2026-11-01",
  giving_preferences: donor.giving_preferences,
  donor_is_restricted_party: donor.donor_is_restricted_party,
});

function joinedDonor(embed: ReturnType<typeof followerEmbed>, _wrap: boolean) {
  return {
    donor_name: embed.name,
    donor_avatar_url: embed.avatar_url,
    donor_total_given: embed.total_given,
    donor_named_to_worker: namedByReader(embed),
  };
}

const followerRow = (
  id: string,
  donor: typeof rookDonor | typeof sageDonor,
  wrap: boolean,
) => ({
  id,
  donor_id: donor.id,
  status: "pending",
  access_level: "view",
  created_at: "2026-11-04",
  updated_at: "2026-11-04",
  ...joinedDonor(followerEmbed(donor), wrap),
});

const get = () =>
  followers.GET(
    new NextRequest("https://app.test/api/follower-requests?status=pending", {
      headers: {
        authorization: "Bearer test-token",
        "x-asym-role-class": "missionary",
      },
    }),
  );

const approve = () =>
  follower.PATCH(
    new NextRequest(`https://app.test/api/follower-requests/${requestId}`, {
      method: "PATCH",
      headers: {
        authorization: "Bearer test-token",
        "x-asym-role-class": "missionary",
        "content-type": "application/json",
      },
      body: JSON.stringify({ status: "approved", access_level: "view" }),
    }),
    { params: Promise.resolve({ requestId }) },
  );

describe("AL-2678 WP5 part 2-r2s, D5: follower requests", () => {
  beforeEach(() => {
    rejected.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        try {
          return await send(input, init);
        } catch (error) {
          rejected.push(error);
          throw error;
        }
      }),
    );
    followerRows = [];
    decision = null;
  });
  afterEach(() => {
    vi.unstubAllGlobals();

    if (rejected.length > 0) {
      throw new AggregateError(
        rejected.splice(0),
        "Unexpected offline request",
      );
    }
  });

  it.each([
    ["an object", false],
    ["an array", true],
  ])(
    "GET hides a restricted donor whose embed is %s: no id, the label, AP, no photo",
    async (_label, wrap) => {
      followerRows = [
        followerRow("req-rook", rookDonor, wrap),
        followerRow("req-sage", sageDonor, wrap),
      ];
      const response = await get();

      const body: unknown = await response.json();

      const { requests } = z
        .object({ requests: z.array(z.unknown()) })
        .parse(body);

      const byId = (id: string) =>
        requests.find((request) => {
          assert(isObjectValue(request));

          return "id" in request && request.id === id;
        });

      expect(response.status).toBe(200);
      expect(byId("req-rook")).toEqual({
        id: "req-rook",
        donor_id: null,
        name: "Anonymous partner",
        avatar_url: null,
        is_donor: true,
        access_level: "view",
        status: "pending",
        created_at: "2026-11-04",
        initials: "AP",
      });
      expect(byId("req-sage")).toMatchObject({
        donor_id: SAGE,
        name: "Donor Sage",
        initials: "DS",
      });
      notShown(body);
    },
  );

  it("GET hides a donor whose row lacks the reader's flag (AL-2671 lane A4b: the follower reader decides restriction and anonymity in SQL)", async () => {
    const row = followerRow("req-sage", sageDonor, false);

    const { donor_named_to_worker: _gone, ...joined } = row;

    followerRows = [joined];

    const response = await get();
    await expect(response.json()).resolves.toHaveProperty(
      "requests.0",
      expect.objectContaining({
        donor_id: null,
        name: "Anonymous partner",
        avatar_url: null,
        initials: "AP",
      }),
    );
  });

  it.each([
    ["an object", false],
    ["an array", true],
  ])(
    "PATCH answers a restricted donor's request with no donor (embed as %s)",
    async (_label, wrap) => {
      decision = {
        ...followerRow("req-rook", rookDonor, wrap),
        status: "approved",
      };
      const response = await approve();

      const body: unknown = await response.json();

      expect(response.status).toBe(200);
      expect(body).toHaveProperty("request", {
        id: "req-rook",
        donor_id: null,
        status: "approved",
        access_level: "view",
        created_at: "2026-11-04",
        updated_at: "2026-11-04",
        donor: null,
        name: "Anonymous partner",
        initials: "AP",
      });
      notShown(body);
    },
  );

  it("PATCH answers a shown donor's request with the donor's id, name and photo only (fix 7)", async () => {
    decision = {
      ...followerRow("req-sage", sageDonor, true),
      status: "approved",
    };

    const body: unknown = await (await approve()).json();

    expect(body).toHaveProperty("request", {
      id: "req-sage",
      donor_id: SAGE,
      status: "approved",
      access_level: "view",
      created_at: "2026-11-04",
      updated_at: "2026-11-04",
      donor: {
        id: SAGE,
        name: "Donor Sage",
        avatar_url: "https://example.test/sage.png",
      },
      name: "Donor Sage",
      initials: "DS",
    });
  });
});
