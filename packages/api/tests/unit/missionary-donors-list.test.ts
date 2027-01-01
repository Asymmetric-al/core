import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { partnerListPageAt } from "@asym/database/partner-gift";

import { defined, entryAt } from "../fixtures/defined";
import { createDonorListClient } from "../fixtures/missionary-donors-client";
import type {
  FakeQueryResult,
  RecordedQuery,
} from "../fixtures/missionary-donors-client";
import {
  buildMissionaryDonorRows,
  getMissionaryDonorRows,
} from "../../src/missionary-portal/donors";

const manifestSchema = z.object({
  record_types: z.object({
    donors: z.record(
      z.string(),
      z.object({ category: z.string(), missionary: z.string() }),
    ),
    parties: z.record(
      z.string(),
      z.object({ category: z.string(), missionary: z.string() }),
    ),
    org_profiles: z.record(
      z.string(),
      z.object({ category: z.string(), missionary: z.string() }),
    ),
  }),
});

const manifest = manifestSchema.parse(
  JSON.parse(
    readFileSync(
      path.resolve(
        import.meta.dirname,
        "../../../../docs/security/field-policies/manifest.json",
      ),
      "utf-8",
    ),
  ),
);

const MANIFEST_MISSIONARY_DONOR_POLICIES = (
  ["donors", "parties", "org_profiles"] as const
).flatMap((recordType) =>
  Object.entries(manifest.record_types[recordType]).map(
    ([fieldKey, entry]) => ({
      record_type: recordType,
      field_key: fieldKey,
      surface: "missionary",
      tenant_id: null,
      visible: entry.missionary.includes("v"),
      editable: entry.missionary.includes("e"),
      exportable: entry.missionary.includes("x"),
      sensitivity_category: entry.category,
    }),
  ),
);

/**
 * TDD — the missionary "Partners" list is built + redacted SERVER-side so the
 * client never receives raw identity for an anonymous donor.
 * Spec DONOR_ANONYMITY_GUEST_GIVING_SPEC §7.2 / §12.1.
 */

const missionaryProfileId = "prof-1";

const anonDonor = {
  id: "donor-A",
  missionary_id: "prof-1",
  ministry_assignment_id: "prof-1",
  name: "Ada Lovelace",
  email: "ada@example.com",
  phone: "+1-555-0100",
  mobile: "+1-555-0101",
  preferred_contact: "email",
  avatar_url: "https://cdn/a.png",
  location: "Chiang Mai",
  address: { street: "1 Analytical Way", city: "Chiang Mai" },
  organization: "Babbage Co",
  notes: "met at conference",
  tags: ["major-donor"],
  type: "Individual",
  status: "Active",
  total_given: 50_000,
  last_gift_date: "2026-07-01",
  last_gift_amount: 10_000,
  frequency: "Monthly",
  score: 90,
  has_active_pledge: true,
  created_at: "2025-01-01",
  giving_preferences: { defaultAnonymousToRecipient: true },
};

const namedDonor = {
  ...anonDonor,
  id: "donor-B",
  name: "Blaise Pascal",
  email: "blaise@example.com",
  phone: "+1-555-0200",
  location: "Paris",
  tags: ["monthly"],
  giving_preferences: { defaultAnonymousToRecipient: false },
  named_to_worker: true,
  donor_is_restricted_party: false,
};

const emptyPrefsDonor = {
  ...anonDonor,
  id: "donor-D",
  name: "Clara Empty",
  email: "clara.empty@example.com",
  phone: "+1-555-0300",
  mobile: "+1-555-0301",
  location: "Lisbon",
  address: { street: "3 Empty Lane", city: "Lisbon" },
  organization: "Empty Prefs Org",
  notes: "empty prefs private note",
  tags: ["empty-prefs-tag"],
  giving_preferences: {},
};

const nullPrefsDonor = {
  ...anonDonor,
  id: "donor-E",
  name: "Null Prefs",
  email: "null.prefs@example.com",
  phone: "+1-555-0400",
  mobile: "+1-555-0401",
  location: "Oslo",
  address: { street: "4 Null Court", city: "Oslo" },
  organization: "Null Prefs Org",
  notes: "null prefs private note",
  tags: ["null-prefs-tag"],
  giving_preferences: null,
};

const { giving_preferences: _missingGivingPreferences, ...missingPrefsDonor } =
  {
    ...anonDonor,
    id: "donor-F",
    name: "Missing Prefs",
    email: "missing.prefs@example.com",
    phone: "+1-555-0500",
    mobile: "+1-555-0501",
    location: "Quito",
    address: { street: "5 Missing Road", city: "Quito" },
    organization: "Missing Prefs Org",
    notes: "missing prefs private note",
    tags: ["missing-prefs-tag"],
  };

const otherMissionaryDonor = {
  ...namedDonor,
  id: "donor-C",
  missionary_id: "prof-OTHER",
  ministry_assignment_id: "prof-OTHER",
  name: "Not Mine",
  email: "notmine@example.com",
};

const activities = [
  {
    id: "act-A",
    donor_id: "donor-A",
    type: "note",
    date: "2026-07-01",
    created_at: "2026-07-01",
    title: "Called Ada",
    note: "ada@example.com follow-up",
  },
  {
    id: "act-D",
    donor_id: "donor-D",
    type: "note",
    date: "2026-07-01",
    created_at: "2026-07-01",
    title: "Called Clara Empty",
    note: "clara.empty@example.com follow-up",
  },
  {
    id: "act-E",
    donor_id: "donor-E",
    type: "note",
    date: "2026-07-01",
    created_at: "2026-07-01",
    title: "Called Null Prefs",
    note: "null.prefs@example.com follow-up",
  },
  {
    id: "act-F",
    donor_id: "donor-F",
    type: "note",
    date: "2026-07-01",
    created_at: "2026-07-01",
    title: "Called Missing Prefs",
    note: "missing.prefs@example.com follow-up",
  },
];

const pledges = [
  {
    id: "anonymous-sensitive-pledge-id",
    donor_id: "donor-A",
    missionary_id: "prof-1",
    ministry_assignment_id: "prof-1",
    amount: 100,
    frequency: "Monthly",
    status: "active",
    start_date: "2040-01-02",
    created_at: "2026-01-01",
    end_date: "2041-03-04",
    next_payment_date: "2040-02-03",
    total_paid: 424_242,
    total_expected: 515_151,
    payments_completed: 6060,
    payments_remaining: 7070,
    payment_method: "Sensitive Anonymous ACH",
  },
  {
    id: "pl-B",
    donor_id: "donor-B",
    missionary_id: "prof-1",
    ministry_assignment_id: "prof-1",
    amount: 250,
    frequency: "Weekly",
    status: "active",
    start_date: "2026-02-01",
    created_at: "2026-02-01",
    total_paid: 750,
    total_expected: 1500,
    payment_method: "Visa ending in 4242",
  },
];

describe("buildMissionaryDonorRows", () => {
  it("keeps absent activity and pledge dates distinct from the donor's join date", () => {
    const result = buildMissionaryDonorRows({
      workerId: missionaryProfileId,
      monthlyDonorIds: [],
      donors: [namedDonor],
      activities: [
        {
          id: "note",
          donor_id: namedDonor.id,
          created_at: null,
          title: "Undated",
        },
      ],
      pledges: [
        {
          id: "pledge",
          donor_id: namedDonor.id,
          amount: 250,
          created_at: null,
          total_paid: 0,
          total_expected: 500,
        },
      ],
    });

    expect(result).toMatchObject([
      {
        joined_date: namedDonor.created_at,
        activities: [{ date: null }],
        recurring_donations: [
          { start_date: null, total_paid: 0, total_expected: 500 },
        ],
      },
    ]);
  });

  const rows = buildMissionaryDonorRows({
    workerId: missionaryProfileId,
    monthlyDonorIds: ["donor-B"],
    donors: [
      anonDonor,
      namedDonor,
      emptyPrefsDonor,
      nullPrefsDonor,
      missingPrefsDonor,
      otherMissionaryDonor,
    ],
    activities,
    pledges,
  });

  it("marks a named partner as giving monthly only from this missionary's monthly support", () => {
    const monthly = (id: string) =>
      rows.find((row) => row.id === id)?.has_active_pledge;

    expect(monthly("donor-B")).toBe(true);

    const [unbacked] = buildMissionaryDonorRows({
      workerId: missionaryProfileId,
      monthlyDonorIds: [],
      donors: [{ ...namedDonor, has_active_pledge: true }],
      activities: [],
      pledges: [],
    });

    expect(unbacked?.has_active_pledge).toBe(false);
  });

  it.each([true, false])(
    "marks an unnamed partner as giving monthly from the partner reader's own answer (%s), because their pledges carry no donor id",
    (has_active_pledge) => {
      const [row] = buildMissionaryDonorRows({
        workerId: missionaryProfileId,
        monthlyDonorIds: [],
        donors: [{ ...anonDonor, has_active_pledge }],
        activities: [],
        pledges: [],
      });

      expect(row?.name).toBe("Anonymous partner");
      expect(row?.has_active_pledge).toBe(has_active_pledge);
      expect(row?.recurring_donations).toEqual([]);
    },
  );

  it("counts a partner from their first gift or pledge when that came before the record", () => {
    const [row] = buildMissionaryDonorRows({
      workerId: missionaryProfileId,
      monthlyDonorIds: [],
      donors: [
        {
          ...namedDonor,
          id: "donor-since",
          joined_date: "2026-07-14",
          created_at: "2026-07-14",
        },
      ],
      activities: [
        {
          id: "gift-early",
          donor_id: "donor-since",
          type: "gift",
          date: "2026-01-05",
          created_at: "2026-01-05",
          title: "Gift",
          amount: 5000,
        },
      ],
      pledges: [
        {
          ...entryAt(pledges, 1),
          id: "pledge-since",
          donor_id: "donor-since",
          start_date: "2026-03-01",
          created_at: "2026-03-01",
        },
      ],
    });

    expect(row?.joined_date).toBe("2026-01-05");
  });

  it("answers the day of a first gift known only from its activity, not the stored midnight, so no reader sees the month before", () => {
    const [row] = buildMissionaryDonorRows({
      workerId: missionaryProfileId,
      monthlyDonorIds: [],
      donors: [{ ...namedDonor, id: "donor-day", joined_date: "2026-05-02" }],
      activities: [
        {
          id: "gift-day",
          donor_id: "donor-day",
          type: "gift",
          date: "2026-03-01T00:00:00+00:00",
          created_at: "2026-03-04T10:00:00+00:00",
          title: "Gift",
          amount: 5000,
        },
      ],
      pledges: [],
    });

    expect(row?.joined_date).toBe("2026-03-01");
  });

  it("keeps the record date when nothing came before it", () => {
    const [row] = buildMissionaryDonorRows({
      workerId: missionaryProfileId,
      monthlyDonorIds: [],
      donors: [{ ...namedDonor, id: "donor-new", joined_date: "2026-01-02" }],
      activities: [],
      pledges: [],
    });

    expect(row?.joined_date).toBe("2026-01-02");
  });

  it("only returns donors for THIS missionary (tenant/ownership scoping)", () => {
    expect(rows.map((r) => r.id).sort()).toEqual([
      "donor-A",
      "donor-B",
      "donor-D",
      "donor-E",
      "donor-F",
    ]);
  });

  function expectRedactedDonorRow(id: string, rawFragments: string[]) {
    const row = defined(rows.find((r) => r.id === id));
    expect(row.name).toBe("Anonymous partner");
    expect(row.email).toBe("");
    expect(row.phone).toBe("");
    expect(row.mobile).toBeUndefined();
    expect(row.avatar_url).toBeUndefined();
    expect(row.location).toBe("");
    expect(row.address).toEqual({});
    expect(row.legal_name).toBeUndefined();
    expect(row.org_type).toBeUndefined();
    expect(row.notes).toBeUndefined();
    expect(row.tags).toEqual([]);
    expect(row.activities).toEqual([]);

    const serialized = JSON.stringify(row);

    for (const fragment of rawFragments) {
      expect(serialized).not.toContain(fragment);
    }

    return row;
  }

  it("redacts the anonymous donor — Anonymous partner + zero identifiers", () => {
    const a = expectRedactedDonorRow("donor-A", [
      "Ada",
      "ada@example.com",
      "555-0100",
      "555-0101",
      "Chiang Mai",
      "1 Analytical Way",
      "Babbage",
      "met at conference",
      "major-donor",
      "Called Ada",
      "follow-up",
    ]);

    // Unqualified money is unavailable; non-monetary support stats stay visible (§7.2)
    expect(a.total_given).toBeNull();
    expect(a.last_gift_date).toBe("2026-07-01");
    expect(a.last_gift_amount).toBeNull();
    expect(a.frequency).toBe("Monthly");
    expect(a.score).toBe(90);
    expect(a.status).toBe("Active");
    expect(a.has_active_pledge).toBe(true);
    expect(a.joined_date).toBe("2025-01-01");
    expect(a.type).toBeNull();
    expect(a.recurring_donations).toEqual([]);

    const serialized = JSON.stringify(a);

    for (const fragment of [
      "anonymous-sensitive-pledge-id",
      "Sensitive Anonymous ACH",
      "2040-01-02",
      "2041-03-04",
      "2040-02-03",
      "424242",
      "515151",
      "6060",
      "7070",
    ]) {
      expect(serialized).not.toContain(fragment);
    }
  });

  it("redacts donors with empty, null, or missing giving_preferences", () => {
    const donorD = expectRedactedDonorRow("donor-D", [
      "Clara Empty",
      "clara.empty@example.com",
      "555-0300",
      "555-0301",
      "Lisbon",
      "3 Empty Lane",
      "Empty Prefs Org",
      "empty prefs private note",
      "empty-prefs-tag",
      "Called Clara Empty",
    ]);

    const donorE = expectRedactedDonorRow("donor-E", [
      "Null Prefs",
      "null.prefs@example.com",
      "555-0400",
      "555-0401",
      "Oslo",
      "4 Null Court",
      "Null Prefs Org",
      "null prefs private note",
      "null-prefs-tag",
      "Called Null Prefs",
    ]);

    const donorF = expectRedactedDonorRow("donor-F", [
      "Missing Prefs",
      "missing.prefs@example.com",
      "555-0500",
      "555-0501",
      "Quito",
      "5 Missing Road",
      "Missing Prefs Org",
      "missing prefs private note",
      "missing-prefs-tag",
      "Called Missing Prefs",
    ]);

    expect([
      donorD.is_anonymous,
      donorE.is_anonymous,
      donorF.is_anonymous,
    ]).toEqual([true, true, true]);
  });

  it("shows the named (consented) donor in full", () => {
    const b = defined(rows.find((r) => r.id === "donor-B"));
    expect(b.name).toBe("Blaise Pascal");
    expect(b.email).toBe("blaise@example.com");
    expect(b.phone).toBe("+1-555-0200");
    expect(b.recurring_donations).toEqual([
      expect.objectContaining({
        id: "pl-B",
        amount: 250,
        frequency: "Weekly",
      }),
    ]);
  });

  it("answers no payment method, for a named or an anonymous donor", () => {
    expect(JSON.stringify(pledges)).toMatch(/payment_method.+ACH.+4242/);
    expect(JSON.stringify(rows)).not.toMatch(/payment_method|ACH|4242/);
  });

  it("uses documented kind and status values for presentation", () => {
    const normalizationRows = buildMissionaryDonorRows({
      workerId: missionaryProfileId,
      monthlyDonorIds: [],
      donors: [
        {
          ...namedDonor,
          id: "donor-church",
          name: "Church Partner",
          party_kind: "org",
          org_type: "church",
          status: "lapsed",
        },
        {
          ...namedDonor,
          id: "donor-organization",
          name: "Organization Partner",
          party_kind: "org",
          status: "new",
        },
        {
          ...namedDonor,
          id: "donor-foundation",
          name: "Foundation Partner",
          party_kind: "org",
          org_type: "foundation",
          legal_name: "The Foundation",
          status: "at_risk",
        },
        {
          ...namedDonor,
          id: "donor-at-risk",
          name: "At Risk Partner",
          party_kind: "person",
          status: "at risk",
        },
        {
          ...namedDonor,
          id: "donor-unknown",
          name: "Unknown Partner",
          party_kind: "household",
          status: "paused",
        },
        {
          ...namedDonor,
          id: "donor-missing",
          name: "Missing Partner",
          party_kind: null,
          status: null,
        },
      ],
      activities: [],
      pledges: [],
    });

    const rowsById = new Map(normalizationRows.map((row) => [row.id, row]));

    expect(rowsById.get("donor-church")).toMatchObject({
      type: "Church",
      status: "Lapsed",
    });
    expect(rowsById.get("donor-organization")).toMatchObject({
      type: "Organization",
      status: "New",
    });
    expect(rowsById.get("donor-foundation")).toMatchObject({
      type: "Organization",
      org_type: "foundation",
      legal_name: "The Foundation",
      status: "At Risk",
    });
    expect(rowsById.get("donor-at-risk")).toMatchObject({
      type: "Person",
      status: "At Risk",
    });
    expect(rowsById.get("donor-unknown")).toMatchObject({
      type: "Household",
      status: "Active",
    });
    expect(rowsById.get("donor-missing")).toMatchObject({
      type: null,
      status: "Active",
    });
  });

  it("normalizes persisted frequency, gift type, and activity status values for presentation", () => {
    const normalizedRows = buildMissionaryDonorRows({
      workerId: missionaryProfileId,
      monthlyDonorIds: [],
      donors: [
        {
          ...namedDonor,
          id: "donor-normalized",
          name: "Normalized Partner",
          frequency: "monthly",
        },
      ],
      activities: [
        {
          id: "act-normalized",
          donor_id: "donor-normalized",
          type: "gift",
          date: "2026-07-01",
          created_at: "2026-07-01",
          title: "Normalized gift",
          status: "failed",
          gift_type: "online",
        },
      ],
      pledges: [
        {
          id: "pledge-normalized",
          donor_id: "donor-normalized",
          missionary_id: "missionary-row-id-1",
          amount: 250,
          frequency: "quarterly",
          status: "active",
          start_date: "2026-02-01",
          created_at: "2026-02-01",
          total_paid: 750,
          total_expected: 1500,
        },
      ],
    });

    expect(normalizedRows).toHaveLength(1);
    expect(normalizedRows[0]).toMatchObject({
      frequency: "Monthly",
      activities: [
        expect.objectContaining({
          status: "Failed",
          gift_type: "Online",
        }),
      ],
      recurring_donations: [
        expect.objectContaining({
          frequency: "Quarterly",
        }),
      ],
    });
  });

  it("leaks NO raw identity of anonymous donors anywhere in their payloads", () => {
    for (const id of ["donor-A", "donor-D", "donor-E", "donor-F"]) {
      expect(rows.find((r) => r.id === id)?.name).toBe("Anonymous partner");
    }
  });
});

function expectNoOperation(
  query: RecordedQuery,
  expected: {
    method: string;
    column?: string;
  },
) {
  expect(query.operations).not.toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        method: expected.method,
        column: expected.column,
      }),
    ]),
  );
}

function createFakeSupabaseAdmin(
  results: Record<string, FakeQueryResult>,
  monthlyDonorIds: readonly string[] = [],
) {
  return createDonorListClient(
    results,
    missionaryProfileId,
    MANIFEST_MISSIONARY_DONOR_POLICIES,
    monthlyDonorIds,
  );
}

describe("getMissionaryDonorRows", () => {
  it("returns a redacted donor page and scopes related rows to page donor ids", async () => {
    const fake = createFakeSupabaseAdmin(
      {
        kinds: {
          data: [
            {
              donor_id: "donor-C",
              party_kind: "org",
              org_type: "school",
              legal_name: "The School",
            },
          ],
          error: null,
        },
        donors: {
          data: [
            { ...namedDonor, list_mark: "mark-1" },
            { ...namedDonor, id: "donor-C", name: "Charles Babbage" },
            { ...namedDonor, id: "donor-D", name: "Dorothy Vaughan" },
          ],
          error: null,
        },
        donor_activities: {
          data: [
            {
              id: "act-B",
              donor_id: "donor-B",
              type: "note",
              date: "2026-07-01",
              created_at: "2026-07-01",
              title: "Blaise note",
            },
            {
              id: "act-C",
              donor_id: "donor-C",
              type: "note",
              date: "2026-07-02",
              created_at: "2026-07-02",
              title: "Charles note",
            },
          ],
          error: null,
        },
        donor_pledges: {
          data: [
            {
              id: "pledge-B",
              donor_id: "donor-B",
              missionary_id: "missionary-row-id-1",
              amount: 50,
              frequency: "Monthly",
              status: "active",
              start_date: "2026-07-01",
              created_at: "2026-07-01",
              total_paid: 50,
              total_expected: 100,
              payment_method: "Card ending in 1234",
            },
          ],
          error: null,
        },
      },
      ["donor-C"],
    );

    const page = await getMissionaryDonorRows({
      sessionClient: fake.client,
      assignmentId: "assignment-1",
      profileId: missionaryProfileId,
      tenantId: "tenant-1",
      limit: 2,
      offset: 0,
    });

    expect(page.donors.map((donor) => donor.id)).toEqual([
      "donor-B",
      "donor-C",
    ]);
    expect(page.hasMore).toBe(true);
    expect(page.nextOffset).toBe(2);
    expect(page).toHaveProperty("listMark", "mark-1");
    expect(JSON.stringify(page.donors)).not.toContain("mark-1");

    const donorB = defined(page.donors.find((donor) => donor.id === "donor-B"));
    expect(donorB.type).toBeNull();
    expect(page.donors.find((row) => row.id === "donor-C")).toMatchObject({
      type: "Organization",
      org_type: "school",
      legal_name: "The School",
    });
    expect(donorB.activities).toEqual([
      expect.objectContaining({
        id: "act-B",
        title: "Blaise note",
      }),
    ]);
    expect(donorB.recurring_donations).toEqual([
      expect.objectContaining({
        id: "pledge-B",
        amount: 50,
        frequency: "Monthly",
      }),
    ]);
    expect(JSON.stringify(page)).not.toMatch(/payment_method|1234/);

    expect(fake.partnersRpcArgs).toEqual({ p_limit: 3, p_offset: 0 });
    expectNoOperation(defined(fake.queries.donors), { method: "range" });
    expect(defined(fake.queries.donors).operations).toEqual(
      expect.arrayContaining([
        { method: "order", column: "place", value: { ascending: true } },
      ]),
    );
    expectNoOperation(defined(fake.queries.donor_activities), {
      method: "eq",
      column: "tenant_id",
    });
    expect(fake.activityPage).toEqual(["donor-B", "donor-C"]);
    expect(fake.pledgesRpcArgs).toEqual([
      { p_donor_ids: ["donor-B", "donor-C"], p_limit: 500 },
      {
        p_donor_ids: ["donor-B", "donor-C"],
        p_after_id: "pledge-B",
        p_limit: 500,
      },
    ]);
    expect(fake.queries.donor_pledges).toBeUndefined();
    expect(page.donors.map((donor) => donor.has_active_pledge)).toEqual([
      false,
      true,
    ]);
    expect(fake.monthlySupportRpcArgs).toEqual([
      { p_donor_ids: ["donor-B", "donor-C"] },
    ]);
  });

  it.each([
    { rows: 0, hasMore: false, nextOffset: null },
    { rows: 2, hasMore: false, nextOffset: null },
    { rows: 3, hasMore: true, nextOffset: 2 },
  ])(
    "answers $rows rows with a page the browser reads unchanged",
    async ({ rows: count, hasMore, nextOffset }) => {
      const fake = createFakeSupabaseAdmin({
        donors: {
          data: [
            { ...namedDonor, own_partner: true, can_edit: true },
            {
              ...namedDonor,
              id: "donor-C",
              named_to_worker: false,
              own_partner: true,
              can_edit: true,
            },
            { ...namedDonor, id: "donor-D" },
          ].slice(0, count),
          error: null,
        },
        donor_activities: { data: [], error: null },
        donor_pledges: { data: [], error: null },
      });

      const page = await getMissionaryDonorRows({
        sessionClient: fake.client,
        assignmentId: "assignment-1",
        profileId: missionaryProfileId,
        tenantId: "tenant-1",
        limit: 2,
        offset: 0,
      });

      const sent: unknown = await Response.json(page).json();
      const read = partnerListPageAt(0).parse(sent);

      expect(read).toEqual(sent);
      expect(read).toMatchObject({ hasMore, nextOffset });
      expect(
        read.donors.map(({ id, is_anonymous, can_edit }) => ({
          id,
          is_anonymous,
          can_edit,
        })),
      ).toEqual(
        [
          { id: "donor-C", is_anonymous: true, can_edit: false },
          { id: "donor-B", is_anonymous: false, can_edit: true },
        ].slice(0, count),
      );
    },
  );

  it("lists a partner's pledges newest first, then by id, whatever order the reader pages them in", async () => {
    const pledge = (id: string, created_at: string | null) => ({
      id,
      donor_id: "donor-B",
      missionary_id: "missionary-row-id-1",
      amount: 50,
      frequency: "Monthly",
      status: "active",
      start_date: "2026-07-01",
      created_at,
      total_paid: 50,
      total_expected: 100,
    });

    const fake = createFakeSupabaseAdmin({
      donors: { data: [namedDonor], error: null },
      donor_activities: { data: [], error: null },
      donor_pledges: {
        data: [
          pledge("a-oldest", "2026-05-01T00:00:00Z"),
          pledge("b-newest", "2026-07-01T00:00:00Z"),
          pledge("c-newest", "2026-07-01T00:00:00Z"),
          pledge("d-undated", null),
        ],
        error: null,
      },
    });

    const page = await getMissionaryDonorRows({
      sessionClient: fake.client,
      assignmentId: "assignment-1",
      profileId: missionaryProfileId,
      tenantId: "tenant-1",
      limit: 25,
      offset: 0,
    });

    expect(
      entryAt(page.donors, 0).recurring_donations.map(({ id }) => id),
    ).toEqual(["d-undated", "b-newest", "c-newest", "a-oldest"]);
  });

  it("throws a sanitized 500 error when the partner kind reader fails", async () => {
    const fake = createFakeSupabaseAdmin({
      donors: { data: [namedDonor], error: null },
      donor_activities: { data: [], error: null },
      donor_pledges: { data: [], error: null },
      kinds: { data: null, error: { message: "kind query failed" } },
    });

    await expect(
      getMissionaryDonorRows({
        sessionClient: fake.client,
        assignmentId: "assignment-1",
        profileId: missionaryProfileId,
        tenantId: "tenant-1",
        limit: 25,
        offset: 0,
      }),
    ).rejects.toMatchObject({ status: 500, message: "Internal error" });
  });

  it("throws a sanitized 500 error when the pledge reader fails", async () => {
    const fake = createFakeSupabaseAdmin({
      donors: { data: [namedDonor], error: null },
      donor_activities: { data: [], error: null },
      donor_pledges: { data: null, error: { message: "pledge query failed" } },
    });

    await expect(
      getMissionaryDonorRows({
        sessionClient: fake.client,
        assignmentId: "assignment-1",
        profileId: missionaryProfileId,
        tenantId: "tenant-1",
        limit: 25,
        offset: 0,
      }),
    ).rejects.toMatchObject({ status: 500, message: "Internal error" });
  });

  it("pages partners by the place the database gave each, never by the stored name, so a hidden partner's page and place do not follow its real name (D-18, AL-2678 r2b1, R2B-Q2; ADR 0008 row 4 closed)", async () => {
    const fake = createFakeSupabaseAdmin({
      donors: { data: [], error: null },
    });

    await getMissionaryDonorRows({
      sessionClient: fake.client,
      assignmentId: "assignment-1",
      profileId: missionaryProfileId,
      tenantId: "tenant-1",
      limit: 25,
      offset: 0,
    });

    expect(
      defined(fake.queries.donors).operations.filter(
        (operation) => operation.method === "order",
      ),
    ).toEqual([
      { method: "order", column: "place", value: { ascending: true } },
    ]);
  });

  it("throws a sanitized 500 error when a related activity query fails (AL-2671)", async () => {
    const fake = createFakeSupabaseAdmin({
      donors: {
        data: [namedDonor],
        error: null,
      },
      donor_activities: {
        data: null,
        error: { message: "activity query failed" },
      },
      donor_pledges: {
        data: [],
        error: null,
      },
    });

    await expect(
      getMissionaryDonorRows({
        sessionClient: fake.client,
        assignmentId: "assignment-1",
        profileId: missionaryProfileId,
        tenantId: "tenant-1",
        limit: 25,
        offset: 0,
      }),
    ).rejects.toMatchObject({ status: 500, message: "Internal error" });
  });

  it("A10/N5: projects address, title, notes, and tags through missionary field_policies even when assignment is omitted", async () => {
    const fake = createFakeSupabaseAdmin({
      donors: {
        data: [
          {
            ...namedDonor,
            title: "Pastor",
            notes: "Private CRM note",
            tags: ["major-donor"],
            address: { street: "100 Main St", city: "Paris" },
          },
        ],
        error: null,
      },
      donor_activities: { data: [], error: null },
      donor_pledges: { data: [], error: null },
    });

    const page = await getMissionaryDonorRows({
      sessionClient: fake.client,
      assignmentId: "assignment-1",
      profileId: missionaryProfileId,
      tenantId: "tenant-1",
      limit: 10,
      offset: 0,
    });

    expect(page.donors).toHaveLength(1);
    const row = entryAt(page.donors, 0);
    expect(row.name).toBe("Blaise Pascal");
    expect(row.address).toEqual({});
    expect(row.title).toBeUndefined();
    expect(row.notes).toBeUndefined();
    expect(row.tags).toEqual([]);
  });

  it("projects party_kind, org_type, and legal_name through missionary field_policies and strips denied or anonymous fields", async () => {
    const restrictedPolicies = MANIFEST_MISSIONARY_DONOR_POLICIES.filter(
      (policy) =>
        !(
          policy.record_type === "parties" && policy.field_key === "party_kind"
        ) &&
        !(
          policy.record_type === "org_profiles" &&
          (policy.field_key === "org_type" || policy.field_key === "legal_name")
        ),
    );

    const hiddenAll = createDonorListClient(
      {
        kinds: {
          data: [
            {
              donor_id: "donor-C",
              party_kind: "org",
              org_type: "school",
              legal_name: "The School",
            },
          ],
          error: null,
        },
        donors: {
          data: [{ ...namedDonor, id: "donor-C", name: "Charles Babbage" }],
          error: null,
        },
        donor_activities: { data: [], error: null },
        donor_pledges: { data: [], error: null },
      },
      missionaryProfileId,
      [
        ...restrictedPolicies,
        {
          record_type: "parties",
          field_key: "party_kind",
          surface: "missionary",
          tenant_id: null,
          visible: false,
          editable: false,
          exportable: false,
          sensitivity_category: "contact",
        },
        {
          record_type: "org_profiles",
          field_key: "org_type",
          surface: "missionary",
          tenant_id: null,
          visible: false,
          editable: false,
          exportable: false,
          sensitivity_category: "contact",
        },
        {
          record_type: "org_profiles",
          field_key: "legal_name",
          surface: "missionary",
          tenant_id: null,
          visible: false,
          editable: false,
          exportable: false,
          sensitivity_category: "contact",
        },
      ],
    );

    const hiddenPage = await getMissionaryDonorRows({
      sessionClient: hiddenAll.client,
      assignmentId: "assignment-1",
      profileId: missionaryProfileId,
      tenantId: "tenant-1",
      limit: 10,
      offset: 0,
    });

    const hiddenRow = entryAt(hiddenPage.donors, 0);
    expect(hiddenRow.type).toBeNull();
    expect(hiddenRow.org_type).toBeUndefined();
    expect(hiddenRow.legal_name).toBeUndefined();

    const kindOnlyClient = createDonorListClient(
      {
        kinds: {
          data: [
            {
              donor_id: "donor-C",
              party_kind: "org",
              org_type: "school",
              legal_name: "The School",
            },
            {
              donor_id: "donor-A",
              party_kind: "org",
              org_type: "church",
              legal_name: "Hidden Church",
            },
          ],
          error: null,
        },
        donors: {
          data: [
            { ...namedDonor, id: "donor-C", name: "Charles Babbage" },
            {
              ...anonDonor,
              id: "donor-A",
              named_to_worker: false,
              donor_is_restricted_party: false,
            },
          ],
          error: null,
        },
        donor_activities: { data: [], error: null },
        donor_pledges: { data: [], error: null },
      },
      missionaryProfileId,
      [
        ...restrictedPolicies,
        {
          record_type: "parties",
          field_key: "party_kind",
          surface: "missionary",
          tenant_id: null,
          visible: true,
          editable: false,
          exportable: false,
          sensitivity_category: "contact",
        },
        {
          record_type: "org_profiles",
          field_key: "org_type",
          surface: "missionary",
          tenant_id: null,
          visible: false,
          editable: false,
          exportable: false,
          sensitivity_category: "contact",
        },
        {
          record_type: "org_profiles",
          field_key: "legal_name",
          surface: "missionary",
          tenant_id: null,
          visible: true,
          editable: false,
          exportable: false,
          sensitivity_category: "contact",
        },
      ],
    );

    const partialPage = await getMissionaryDonorRows({
      sessionClient: kindOnlyClient.client,
      assignmentId: "assignment-1",
      profileId: missionaryProfileId,
      tenantId: "tenant-1",
      limit: 10,
      offset: 0,
    });

    const partialNamed = defined(
      partialPage.donors.find((donor) => donor.id === "donor-C"),
    );

    expect(partialNamed.type).toBe("Organization");
    expect(partialNamed.org_type).toBeUndefined();
    expect(partialNamed.legal_name).toBe("The School");

    const partialAnon = defined(
      partialPage.donors.find((donor) => donor.id === "donor-A"),
    );

    expect(partialAnon.type).toBeNull();
    expect(partialAnon.org_type).toBeUndefined();
    expect(partialAnon.legal_name).toBeUndefined();
  });

  it("selects only the supported missionary_supporters columns without organization, spouse, or dropped legacy fields", async () => {
    const fake = createDonorListClient(
      {
        donors: { data: [namedDonor], error: null },
        donor_activities: { data: [], error: null },
        donor_pledges: { data: [], error: null },
      },
      missionaryProfileId,
      MANIFEST_MISSIONARY_DONOR_POLICIES,
    );

    await getMissionaryDonorRows({
      sessionClient: fake.client,
      assignmentId: "assignment-1",
      profileId: missionaryProfileId,
      tenantId: "tenant-1",
      limit: 10,
      offset: 0,
    });

    const selectOp = fake.queries.donors?.operations.find(
      (op) => op.method === "select",
    );

    expect(selectOp).toBeDefined();

    const selectedColumns = z
      .string()
      .parse(selectOp?.value)
      .split(",")
      .map((column) => column.trim())
      .filter(Boolean);

    expect(selectedColumns).toEqual([
      "place",
      "id",
      "name",
      "email",
      "phone",
      "mobile",
      "work_phone",
      "preferred_contact",
      "avatar_url",
      "location",
      "website",
      "birthday",
      "anniversary",
      "contact_wish",
      "first_gift_date",
      "last_gift_date",
      "frequency",
      "has_active_pledge",
      "created_at",
      "donor_is_restricted_party",
      "named_to_worker",
      "own_partner",
      "can_edit",
      "list_mark",
    ]);
  });
});
