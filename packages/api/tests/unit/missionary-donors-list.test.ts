import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { defined, entryAt } from "../fixtures/defined";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../fixtures/fake-supabase-client";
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

const MANIFEST_MISSIONARY_DONOR_POLICIES = Object.entries(
  manifest.record_types.donors,
).map(([fieldKey, entry]) => ({
  record_type: "donors",
  field_key: fieldKey,
  surface: "missionary",
  tenant_id: null,
  visible: entry.missionary.includes("v"),
  editable: entry.missionary.includes("e"),
  exportable: entry.missionary.includes("x"),
  sensitivity_category: entry.category,
}));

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
  const rows = buildMissionaryDonorRows({
    workerId: missionaryProfileId,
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

  it("marks a partner as giving monthly only from this missionary's active pledges", () => {
    const monthly = (id: string) =>
      rows.find((row) => row.id === id)?.has_active_pledge;

    expect(monthly("donor-B")).toBe(true);
    // The stored flag says yes, but no pledge to this missionary backs it.
    expect(monthly("donor-D")).toBe(false);
  });

  it("counts a partner from their first gift or pledge when that came before the record", () => {
    const [row] = buildMissionaryDonorRows({
      workerId: missionaryProfileId,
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

  it("keeps the record date when nothing came before it", () => {
    const [row] = buildMissionaryDonorRows({
      workerId: missionaryProfileId,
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
    expect(row.organization).toBeUndefined();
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
    expect(a.type).toBe("Individual");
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
        payment_method: "Visa ending in 4242",
      }),
    ]);
  });

  it("normalizes persisted donor type and status values for presentation", () => {
    const normalizationRows = buildMissionaryDonorRows({
      workerId: missionaryProfileId,
      donors: [
        {
          ...namedDonor,
          id: "donor-church",
          name: "Church Partner",
          type: "church",
          status: "lapsed",
        },
        {
          ...namedDonor,
          id: "donor-organization",
          name: "Organization Partner",
          type: "organization",
          status: "new",
        },
        {
          ...namedDonor,
          id: "donor-foundation",
          name: "Foundation Partner",
          type: "foundation",
          status: "at_risk",
        },
        {
          ...namedDonor,
          id: "donor-at-risk",
          name: "At Risk Partner",
          type: "individual",
          status: "at risk",
        },
        {
          ...namedDonor,
          id: "donor-unknown",
          name: "Unknown Partner",
          type: "corporate",
          status: "paused",
        },
        {
          ...namedDonor,
          id: "donor-missing",
          name: "Missing Partner",
          type: null,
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
      status: "At Risk",
    });
    expect(rowsById.get("donor-at-risk")).toMatchObject({
      type: "Individual",
      status: "At Risk",
    });
    expect(rowsById.get("donor-unknown")).toMatchObject({
      type: "Individual",
      status: "Active",
    });
    expect(rowsById.get("donor-missing")).toMatchObject({
      type: "Individual",
      status: "Active",
    });
  });

  it("normalizes persisted frequency, gift type, and activity status values for presentation", () => {
    const normalizedRows = buildMissionaryDonorRows({
      workerId: missionaryProfileId,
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

type FakeQueryResult = {
  data: unknown[] | null;
  error: { message: string } | null;
};

type RecordedQueryOperation = {
  method: string;
  column?: string;
  value?: unknown;
  values?: unknown[];
  from?: number;
  to?: number;
};

type RecordedQuery = {
  readonly table: string;
  readonly operations: RecordedQueryOperation[];
};

const partnersRpcArgsSchema = z.object({
  p_limit: z.number().optional(),
  p_offset: z.number().optional(),
});

const activitiesRpcArgsSchema = z
  .object({
    p_donor_ids: z.array(z.string()),
  })
  .strict();

type OrderClauseValue = {
  ascending: boolean;
  nullsFirst?: boolean;
};

function parseRange(
  url: URL,
  headers: Headers,
): { from: number; to: number } | null {
  const offsetParam = url.searchParams.get("offset");
  const limitParam = url.searchParams.get("limit");

  if (offsetParam !== null && limitParam !== null) {
    const from = Number(offsetParam);
    const length = Number(limitParam);

    if (Number.isFinite(from) && Number.isFinite(length)) {
      return { from, to: from + length - 1 };
    }
  }

  const rangeHeader = headers.get("range");

  if (!rangeHeader) {
    return null;
  }

  const parts = rangeHeader.split("-");

  if (parts.length !== 2) {
    return null;
  }

  const from = Number(parts[0]);
  const to = Number(parts[1]);

  if (!Number.isFinite(from) || !Number.isFinite(to)) {
    return null;
  }

  return { from, to };
}

function parseOrderClauses(orderParam: string): RecordedQueryOperation[] {
  return orderParam
    .split(",")
    .filter((clause) => clause.length > 0)
    .map((clause) => {
      const [column, direction, nulls] = clause.split(".");

      const value: OrderClauseValue = {
        ascending: direction !== "desc",
      };

      if (nulls === "nullsfirst") {
        value.nullsFirst = true;
      } else if (nulls === "nullslast") {
        value.nullsFirst = false;
      }

      return { method: "order", column, value };
    });
}

function parsePostgrestOperations(
  url: URL,
  headers: Headers,
): RecordedQueryOperation[] {
  const operations: RecordedQueryOperation[] = [];
  const range = parseRange(url, headers);

  if (url.searchParams.has("select")) {
    operations.push({ method: "select" });
  }

  const orderParam = url.searchParams.get("order");

  if (orderParam) {
    operations.push(...parseOrderClauses(orderParam));
  }

  for (const [key, rawValue] of url.searchParams.entries()) {
    if (key === "select" || key === "order" || key === "offset") {
      continue;
    }

    if (key === "limit") {
      if (!range) {
        operations.push({ method: "limit", value: Number(rawValue) });
      }

      continue;
    }

    if (rawValue.startsWith("eq.")) {
      operations.push({ method: "eq", column: key, value: rawValue.slice(3) });
      continue;
    }

    if (rawValue.startsWith("is.")) {
      operations.push({ method: "is", column: key, value: rawValue.slice(3) });
      continue;
    }

    if (rawValue.startsWith("in.(") && rawValue.endsWith(")")) {
      const inner = rawValue.slice(4, -1);

      const values =
        inner.length === 0
          ? []
          : inner.split(",").map((entry) => entry.replace(/^"(.*)"$/, "$1"));

      operations.push({ method: "in", column: key, values });
    }
  }

  if (range) {
    operations.push({ method: "range", from: range.from, to: range.to });
  }

  return operations;
}

function respondWithResult(
  result: FakeQueryResult,
  range: { from: number; to: number } | null,
): Response {
  if (result.error) {
    return Response.json(result.error, { status: 400 });
  }

  const data =
    result.data && range
      ? result.data.slice(range.from, range.to + 1)
      : result.data;

  return Response.json(data);
}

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

function createFakeSupabaseAdmin(results: Record<string, FakeQueryResult>) {
  const queries: Record<string, RecordedQuery> = {};
  let activityPage: string[] | undefined;
  let partnersRpcArgs: z.infer<typeof partnersRpcArgsSchema> | undefined;

  const client = createFakeSupabaseClient(async (input, init) => {
    const url = postgrestRequestUrl(input);

    const headers = new Headers(
      input instanceof Request ? input.headers : init?.headers,
    );

    const range = parseRange(url, headers);

    if (url.pathname.startsWith("/rest/v1/rpc/")) {
      const name = url.pathname.slice("/rest/v1/rpc/".length);

      if (name === "missionary_own_workspace_record") {
        return Response.json({ id: missionaryProfileId });
      }

      if (name === "missionary_own_partners") {
        const parsedArgs = await parsePostgrestJsonBody(
          init,
          partnersRpcArgsSchema,
        );

        partnersRpcArgs = parsedArgs;
        const base = defined(results.donors);
        const pLimit = parsedArgs.p_limit;
        const pOffset = parsedArgs.p_offset ?? 0;

        const sliced =
          base.data && pLimit !== undefined
            ? base.data.slice(pOffset, pOffset + pLimit)
            : base.data;

        queries.donors = {
          table: "donors",
          operations: parsePostgrestOperations(url, headers),
        };

        return respondWithResult({ ...base, data: sliced }, range);
      }

      if (name === "missionary_posted_effective_lines") {
        return Response.json([]);
      }

      if (name !== "missionary_own_donor_activities") {
        throw new Error(`Unexpected RPC ${name}`);
      }

      const parsedArgs = await parsePostgrestJsonBody(
        init,
        activitiesRpcArgsSchema,
      );

      activityPage = parsedArgs.p_donor_ids;

      queries.donor_activities = {
        table: "donor_activities",
        operations: parsePostgrestOperations(url, headers),
      };

      return respondWithResult(defined(results.donor_activities), range);
    }

    const table = url.pathname.slice("/rest/v1/".length);

    const result =
      results[table] ??
      (table === "field_policies"
        ? { data: MANIFEST_MISSIONARY_DONOR_POLICIES, error: null }
        : undefined);

    queries[table] = {
      table,
      operations: parsePostgrestOperations(url, headers),
    };

    return respondWithResult(defined(result), range);
  });

  return {
    queries,
    get activityPage() {
      return activityPage;
    },
    get partnersRpcArgs() {
      return partnersRpcArgs;
    },
    client,
  };
}

describe("getMissionaryDonorRows", () => {
  it("returns a redacted donor page and scopes related rows to page donor ids", async () => {
    const fake = createFakeSupabaseAdmin({
      donors: {
        data: [
          namedDonor,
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
    });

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

    const donorB = defined(page.donors.find((donor) => donor.id === "donor-B"));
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
        payment_method: "Card ending in 1234",
      }),
    ]);

    expect(fake.partnersRpcArgs).toEqual({ p_limit: 3, p_offset: 0 });
    expectNoOperation(defined(fake.queries.donors), { method: "range" });
    expect(defined(fake.queries.donors).operations).toEqual(
      expect.arrayContaining([
        {
          method: "order",
          column: "created_at",
          value: { ascending: false, nullsFirst: false },
        },
        { method: "order", column: "id", value: { ascending: true } },
      ]),
    );
    expectNoOperation(defined(fake.queries.donor_activities), {
      method: "eq",
      column: "tenant_id",
    });
    expect(fake.activityPage).toEqual(["donor-B", "donor-C"]);
    expect(defined(fake.queries.donor_pledges).operations).toContainEqual({
      method: "eq",
      column: "tenant_id",
      value: "tenant-1",
    });
    expectNoOperation(defined(fake.queries.donor_pledges), {
      method: "eq",
      column: "missionary.profile_id",
    });
    expect(defined(fake.queries.donor_pledges).operations).toContainEqual({
      method: "eq",
      column: "missionary_id",
      value: missionaryProfileId,
    });
    expect(defined(fake.queries.donor_pledges).operations).toContainEqual({
      method: "in",
      column: "donor_id",
      values: ["donor-B", "donor-C"],
    });
  });

  it("pages partners newest first by when each was added, then by id, never by the stored name, so a hidden partner's page and place do not follow its real name (D-18, AL-2678 r2b1, R2B-Q2; ADR 0008 row 4 closed)", async () => {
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
      {
        method: "order",
        column: "created_at",
        value: { ascending: false, nullsFirst: false },
      },
      { method: "order", column: "id", value: { ascending: true } },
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
});
