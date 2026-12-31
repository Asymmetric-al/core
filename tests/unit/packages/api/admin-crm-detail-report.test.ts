import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { staffGiverRows } from "../../../../packages/api/tests/fixtures/staff-giver-readers";
import {
  communicationPolicyRows,
  staffAssignment,
} from "../../../../packages/api/tests/fixtures/staff-person-communications";
import { standardWorker } from "../../../../packages/api/tests/fixtures/worker-names";
import type { JsonObject } from "../../../../packages/database/types/json";
import { z } from "zod";

import { parseAdminCrmReportParams } from "../../../../packages/api/src/admin/crm/reports/query";
import { assert, describe, expect, it, vi } from "vitest";
import { serializeAdminCrmReportCsv } from "../../../../packages/api/src/admin/crm/reports/export-projection";
import { crmPersonRecordDocument } from "./admin/crm-person-record-document";
import { ownRows } from "./admin/organization-funds-fixture";
import { staffReportAnswer } from "./admin/staff-report-document";
import { policies } from "./projection/fixtures";

import { staffWorkerName } from "../../../../packages/api/src/shared/staff-worker-name";
import { loadRecordWorkers } from "../../../../packages/api/src/admin/crm/detail/person-record";
import { getAdminCrmDonorDetail } from "../../../../packages/api/src/admin/crm/detail/service";
import { deriveGiftHistoryRows } from "../../../../packages/api/src/admin/crm/gift-history-row-model";
import {
  buildAdminCrmReport,
  buildAdminCrmExportGroups,
} from "../../../../packages/api/src/admin/crm/reports/service";

type Row = JsonObject & {
  id?: string;
  posted_gift_id?: string;
};

const text = z.coerce.string();

const parameters = z.looseObject({
  p_contribution_ids: z.array(z.string()).optional(),
});

class QueryBuilder {
  private readonly filters: ((row: Row) => boolean)[] = [];
  private limitCount: number | null = null;
  private readonly orders: { column: string; ascending: boolean }[] = [];
  private rangeWindow: { from: number; to: number } | null = null;

  private readonly rows: Row[];
  constructor(rows: Row[]) {
    this.rows = rows;
  }

  eq(column: string, value: unknown) {
    this.filters.push((row) => row[column] === value);

    return this;
  }

  neq(column: string, value: unknown) {
    this.filters.push((row) => row[column] !== value);

    return this;
  }

  in(column: string, values: unknown[]) {
    this.filters.push((row) => values.includes(row[column]));

    return this;
  }

  not(column: string, operation: string, value: unknown) {
    if (operation !== "is" || value !== null) {
      throw new Error("Unexpected not filter");
    }

    this.filters.push(
      (row) => row[column] !== null && row[column] !== undefined,
    );

    return this;
  }
  or(conditions: string) {
    const fields = conditions.split(",").map((term) => term.split(".eq."));
    this.filters.push((row) =>
      fields.some(
        ([column, value]) =>
          column !== undefined && column !== "" && row[column] === value,
      ),
    );

    return this;
  }
  gte(column: string, value: string) {
    this.filters.push((row) => text.parse(row[column] ?? "") >= value);

    return this;
  }

  lte(column: string, value: string) {
    this.filters.push((row) => text.parse(row[column] ?? "") <= value);

    return this;
  }

  order(column: string, options?: { ascending?: boolean }) {
    this.orders.push({ column, ascending: options?.ascending ?? true });

    return this;
  }

  limit(count: number) {
    this.limitCount = count;

    return this;
  }

  range(from: number, to: number) {
    this.rangeWindow = { from, to };

    return this;
  }

  resolveRows() {
    let rows = this.rows.filter((row) =>
      this.filters.every((filter) => filter(row)),
    );

    if (this.orders.length > 0) {
      rows = rows.toSorted((left, right) => {
        for (const { column, ascending } of this.orders) {
          const compared = text
            .parse(left[column] ?? "")
            .localeCompare(text.parse(right[column] ?? ""));

          if (compared !== 0) {
            return ascending ? compared : -compared;
          }
        }

        return 0;
      });
    }

    if (this.rangeWindow) {
      rows = rows.slice(this.rangeWindow.from, this.rangeWindow.to + 1);
    }

    return this.limitCount === null ? rows : rows.slice(0, this.limitCount);
  }
}

function readRows(query: QueryBuilder, params: URLSearchParams) {
  for (const [column, term] of params) {
    if (column === "select" || column === "offset" || column === "limit") {
      continue;
    }

    if (column === "order") {
      for (const sort of term.split(",")) {
        const [field, direction] = sort.split(".");

        if (!field) {
          throw new Error("Missing order column");
        }

        query.order(field, { ascending: direction !== "desc" });
      }
    } else if (column === "or") {
      query.or(term.slice(1, -1));
    } else if (term.startsWith("eq.")) {
      query.eq(column, term.slice(3));
    } else if (term.startsWith("neq.")) {
      query.neq(column, term.slice(4));
    } else if (term.startsWith("in.(")) {
      query.in(column, term.slice(4, -1).split(","));
    } else if (term.startsWith("gte.")) {
      query.gte(column, term.slice(4));
    } else if (term.startsWith("lte.")) {
      query.lte(column, term.slice(4));
    } else if (term === "not.is.null") {
      query.not(column, "is", null);
    } else {
      throw new Error(`Unexpected report filter ${column}: ${term}`);
    }
  }

  const offset = params.get("offset");
  const limit = params.get("limit");

  if (offset !== null && limit !== null) {
    query.range(Number(offset), Number(offset) + Number(limit) - 1);
  } else if (limit !== null) {
    query.limit(Number(limit));
  }

  return query.resolveRows();
}

function createSupabaseFixture(
  tables: Record<string, Row[]>,
  recordError?: { code?: string; message: string },
  viewer: { tenantId?: string; seesGivers?: boolean } = {},
) {
  const own = ownRows(tables, viewer.tenantId ?? "tenant-1");
  const from = vi.fn();
  const candidateQuery = vi.fn();
  const noteRequests: [route: string, value: string][] = [];

  const rpc = vi.fn((name: string, args: z.infer<typeof parameters>) => {
    if (name === "staff_receipt_delivery_states") {
      return (tables.staff_receipt_delivery_states ?? []).filter((row) =>
        args.p_contribution_ids?.includes(text.parse(row.contribution_id)),
      );
    }

    const rows = staffGiverRows(name, tables, args);

    if (rows) {
      return rows;
    }

    throw new Error(`Unexpected RPC ${name}`);
  });

  const personRecord = vi.fn((args: unknown) =>
    crmPersonRecordDocument(own, args, viewer),
  );

  const sessionClient = createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const route = pathname.slice("/rest/v1/".length);
    const notes = new Headers(init?.headers).get("x-asym-crm-notes");

    if (notes !== null) {
      noteRequests.push([route, notes]);
    }

    if (route === "rpc/staff_giving_report_snapshot") {
      return staffReportAnswer(
        own,
        await parsePostgrestJsonBody(init, z.json()),
        { seesGivers: viewer.seesGivers ?? true },
      );
    }

    if (route === "rpc/staff_crm_person_record") {
      const args = await parsePostgrestJsonBody(init, z.json());

      return recordError
        ? Response.json(recordError, { status: 400 })
        : Response.json(personRecord(args));
    }

    if (route === "rpc/crm_duplicate_pairs") {
      const args = await parsePostgrestJsonBody(
        init,
        z.object({
          p_tenant_id: z.string(),
          p_donor_id: z.string(),
          p_limit: z.number(),
        }),
      );

      candidateQuery(args);

      const rows = (tables.crm_duplicate_pairs ?? []).filter(
        (row) =>
          row.tenant_id === args.p_tenant_id &&
          row.status === "open" &&
          row.right_donor_id !== null &&
          (row.left_donor_id === args.p_donor_id ||
            row.right_donor_id === args.p_donor_id ||
            row.original_id === args.p_donor_id),
      );

      return Response.json(rows.slice(0, args.p_limit + 1));
    }

    if (route === "missionaries") {
      from(route);

      const links = (own.missionaries ?? []).map(({ id, tenant_id }) => ({
        id: z.string().parse(id),
        tenant_id,
        party_id: id,
      }));

      return Response.json(readRows(new QueryBuilder(links), searchParams));
    }

    if (route === "rpc/crm_party_rows") {
      if (searchParams.get("party_id")?.startsWith("in.")) {
        const workers = z
          .array(
            z.object({
              id: z.string(),
              party: z
                .object({
                  display_name: z.string(),
                  security_level: z.string(),
                  public_alias: z.string().nullable(),
                })
                .nullish(),
            }),
          )
          .parse(own.missionaries ?? []);

        const rows = workers.map(({ id, party }) => ({
          party_id: id,
          worker_id: id,
          display_name: staffWorkerName(party),
          lifecycle_status: "active",
          ...own.crm_party_rows?.find((row) => row.worker_id === id),
        }));

        return Response.json(readRows(new QueryBuilder(rows), searchParams));
      }

      const rows =
        own.crm_party_rows ??
        own.donors?.map((donor) => ({
          tenant_id: donor.tenant_id,
          party_id: donor.party_id,
          donor_id: donor.id,
          display_name: donor.name,
          email: donor.email ?? null,
          phone: donor.phone ?? null,
          location: null,
          tags: [],
          party_kind: "person",
          lifecycle_status: "active",
          has_login: true,
          org_type: null,
        }));

      return Response.json(
        readRows(new QueryBuilder(rows ?? []), searchParams),
      );
    }

    if (route.startsWith("rpc/")) {
      const args = await parsePostgrestJsonBody(init, parameters);
      const rows = rpc(route.slice(4), args);

      return Response.json(readRows(new QueryBuilder(rows), searchParams));
    }

    from(route);

    if (route === "field_policies") {
      return Response.json(communicationPolicyRows());
    }

    if (route === "org_profiles") {
      return Response.json(
        readRows(new QueryBuilder(tables.org_profiles ?? []), searchParams),
      );
    }

    if (route === "donors") {
      return Response.json(
        readRows(new QueryBuilder(own.donors ?? []), searchParams),
      );
    }

    return Response.json(
      { code: "42501", message: "permission denied" },
      { status: 403 },
    );
  });

  return {
    sessionClient,
    from,
    candidateQuery,
    rpc,
    personRecord,
    noteRequests,
  };
}

const baseTables = {
  crm_duplicate_pairs: [
    {
      pair_id: "candidate-1",
      tenant_id: "tenant-1",
      status: "open",
      confidence: "possible",
      confidence_rank: 2,
      signals: ["same_phone"],
      found_at: "2026-01-05T00:00:00Z",
      left_donor_id: "donor-1",
      left_party_id: "party-1",
      left_display_name: "Ada Donor",
      left_party_kind: "person",
      left_org_type: null,
      right_donor_id: "donor-2",
      right_party_id: "party-2",
      right_display_name: "Pat Partner",
      right_party_kind: "person",
      right_org_type: null,
    },
  ],
  donations: [
    {
      amount: 12_500,
      created_at: "2026-05-10T00:00:00.000Z",
      currency: "usd",
      donation_type: "one_time",
      donor_id: "donor-1",
      fund_id: "fund-1",
      id: "donation-1",
      is_recurring: false,
      missionary_id: "missionary-1",
      status: "completed",
      tenant_id: "tenant-1",
    },
  ],
  donor_activities: [
    { id: "unrelated", donor_id: "donor-2", type: "note", title: "unrelated" },
    {
      "owner.tenant_id": "tenant-1",
      amount: null,
      created_at: "2026-05-11T00:00:00.000Z",
      date: "2026-05-11T00:00:00.000Z",
      description: "Called after receipt send.",
      donor_id: "donor-1",
      id: "activity-1",
      title: "Care call",
      type: "call",
    },
  ],
  donor_pledges: [
    {
      amount: 5000,
      donor_id: "donor-1",
      frequency: "monthly",
      fund_id: "fund-1",
      id: "pledge-1",
      missionary_id: "missionary-1",
      next_payment_date: "2026-01-01",
      status: "active",
      tenant_id: "tenant-1",
      updated_at: "2026-05-11T00:00:00.000Z",
    },
  ],
  donors: [
    {
      email: "ada@example.test",
      id: "donor-1",
      party_id: "party-1",
      last_gift_date: "2026-05-10T00:00:00.000Z",
      missionary_id: "missionary-1",
      name: "Ada Donor",
      notes: "Prefers a call after major gifts.",
      organization: null,
      phone: "555-0100",
      profile_id: "profile-1",
      status: "active",
      tenant_id: "tenant-1",
      total_given: 12_500,
      type: "individual",
    },
  ],
  funds: [{ id: "fund-1", tenant_id: "tenant-1", name: "General Fund" }],
  missionaries: [standardWorker("missionary-1", "tenant-1", "Mina Missionary")],
  staged_gifts: [
    {
      created_at: "2026-05-10T00:00:00.000Z",
      crm_post_status: "posted",
      donation_id: "donation-1",
      fund_id: "fund-1",
      id: "staged-gift-1",
      missionary_id: "missionary-1",
      posted_at: "2026-05-10T00:01:00.000Z",
      receipt_status: "sent",
      status: "posted",
      tenant_id: "tenant-1",
      twenty_record_id: "twenty-gift-1",
    },
  ],
};

const importedGift = (id: string) =>
  ({
    donations: [],
    staged_gifts: [],
    posted_gifts: [
      {
        id,
        tenant_id: "tenant-1",
        donor_id: "donor-1",
        donation_id: null,
        amount: 7000,
        fee_cover_amount_cents: 0,
        posted_at: "2026-02-18T12:00:01.000Z",
      },
    ],
    posted_gift_effective_lines: [
      {
        tenant_id: "tenant-1",
        posted_gift_id: id,
        legal_entity_id: "le-1",
        gift_date: "2026-02-18",
        currency: "usd",
        effective_amount_cents: 6500,
        fund_id: "fund-1",
        missionary_id: null,
        donor_id: "donor-1",
        is_anonymous: false,
        recorded_outside_asym: true,
      },
    ],
  }) satisfies Record<string, Row[]>;

describe("Phase 5 CRM donor detail and reports", () => {
  const partyRow = {
    tenant_id: "tenant-1",
    party_id: "party-1",
    party_kind: "person",
    org_type: null,
    display_name: "Ada Donor",
    donor_id: "donor-1",
    lifecycle_status: "active",
    has_login: false,
    email: null,
    phone: null,
    location: null,
    tags: [],
  };

  function readRecord(overrides: Record<string, Row[]>) {
    const { sessionClient } = createSupabaseFixture({
      ...baseTables,
      ...overrides,
    });

    return getAdminCrmDonorDetail({
      assignment: staffAssignment("tenant-1"),
      donorId: "donor-1",
      isTenantAdministrator: false,
      sessionClient,
      tenantId: "tenant-1",
    });
  }

  it.each(["merged", "archived", "deceased", "inactive"])(
    "shows the list lifecycle %s independently of giving",
    async (status) => {
      const detail = await readRecord({
        crm_party_rows: [{ ...partyRow, lifecycle_status: status }],
      });

      expect(detail.donor).toMatchObject({
        status,
        hasLogin: false,
        detailsWithheld: false,
      });
    },
  );

  it.each([
    { tags: [null] },
    { party_kind: "org", org_type: "future" },
    { lifecycle_status: "future" },
    { has_login: "unknown" },
  ])("reports malformed list data as a server error for %o", async (fields) => {
    await expect(
      readRecord({ crm_party_rows: [{ ...partyRow, ...fields }] }),
    ).rejects.toMatchObject({ status: 500 });
  });

  it("answers not found when the list has no party row", async () => {
    await expect(readRecord({ crm_party_rows: [] })).rejects.toMatchObject({
      status: 404,
      message: "CRM donor record not found.",
    });
  });

  it("answers not found when the list row belongs to another donor", async () => {
    await expect(
      readRecord({ crm_party_rows: [{ ...partyRow, donor_id: "donor-2" }] }),
    ).rejects.toMatchObject({
      status: 404,
      message: "CRM donor record not found.",
    });
  });

  it("answers not found when the donor has no party link", async () => {
    await expect(
      readRecord({ donors: [{ ...baseTables.donors[0], party_id: null }] }),
    ).rejects.toMatchObject({
      status: 404,
      message: "CRM donor record not found.",
    });
  });

  it("resolves worker names beyond the first 150 in the selected organization", async () => {
    const workers = Array.from({ length: 151 }, (_, i) => ({
      id: `worker-${i}`,
    }));

    const { sessionClient } = createSupabaseFixture({
      missionaries: [
        ...workers.map(({ id }) =>
          standardWorker(id, "tenant-1", `Name for ${id}`),
        ),
        standardWorker("other", "tenant-2", "Other worker"),
      ],
    });

    const { names } = await loadRecordWorkers(sessionClient, "tenant-1", [
      ...workers,
      { id: "other" },
    ]);

    expect(names.size).toBe(151);
    expect(names.get("worker-150")).toBe("Name for worker-150");
    expect(names.has("other")).toBe(false);
  });

  it.each(["Valley team", "Name withheld"])(
    "uses the list name %s on the record and its gifts",
    async (name) => {
      const { sessionClient } = createSupabaseFixture({
        ...baseTables,
        donors: [
          {
            ...baseTables.donors[0],
            party_id: "party-1",
            location: "Park Lane",
            title: "Teacher",
            avatar_url: "https://example.test/photo",
            tags: ["school"],
          },
        ],
        crm_party_rows: [
          {
            tenant_id: "tenant-1",
            party_id: "party-1",
            party_kind: "person",
            lifecycle_status: "active",
            has_login: true,
            org_type: null,
            display_name: name,
            donor_id: null,
            email: null,
            phone: null,
            location: null,
            tags: null,
          },
        ],
      });

      const detail = await getAdminCrmDonorDetail({
        assignment: staffAssignment("tenant-1"),
        donorId: "donor-1",
        isTenantAdministrator: true,
        sessionClient,
        tenantId: "tenant-1",
      });

      expect(detail.donor).toMatchObject({
        name,
        email: null,
        phone: null,
        profileId: null,
        hasLogin: true,
        detailsWithheld: true,
        notesPreview: null,
        title: null,
        location: null,
        avatarUrl: null,
        tags: [],
        status: "active",
      });
      expect(detail.giftHistory).toMatchObject([
        { amountCents: 12_500, shared: { donorName: name } },
      ]);
      expect(detail.timeline.map((entry) => entry.kind)).toEqual(["gift"]);
      expect(detail.timelineActivityTruncated).toBe(false);
      expect(JSON.stringify(detail)).not.toMatch(
        /Ada Donor|ada@example|Called after/,
      );
    },
  );

  it.each([
    ["person", null, true, null],
    [null, null, true, null],
    ["org", "church", true, "River Fellowship"],
    ["org", null, true, "River Fellowship"],
    ["org", "church", false, null],
  ] as const)(
    "reads the documented kind %s and type %s with a visible name %s",
    async (kind, orgType, named, primaryOrganization) => {
      const { sessionClient } = createSupabaseFixture({
        ...baseTables,
        donors: [
          {
            ...baseTables.donors[0],
            type: "Individual",
            organization: "Old text",
          },
        ],
        org_profiles: [
          {
            tenant_id: "tenant-2",
            id: "party-1",
            legal_name: "Foreign organization",
          },
          {
            tenant_id: "tenant-1",
            id: "party-2",
            legal_name: "Unrelated organization",
          },
          {
            tenant_id: "tenant-1",
            id: "party-1",
            legal_name: "River Fellowship",
          },
        ],
        crm_party_rows: [
          {
            tenant_id: "tenant-1",
            party_id: "party-1",
            donor_id: named ? "donor-1" : null,
            display_name: "River",
            party_kind: kind,
            lifecycle_status: "active",
            has_login: false,
            org_type: orgType,
            email: null,
            phone: null,
            location: null,
            tags: named ? [] : null,
          },
        ],
      });

      const detail = await getAdminCrmDonorDetail({
        assignment: staffAssignment("tenant-1"),
        donorId: "donor-1",
        isTenantAdministrator: false,
        sessionClient,
        tenantId: "tenant-1",
      });

      expect(detail.donor).toMatchObject({
        kind,
        orgType,
        primaryOrganization,
        hasLogin: false,
        detailsWithheld: !named,
        name: "River",
      });
      expect(detail.donor).not.toHaveProperty("organization");
      expect(detail.donor).not.toHaveProperty("type");
    },
  );

  it("reads nothing more about a person the selected organization does not have", async () => {
    const client = createSupabaseFixture(baseTables, undefined, {
      tenantId: "tenant-2",
    });

    await expect(
      getAdminCrmDonorDetail({
        assignment: staffAssignment("tenant-2"),
        tenantId: "tenant-2",
        donorId: "donor-1",
        isTenantAdministrator: false,
        sessionClient: client.sessionClient,
      }),
    ).rejects.toMatchObject({
      status: 404,
      message: "CRM donor record not found.",
    });
    expect(client.from.mock.calls).toEqual([["field_policies"], ["donors"]]);
    expect(client.candidateQuery).not.toHaveBeenCalled();
    expect(client.rpc.mock.calls.map(([name]) => name).toSorted()).toEqual([
      "staff_donor_activities",
      "staff_person_communications",
    ]);
  });

  it("lists only the commitments and activities whose giver the caller may see", async () => {
    const [pledge] = baseTables.donor_pledges;
    const activity = baseTables.donor_activities[1];

    assert.isDefined(pledge);
    assert.isDefined(activity);

    const detail = await getAdminCrmDonorDetail({
      assignment: staffAssignment("tenant-1"),
      donorId: "donor-1",
      isTenantAdministrator: false,
      sessionClient: createSupabaseFixture({
        ...baseTables,
        donor_pledges: [
          pledge,
          { ...pledge, id: "pledge-withheld", giver_withheld: true },
        ],
        donor_activities: [
          activity,
          { ...activity, id: "activity-withheld", giver_withheld: true },
        ],
      }).sessionClient,
      tenantId: "tenant-1",
    });

    expect(detail.timeline.map((entry) => entry.id).toSorted()).toEqual([
      "activity:activity-1",
      "gift:donation-1",
    ]);
    expect(detail.support).toMatchObject({
      activeRecurringCommitments: 1,
      lifetimeGivingCents: 12_500,
    });
    expect(JSON.stringify(detail)).not.toContain("withheld");
  });

  it("requests CRM notes only on the activity read and accepts plain activities from an older database", async () => {
    const client = createSupabaseFixture(baseTables);

    const detail = await getAdminCrmDonorDetail({
      assignment: staffAssignment("tenant-1"),
      donorId: "donor-1",
      isTenantAdministrator: false,
      sessionClient: client.sessionClient,
      tenantId: "tenant-1",
    });

    expect(client.noteRequests).toEqual([["rpc/staff_donor_activities", "1"]]);
    expect(detail.timeline).toMatchObject([
      {
        id: "activity:activity-1",
        kind: "activity",
        title: "Care call",
        visibility: "standard",
      },
      { id: "gift:donation-1", kind: "gift" },
    ]);
  });

  it.each([null, 0, 125])(
    "keeps activities with note-like types and amount %s as ordinary activities, even on an older database",
    async (amount) => {
      const detail = await getAdminCrmDonorDetail({
        assignment: staffAssignment("tenant-1"),
        donorId: "donor-1",
        isTenantAdministrator: false,
        sessionClient: createSupabaseFixture({
          ...baseTables,
          donor_activities: ["crm_note", "crm_note_restricted"].map((type) => ({
            ...baseTables.donor_activities[1],
            id: type,
            type,
            title: "Letter sent",
            description: "Sent on Monday",
            amount,
          })),
        }).sessionClient,
        tenantId: "tenant-1",
      });

      for (const type of ["crm_note", "crm_note_restricted"]) {
        expect(detail.timeline).toContainEqual(
          expect.objectContaining({
            id: `activity:${type}`,
            kind: "activity",
            visibility: "standard",
            title: "Letter sent",
            description: "Sent on Monday",
            amountCents: amount,
          }),
        );
      }
    },
  );

  it("puts the notes written on the person's record on the timeline as notes and keeps other activity as it was", async () => {
    const written = (
      id: string,
      type: string,
      date: string,
      author?: string,
    ) => ({
      amount: null,
      created_at: date,
      date,
      description:
        type === "note"
          ? `Words of ${id}.`
          : JSON.stringify({
              title: "Donor care note: Ada Donor",
              body: `Words of ${id}.`,
              author,
            }),
      donor_id: "donor-1",
      id,
      title: type === "note" ? "Care call" : null,
      type,
    });

    const detail = await getAdminCrmDonorDetail({
      assignment: staffAssignment("tenant-1"),
      donorId: "donor-1",
      isTenantAdministrator: true,
      sessionClient: createSupabaseFixture({
        ...baseTables,
        donor_activities: [
          ...baseTables.donor_activities,
          written(
            "note-1",
            "crm_note",
            "2026-06-02T09:30:00.000Z",
            "Adaeze Okonkwo",
          ),
          written("note-2", "crm_note_restricted", "2026-06-03T09:30:00.000Z"),
          written("activity-2", "note", "2026-06-01T09:30:00.000Z"),
        ],
      }).sessionClient,
      tenantId: "tenant-1",
    });

    const shown = (
      id: string,
      visibility: string,
      date: string,
      authorName?: string,
    ) => ({
      amountCents: null,
      authorName,
      currencyCode: null,
      description: `Words of ${id}.`,
      id: `note:${id}`,
      kind: "note",
      occurredAt: date,
      paymentStatus: null,
      source: "platform",
      title: "Donor care note: Ada Donor",
      visibility,
    });

    expect(detail.timeline.filter((entry) => entry.kind === "note")).toEqual([
      shown("note-2", "restricted", "2026-06-03T09:30:00.000Z"),
      shown("note-1", "standard", "2026-06-02T09:30:00.000Z", "Adaeze Okonkwo"),
    ]);
    expect(
      detail.timeline
        .filter((entry) => entry.kind === "activity")
        .map((entry) => [entry.id, entry.visibility]),
    ).toEqual([
      ["activity:activity-2", "standard"],
      ["activity:activity-1", "standard"],
    ]);
  });

  it("builds donor care detail without making Twenty payment truth", async () => {
    const detail = await getAdminCrmDonorDetail({
      assignment: staffAssignment("tenant-1"),
      crmWritesEnabled: false,
      donorId: "donor-1",
      isTenantAdministrator: false,
      sessionClient: createSupabaseFixture(baseTables).sessionClient,
      tenantId: "tenant-1",
    });

    expect(
      detail.timeline.filter((entry) => entry.kind === "activity"),
    ).toHaveLength(1);
    expect(detail.donor.name).toBe("Ada Donor");
    expect(detail.giftHistory[0]).toMatchObject({
      currencyCode: "USD",
      stagedGiftId: "staged-gift-1",
      twentyRecordId: null,
    });
    expect(detail.giftHistoryTruncated).toBe(false);
    expect(detail.timeline.map((entry) => entry.kind)).toEqual(
      expect.arrayContaining(["gift", "activity"]),
    );
    expect(detail.duplicateWarnings[0]).toMatchObject({
      candidateId: "donor-2",
      candidateLabel: "Pat Partner",
      confidence: null,
      score: null,
      reason: "Possible duplicate of Pat Partner",
    });
    expect(detail.support).toMatchObject({
      activeRecurringCommitments: 1,
      atRiskCommitments: 1,
      lifetimeGivingCents: 12_500,
    });
    expect(detail.privacy.missionaryContactDataExposed).toBe(false);
    expect(detail.reconciliation).toEqual({
      crmWriteMode: "disabled",
      platformPaymentTruth: true,
    });
  });

  it("says not found only when the tenant has no such record", async () => {
    const read = ({
      sessionClient,
    }: ReturnType<typeof createSupabaseFixture>) =>
      getAdminCrmDonorDetail({
        assignment: staffAssignment("tenant-1"),
        donorId: "donor-missing",
        isTenantAdministrator: false,
        sessionClient,
        tenantId: "tenant-1",
      });

    await expect(read(createSupabaseFixture(baseTables))).rejects.toMatchObject(
      { status: 404 },
    );

    // A failed read is a server error, so the page can offer Retry instead
    // of calling the record missing.
    const failing = createSupabaseFixture(baseTables, {
      message: "connection reset",
    });

    await expect(read(failing)).rejects.toMatchObject({ status: 500 });

    // A malformed id cannot name a record.
    const malformed = createSupabaseFixture(baseTables, {
      code: "22P02",
      message: "invalid input syntax",
    });

    await expect(read(malformed)).rejects.toMatchObject({ status: 404 });
  });

  it("counts only settled gifts, in any stored spelling, in the support breakdown", async () => {
    const gift = (id: string, status: string | null) => ({
      ...baseTables.donations[0],
      amount: 1000,
      id,
      status,
    });

    const detail = await getAdminCrmDonorDetail({
      assignment: staffAssignment("tenant-1"),
      donorId: "donor-1",
      isTenantAdministrator: false,
      sessionClient: createSupabaseFixture({
        ...baseTables,
        donations: [
          gift("settled-legacy", "Succeeded"),
          gift("settled-padded", " completed "),
          gift("no-status", null),
          gift("pending", "pending"),
        ],
      }).sessionClient,
      tenantId: "tenant-1",
    });

    const total = (rows: { amountCents: number }[]) =>
      rows.reduce((sum, row) => sum + row.amountCents, 0);

    expect(total(detail.support.byFund)).toBe(2000);
    expect(total(detail.support.byMissionary)).toBe(2000);
  });

  it.each([
    [0, 0],
    ["0", 0],
    [null, null],
    ["", null],
    ["   ", null],
    ["invalid", null],
    [Number.POSITIVE_INFINITY, null],
    [42, 42],
  ])(
    "projects the activity amount %j onto the timeline as %j",
    async (amount, expected) => {
      const detail = await getAdminCrmDonorDetail({
        assignment: staffAssignment("tenant-1"),
        donorId: "donor-1",
        isTenantAdministrator: false,
        sessionClient: createSupabaseFixture({
          ...baseTables,
          donor_activities: [{ ...baseTables.donor_activities[1], amount }],
        }).sessionClient,
        tenantId: "tenant-1",
      });

      expect(
        detail.timeline.find((item) => item.kind === "activity")?.amountCents,
      ).toBe(expected);
    },
  );

  it("titles each gift on the timeline by what happened to it", async () => {
    const gift = (id: string, status: string | null, extra: Row = {}) => ({
      ...baseTables.donations[0],
      id,
      status,
      ...extra,
    });

    const detail = await getAdminCrmDonorDetail({
      assignment: staffAssignment("tenant-1"),
      donorId: "donor-1",
      isTenantAdministrator: false,
      sessionClient: createSupabaseFixture({
        ...baseTables,
        donations: [
          gift("ok", "Succeeded"),
          gift("failed", "failed"),
          gift("pending", null),
          gift("refunded", "refunded", { refund_amount: 12_500 }),
        ],
      }).sessionClient,
      tenantId: "tenant-1",
    });

    const entry = (id: string) =>
      detail.timeline.find((item) => item.id === `gift:${id}`);

    expect(entry("ok")).toMatchObject({
      title: "Gift received",
      paymentStatus: "completed",
    });
    expect(entry("failed")).toMatchObject({
      title: "Gift failed",
      paymentStatus: "failed",
    });
    expect(entry("pending")).toMatchObject({
      title: "Gift pending",
      paymentStatus: "pending",
    });
    expect(entry("refunded")).toMatchObject({
      title: "Gift refunded",
      paymentStatus: "refunded",
    });
    expect(
      detail.timeline.find((item) => item.kind === "activity")?.paymentStatus,
    ).toBeNull();
  });

  it("asks for attention on a recurring gift only when no agreement can be found for it", async () => {
    const gift = (id: string, extra: Row) => ({
      ...baseTables.donations[0],
      id,
      pledge_id: null,
      recurring_interval: null,
      ...extra,
    });

    const { sessionClient } = createSupabaseFixture({
      ...baseTables,
      donations: [
        gift("monthly", { intake_format: "line_based", is_recurring: true }),
        gift("one-time", { intake_format: "line_based", is_recurring: false }),
        gift("pledged", {
          intake_format: "legacy_header",
          is_recurring: true,
          pledge_id: "pledge-1",
        }),
        gift("unlinked", {
          intake_format: "legacy_header",
          is_recurring: true,
        }),
      ],
      staged_gifts: [],
    });

    const { giftHistory } = await getAdminCrmDonorDetail({
      assignment: staffAssignment("tenant-1"),
      donorId: "donor-1",
      isTenantAdministrator: false,
      sessionClient,
      tenantId: "tenant-1",
    });

    expect(
      Object.fromEntries(
        giftHistory.map((row) => [row.id, row.shared.recurringLinkState]),
      ),
    ).toEqual({
      monthly: "agreement_linked",
      "one-time": "none",
      pledged: "agreement_linked",
      unlinked: "provider_only",
    });
    expect(
      deriveGiftHistoryRows({
        gifts: giftHistory,
        filtersSort: {
          issue: "needs_attention",
          paymentStatus: "all",
          sortDirection: "desc",
          sortField: "giftDate",
        },
      }).map((row) => row.id),
    ).toEqual(["unlinked"]);
  });

  it("titles a gift closed by a lost dispute before posting as reversed", async () => {
    const [donation] = baseTables.donations ?? [];
    const [stagedGift] = baseTables.staged_gifts ?? [];

    if (!donation || !stagedGift) {
      throw new Error("The CRM detail fixture has no gift.");
    }

    const detail = await getAdminCrmDonorDetail({
      assignment: staffAssignment("tenant-1"),
      donorId: "donor-1",
      isTenantAdministrator: false,
      sessionClient: createSupabaseFixture({
        ...baseTables,
        donations: [
          {
            ...donation,
            id: "closed",
            status: "completed",
            intake_format: "line_based",
            refund_amount: 0,
          },
        ],
        staged_gifts: [
          {
            ...stagedGift,
            donation_id: "closed",
            id: "staged-closed",
            status: "voided",
            posted_at: null,
          },
        ],
      }).sessionClient,
      tenantId: "tenant-1",
    });

    expect(
      detail.timeline.find((item) => item.id === "gift:closed"),
    ).toMatchObject({
      title: "Gift reversed",
      paymentStatus: "reversed",
    });
  });

  describe("AL-2671 FR-68, FR-77, FR-116: a gift's state on the CRM record", () => {
    const STARTED_AT = "2026-12-22T09:15:00.000Z";

    async function recordOf({
      donation = {},
      staged = {},
      extra = {},
    }: {
      donation?: Row;
      staged?: Row;
      extra?: Record<string, Row[]>;
    }) {
      const detail = await getAdminCrmDonorDetail({
        assignment: staffAssignment("tenant-1"),
        donorId: "donor-1",
        isTenantAdministrator: false,
        sessionClient: createSupabaseFixture({
          ...baseTables,
          donations: [
            {
              ...baseTables.donations[0],
              id: "paid",
              intake_format: "line_based",
              gift_date: STARTED_AT,
              created_at: STARTED_AT,
              ...donation,
            },
          ],
          staged_gifts: [
            {
              ...baseTables.staged_gifts[0],
              donation_id: "paid",
              id: "staged-paid",
              status: "needs_review",
              receipt_status: "pending",
              posted_at: null,
              gift_date: null,
              ...staged,
            },
          ],
          ...extra,
        }).sessionClient,
        tenantId: "tenant-1",
      });

      const row = detail.giftHistory.find((gift) => gift.id === "paid");
      const entry = detail.timeline.find((item) => item.id === "gift:paid");

      if (!row || !entry) {
        throw new Error("The record lists no gift.");
      }

      return { row, entry };
    }

    it("a paid gift under review is waiting, not received, and says it was started (red: Gift received)", async () => {
      const { row, entry } = await recordOf({});

      expect(entry).toMatchObject({
        title: "Gift waiting for review",
        paymentStatus: "pending",
        dateKind: "started",
        occurredAt: STARTED_AT,
      });
      expect(row.shared).toMatchObject({
        postingState: "needs_review",
        giftDatePending: true,
        receiptDue: "not_yet",
        paymentStatus: "completed",
      });
      expect(row.receiptLabel).toBe("Not yet");
    });

    it("a dated gift that is ready to post says so, under its own date", async () => {
      const { entry } = await recordOf({
        donation: { gift_date: "2026-12-21" },
        staged: { status: "ready_to_post", gift_date: "2026-12-21" },
      });

      expect(entry).toMatchObject({
        title: "Gift ready to post",
        paymentStatus: "pending",
        occurredAt: "2026-12-21",
      });
      expect(entry?.dateKind).toBeUndefined();
    });

    it("a dispute the viewer may read is on the gift; without the right to read it nothing says one exists", async () => {
      const dispute = {
        tenant_id: "tenant-1",
        donation_id: "paid",
        status: "open",
        reserved_cents: 4000,
        amount_cents: 4000,
        gift_cents: 4000,
        currency: "usd",
      };

      const seen = await recordOf({ extra: { gift_disputes: [dispute] } });
      const unseen = await recordOf({});

      expect(seen.row.shared.dispute).toEqual({
        state: "open",
        amountCents: 4000,
        currencyCode: "USD",
      });
      expect(JSON.stringify(unseen)).not.toMatch(/dispute/i);
    });

    it("a dispute on a gift from before split gifts is not on it, as in the contributions list", async () => {
      const { row } = await recordOf({
        donation: { intake_format: "legacy_header" },
        extra: {
          gift_disputes: [
            {
              tenant_id: "tenant-1",
              donation_id: "paid",
              status: "open",
              reserved_cents: 4000,
              amount_cents: 4000,
              gift_cents: 4000,
              currency: "usd",
            },
          ],
        },
      });

      expect(row.shared).not.toHaveProperty("dispute");
    });

    it("shows the receipt state the contributions list shows, without its version", async () => {
      const { row } = await recordOf({
        extra: {
          staff_receipt_delivery_states: [
            {
              contribution_id: "paid",
              state: "held",
              receipt_status: "pending",
              facts_version: 1,
              receipt_number: 12,
              reason: null,
              attempted_at: null,
              next_attempt_at: null,
            },
          ],
        },
      });

      expect(row.receiptLabel).toBe("Held");
      expect(row.shared).not.toHaveProperty("receiptDue");
    });

    it("a gift with no date at all never appears in 1970", async () => {
      const { row, entry } = await recordOf({
        donation: { gift_date: null, created_at: null },
      });

      expect(row.shared.giftDate).toBe("");
      expect(entry.occurredAt).toBe("");
      expect(JSON.stringify([row, entry])).not.toContain("1970");
    });
  });

  it("reads the person, their activities, messages and possible duplicates once each, and receipts only for listed online or legacy gifts", async () => {
    const open = async (tables: Record<string, Row[]>) => {
      const client = createSupabaseFixture(tables);

      await getAdminCrmDonorDetail({
        assignment: staffAssignment("tenant-1"),
        donorId: "donor-1",
        isTenantAdministrator: false,
        sessionClient: client.sessionClient,
        tenantId: "tenant-1",
      });

      expect(client.from.mock.calls).toEqual([
        ["field_policies"],
        ["donors"],
        ...((tables.donations?.length ?? 0) > 0 ? [["missionaries"]] : []),
      ]);
      expect(client.candidateQuery).toHaveBeenCalledOnce();
      expect(client.personRecord.mock.calls).toEqual([
        [{ p_donor_id: "donor-1", p_limit: 100 }],
      ]);

      return client.rpc.mock.calls.map(([name]) => name).toSorted();
    };

    await expect(open(baseTables)).resolves.toEqual([
      "staff_donor_activities",
      "staff_person_communications",
      "staff_receipt_delivery_states",
    ]);
    await expect(
      open({ ...baseTables, ...importedGift("posted-import") }),
    ).resolves.toEqual([
      "staff_donor_activities",
      "staff_person_communications",
    ]);
  });

  it("names the assigned worker even when the donor's old login belongs to another worker", async () => {
    const donorWithOwner = {
      ...baseTables.donors[0],
      missionary_id: "login-other",
      ministry_assignment_id: "worker-owner",
    };

    const { sessionClient } = createSupabaseFixture({
      ...baseTables,
      donors: [donorWithOwner],
      missionaries: [
        standardWorker("missionary-1", "tenant-1", "Someone Else"),
        standardWorker("worker-owner", "tenant-1", "Priya Nair"),
      ],
      profiles: [{ id: "login-other", display_name: "Someone Else" }],
    });

    const detail = await getAdminCrmDonorDetail({
      assignment: staffAssignment("tenant-1"),
      donorId: "donor-1",
      isTenantAdministrator: false,
      sessionClient,
      tenantId: "tenant-1",
    });

    expect(detail.donor).not.toHaveProperty("missionaryId");
    expect(detail.donor.missionaryName).toBe("Priya Nair");
    expect(detail.donor.ownerAssignmentId).toBe("worker-owner");
  });

  it("keeps an assignment whose worker record cannot be read, and withholds the name", async () => {
    const detail = await getAdminCrmDonorDetail({
      assignment: staffAssignment("tenant-1"),
      donorId: "donor-1",
      isTenantAdministrator: false,
      sessionClient: createSupabaseFixture({
        ...baseTables,
        donors: [
          { ...baseTables.donors[0], ministry_assignment_id: "worker-owner" },
        ],
        missionaries: [
          ...baseTables.missionaries,
          { tenant_id: "tenant-1", id: "worker-owner", party: null },
        ],
      }).sessionClient,
      tenantId: "tenant-1",
    });

    expect(detail.donor).toMatchObject({
      ownerAssignmentId: "worker-owner",
      missionaryName: "Name withheld",
    });
  });

  it.each([
    ["has no assignment key", null],
    ["has a key the selected organization's labels do not return", "worker-b"],
  ])(
    "D-18 (AL-2678 r3, Q-r3-2): leaves the owner unnamed when the record %s, with no key in the response",
    async (_case, key) => {
      const detail = await getAdminCrmDonorDetail({
        assignment: staffAssignment("tenant-1"),
        donorId: "donor-1",
        isTenantAdministrator: false,
        sessionClient: createSupabaseFixture({
          ...baseTables,
          donors: [
            {
              ...baseTables.donors[0],
              missionary_id: "profile-owner",
              ministry_assignment_id: key,
            },
          ],
          missionaries: [
            ...baseTables.missionaries,
            standardWorker("worker-b", "tenant-2", "Other Org Worker"),
          ],
        }).sessionClient,
        tenantId: "tenant-1",
      });

      expect(detail.donor.missionaryName).toBeNull();
      expect(detail.donor.ownerAssignmentId).toBeNull();
      expect(JSON.stringify(detail)).not.toContain("worker-b");
    },
  );

  it.each([
    ["bounced", "withheld", "not_sent"],
    ["complained", "withheld", "not_sent"],
    ["failed", "failed", "failed"],
  ])(
    "shows the Hub's current receipt status after a %s delivery, not the staged gift's sent",
    async (_mail, state, receiptStatus) => {
      const client = createSupabaseFixture({
        ...baseTables,
        staff_receipt_delivery_states: [
          {
            contribution_id: "donation-1",
            state,
            receipt_status: receiptStatus,
            facts_version: 1,
            receipt_number: 7,
            reason: null,
            attempted_at: "2026-05-10T00:02:00.000Z",
            next_attempt_at: null,
          },
        ],
      });

      const detail = await getAdminCrmDonorDetail({
        assignment: staffAssignment("tenant-1"),
        donorId: "donor-1",
        isTenantAdministrator: false,
        sessionClient: client.sessionClient,
        tenantId: "tenant-1",
        viewerCapabilities: ["contributions.manage_receipts"],
      });

      expect(detail.giftHistory[0]).toMatchObject({
        receiptStatus,
        shared: { receiptStatus },
      });
      expect(
        client.rpc.mock.calls.find(
          ([name]) => name === "staff_receipt_delivery_states",
        )?.[1],
      ).toEqual({
        p_contribution_ids: ["donation-1"],
        p_include_attempts: true,
      });
    },
  );

  it("says Unavailable, never the staged receipt status, when the Hub reader has no answer for a gift", async () => {
    const detail = await getAdminCrmDonorDetail({
      assignment: staffAssignment("tenant-1"),
      donorId: "donor-1",
      isTenantAdministrator: false,
      sessionClient: createSupabaseFixture(baseTables).sessionClient,
      tenantId: "tenant-1",
    });

    expect(detail.giftHistory[0]?.receiptStatus).toBe("unavailable");
  });

  it("exposes historical provider record ids only to provider operators", async () => {
    const detail = await getAdminCrmDonorDetail({
      assignment: staffAssignment("tenant-1"),
      crmWritesEnabled: false,
      donorId: "donor-1",
      isTenantAdministrator: true,
      sessionClient: createSupabaseFixture(baseTables).sessionClient,
      tenantId: "tenant-1",
      viewerCapabilities: ["contributions.use_provider_actions"],
    });

    expect(detail.giftHistory[0]?.twentyRecordId).toBe("twenty-gift-1");
  });

  it("threads the approval policy the record brings into inline gift actions", async () => {
    const requestCapableViewer = [
      "contributions.view_detail",
      "contributions.request_corrections",
    ];

    const withoutSavedPolicy = await getAdminCrmDonorDetail({
      assignment: staffAssignment("tenant-1"),
      crmWritesEnabled: false,
      donorId: "donor-1",
      isTenantAdministrator: false,
      sessionClient: createSupabaseFixture(baseTables).sessionClient,
      tenantId: "tenant-1",
      viewerCapabilities: requestCapableViewer,
    });

    // Provider-touching requests still require their direct provider
    // capabilities; request-only staff receive correction requests only.
    expect(
      withoutSavedPolicy.giftHistory[0]?.inlineActions?.entries
        .map((entry) => entry.actionType)
        .sort(),
    ).toEqual(["amount_correction", "fund_correction"]);

    // A no_approval_required tenant must not offer request-only affordances
    // the operations route would reject with 403 (#270 gap 2).
    const relaxed = await getAdminCrmDonorDetail({
      assignment: staffAssignment("tenant-1"),
      crmWritesEnabled: false,
      donorId: "donor-1",
      isTenantAdministrator: false,
      sessionClient: createSupabaseFixture({
        ...baseTables,
        contribution_approval_policies: [
          {
            escalation_hours: null,
            ownership_mode: "no_approval_required",
            reminder_hours: 24,
            stronger_approval_categories: [],
            suppressed_gates: [],
            tenant_id: "tenant-1",
          },
        ],
      }).sessionClient,
      tenantId: "tenant-1",
      viewerCapabilities: requestCapableViewer,
    });

    expect(relaxed.giftHistory[0]?.inlineActions?.entries).toEqual([]);
    expect(
      relaxed.giftHistory[0]?.inlineActions?.nextBestActionType,
    ).toBeNull();
  });

  it("marks gift history as truncated when the donor has more than 100 gifts", async () => {
    const [donationTemplate] = baseTables.donations;

    assert.isDefined(donationTemplate);

    const donations = Array.from({ length: 101 }, (_, index) => ({
      ...donationTemplate,
      created_at: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
      id: `donation-${String(index + 1).padStart(3, "0")}`,
    }));

    const detail = await getAdminCrmDonorDetail({
      assignment: staffAssignment("tenant-1"),
      crmWritesEnabled: false,
      donorId: "donor-1",
      isTenantAdministrator: false,
      sessionClient: createSupabaseFixture({
        ...baseTables,
        donations,
        staged_gifts: [],
      }).sessionClient,
      tenantId: "tenant-1",
    });

    expect(detail.giftHistory).toHaveLength(100);
    expect(detail.giftHistoryTruncated).toBe(true);
  });

  function postedOnlineGift(gift: Row = {}, line: Row = {}) {
    const [donationTemplate] = baseTables.donations;

    assert.isDefined(donationTemplate);

    const onlineDonation = {
      ...donationTemplate,
      id: "donation-online",
      intake_format: "line_based",
      gift_date: "2026-02-15",
      created_at: "2026-02-15T12:00:00.000Z",
      amount: 5000,
      ...gift,
    };

    const postedGiftHeader = {
      id: "posted-online",
      tenant_id: "tenant-1",
      donor_id: "donor-1",
      donation_id: "donation-online",
      amount: 5000,
      fee_cover_amount_cents: 0,
      posted_at: "2026-02-15T12:00:01.000Z",
    };

    const postedGiftLine = {
      tenant_id: "tenant-1",
      posted_gift_id: "posted-online",
      legal_entity_id: "le-1",
      gift_date: "2026-02-15",
      currency: "usd",
      effective_amount_cents: 5000,
      fund_id: "fund-1",
      missionary_id: null,
      donor_id: "donor-1",
      recorded_outside_asym: false,
    };

    return {
      ...baseTables,
      donations: [onlineDonation],
      staged_gifts: [],
      posted_gifts: [postedGiftHeader],
      posted_gift_effective_lines: [postedGiftLine],
      staff_posted_contribution_rows: [
        {
          donation_id: "donation-online",
          correction_state: "none",
          line_count: 1,
          lines: [
            {
              line_number: 1,
              fund_id: "fund-1",
              fund_name: "General Fund",
              missionary_id: null,
              worker_public_name: null,
              is_fee_cover: false,
              amount: 5000,
              ...line,
            },
          ],
        },
      ],
    } satisfies Record<string, Row[]>;
  }

  it("marks only the gifts currently anonymous on the staff record", async () => {
    const online = postedOnlineGift({ is_anonymous: false });
    const imported = importedGift("posted-import");
    const [donation] = baseTables.donations;
    assert.isDefined(donation);

    const detail = await getAdminCrmDonorDetail({
      assignment: staffAssignment("tenant-1"),
      donorId: "donor-1",
      isTenantAdministrator: false,
      tenantId: "tenant-1",
      sessionClient: createSupabaseFixture({
        ...online,
        donations: [
          ...online.donations,
          {
            ...donation,
            id: "waiting",
            intake_format: "line_based",
            is_anonymous: true,
          },
          {
            ...donation,
            id: "older",
            intake_format: "legacy_header",
            is_anonymous: true,
          },
          {
            ...donation,
            id: "named",
            intake_format: "legacy_header",
            is_anonymous: false,
          },
        ],
        posted_gifts: [...online.posted_gifts, ...imported.posted_gifts],
        posted_gift_effective_lines: [
          ...online.posted_gift_effective_lines,
          ...imported.posted_gift_effective_lines,
        ].map((line) => ({ ...line, is_anonymous: true })),
      }).sessionClient,
    });

    expect(
      Object.fromEntries(
        detail.giftHistory.map((row) => [row.id, row.isAnonymous === true]),
      ),
    ).toEqual({
      "donation-online": true,
      "posted-import": true,
      waiting: true,
      older: true,
      named: false,
    });
  });

  it("lists a posted online gift once, as its contribution", async () => {
    const detail = await getAdminCrmDonorDetail({
      assignment: staffAssignment("tenant-1"),
      crmWritesEnabled: false,
      donorId: "donor-1",
      isTenantAdministrator: false,
      sessionClient: createSupabaseFixture(postedOnlineGift()).sessionClient,
      tenantId: "tenant-1",
    });

    expect(detail.giftHistory).toHaveLength(1);
    expect(detail.giftHistory[0]?.id).toBe("donation-online");
    expect(detail.support.lifetimeGivingCents).toBe(5000);
  });

  it("FR-144: shows a gift that was lowered and then refunded in full as refunded", async () => {
    const detail = await getAdminCrmDonorDetail({
      assignment: staffAssignment("tenant-1"),
      crmWritesEnabled: false,
      donorId: "donor-1",
      isTenantAdministrator: false,
      sessionClient: createSupabaseFixture(
        postedOnlineGift(
          { refund_amount: 3000 },
          { amount: 0, correction_cents: -2000 },
        ),
      ).sessionClient,
      tenantId: "tenant-1",
    });

    expect(detail.giftHistory).toMatchObject([
      {
        id: "donation-online",
        shared: { refundState: "refunded", paymentStatus: "refunded" },
      },
    ]);
  });

  it("lists an imported gift by itself, with the money it stands for now", async () => {
    const detail = await getAdminCrmDonorDetail({
      assignment: staffAssignment("tenant-1"),
      crmWritesEnabled: false,
      donorId: "donor-1",
      isTenantAdministrator: false,
      sessionClient: createSupabaseFixture({
        ...baseTables,
        ...importedGift("posted-import"),
      }).sessionClient,
      tenantId: "tenant-1",
    });

    expect(detail.giftHistory).toMatchObject([
      {
        id: "posted-import",
        amountCents: 6500,
        giftDate: "2026-02-18",
        postedOnly: true,
        recordedOutsideAsym: true,
      },
    ]);
    expect(detail.support.lifetimeGivingCents).toBe(6500);
    expect(detail.support.lastGiftAt).toBe("2026-02-18T00:00:00.000Z");
  });

  it.each(["River team", null])(
    "keeps the public gift label %s after an ordinary merge",
    async (label) => {
      const gift = importedGift("posted-import");

      const detail = await readRecord({
        ...gift,
        posted_gift_effective_lines: gift.posted_gift_effective_lines.map(
          (line) => ({ ...line, fund_id: null, missionary_id: "missionary-1" }),
        ),
        staff_posted_contribution_rows: [
          {
            donation_id: "posted-import",
            correction_state: "none",
            line_count: 1,
            lines: [
              {
                line_number: 1,
                fund_id: null,
                fund_name: null,
                missionary_id: "missionary-1",
                worker_public_name: label,
                is_fee_cover: false,
                amount: 6500,
              },
            ],
          },
        ],
        crm_party_rows: [
          partyRow,
          {
            worker_id: "missionary-1",
            lifecycle_status: "merged",
            display_name: "Mina Missionary",
            tags: [],
          },
        ],
      });

      expect(
        detail.giftHistory[0]?.shared.designationSummary.missionaryName,
      ).toBe(label);
    },
  );

  it("uses the list names on imported gifts after a merge", async () => {
    const gift = importedGift("posted-import");

    const client = createSupabaseFixture({
      ...baseTables,
      ...gift,
      posted_gift_effective_lines: gift.posted_gift_effective_lines.map(
        (line) => ({
          ...line,
          fund_id: null,
          missionary_id: "missionary-1",
        }),
      ),
      crm_party_rows: [
        {
          party_id: "party-1",
          tenant_id: "tenant-1",
          display_name: "Valley team",
          donor_id: null,
          party_kind: "person",
          lifecycle_status: "active",
          has_login: true,
          org_type: null,
          email: null,
          phone: null,
          location: null,
          tags: null,
        },
        {
          worker_id: "missionary-1",
          lifecycle_status: "merged",
          tags: null,
          display_name: "Name withheld",
        },
      ],
    });

    const detail = await getAdminCrmDonorDetail({
      assignment: staffAssignment("tenant-1"),
      donorId: "donor-1",
      isTenantAdministrator: false,
      sessionClient: client.sessionClient,
      tenantId: "tenant-1",
    });

    expect(detail.giftHistory).toMatchObject([
      {
        id: "posted-import",
        amountCents: 6500,
        shared: {
          donorName: "Valley team",
          designationSummary: { missionaryName: "Name withheld" },
        },
      },
    ]);
    expect(JSON.stringify(detail)).not.toMatch(
      /Mina Missionary|Ada Donor|ada@example/,
    );
  });

  it("shows a corrected imported gift under its new name, with the correction that waits", async () => {
    const client = createSupabaseFixture({
      ...baseTables,
      ...importedGift("posted-import"),
      staff_posted_contribution_rows: [
        {
          donation_id: "posted-import",
          correction_state: "pending",
          line_count: 1,
          lines: [
            {
              line_number: 1,
              fund_id: "fund-corrected",
              fund_name: "Clean Water",
              missionary_id: null,
              worker_public_name: null,
              is_fee_cover: false,
              amount: 6500,
            },
          ],
        },
      ],
    });

    const detail = await getAdminCrmDonorDetail({
      assignment: staffAssignment("tenant-1"),
      crmWritesEnabled: false,
      donorId: "donor-1",
      isTenantAdministrator: false,
      sessionClient: client.sessionClient,
      tenantId: "tenant-1",
    });

    expect(detail.giftHistory).toMatchObject([
      {
        id: "posted-import",
        shared: {
          correctionState: "pending",
          designationSummary: {
            fundId: "fund-corrected",
            fundName: "Clean Water",
            lineCount: 1,
          },
        },
      },
    ]);
  });

  it("dates the last gift by the newest gift that counts, never by the date kept on the donor", async () => {
    const [donation] = baseTables.donations;
    const [donor] = baseTables.donors;
    assert.isDefined(donation);
    assert.isDefined(donor);

    const lastGiftAt = async (donations: Row[]) => {
      const { support } = await getAdminCrmDonorDetail({
        assignment: staffAssignment("tenant-1"),
        donorId: "donor-1",
        isTenantAdministrator: false,
        sessionClient: createSupabaseFixture({
          ...baseTables,
          donations,
          donors: [{ ...donor, last_gift_date: "2026-12-01T00:00:00.000Z" }],
        }).sessionClient,
        tenantId: "tenant-1",
      });

      return support.lastGiftAt;
    };

    await expect(
      lastGiftAt([
        { ...donation, gift_date: "2026-04-03" },
        {
          ...donation,
          id: "waiting",
          gift_date: "2026-05-06",
          status: "pending",
        },
      ]),
    ).resolves.toBe("2026-04-03T00:00:00.000Z");
    await expect(lastGiftAt([])).resolves.toBeNull();
  });

  it("counts monthly commitments beside older pledges, and only those the reader shows", async () => {
    const [pledge] = baseTables.donor_pledges;
    assert.isDefined(pledge);

    const monthly = (id: string, commitment_status: string, extra = {}) => ({
      id,
      tenant_id: "tenant-1",
      donor_id: "donor-1",
      commitment_status,
      ...extra,
    });

    const { support } = await getAdminCrmDonorDetail({
      assignment: staffAssignment("tenant-1"),
      donorId: "donor-1",
      isTenantAdministrator: false,
      sessionClient: createSupabaseFixture({
        ...baseTables,
        donor_pledges: Array.from({ length: 60 }, (_, index) => ({
          ...pledge,
          id: `pledge-${index}`,
        })),
        recurring_groups: [
          monthly("monthly-active", "active"),
          monthly("monthly-past-due", "past_due"),
          monthly("monthly-cancelled", "cancelled"),
          monthly("monthly-withheld", "past_due", { giver_withheld: true }),
        ],
      }).sessionClient,
      tenantId: "tenant-1",
    });

    expect(support).toMatchObject({
      activeRecurringCommitments: 62,
      atRiskCommitments: 61,
      lapsedCommitments: 1,
    });
  });

  it("accepts a record with a field it does not know, and refuses one it cannot read", async () => {
    const read = (change: (record: JsonObject) => JsonObject) => {
      const client = createSupabaseFixture(baseTables);
      const answer = client.personRecord.getMockImplementation();
      assert.isDefined(answer);
      client.personRecord.mockImplementation((args) => {
        const record = answer(args);

        return record && change(record);
      });

      return getAdminCrmDonorDetail({
        assignment: staffAssignment("tenant-1"),
        donorId: "donor-1",
        isTenantAdministrator: false,
        sessionClient: client.sessionClient,
        tenantId: "tenant-1",
      });
    };

    await expect(
      read((record) => ({ ...record, added_later: [1] })),
    ).resolves.toMatchObject({ donor: { id: "donor-1" } });
    await expect(
      read((record) => ({ ...record, by_currency: null })),
    ).rejects.toMatchObject({
      status: 500,
      message: "The CRM donor record has an unexpected shape.",
    });
    await expect(
      read((record) => ({ ...record, donations: [] })),
    ).rejects.toMatchObject({
      status: 500,
      message: "A gift's intake row is missing.",
    });
  });

  it("omits the USD unlisted-giving hint when an unlisted settled legacy gift is non-USD", async () => {
    const [donationTemplate] = baseTables.donations;

    assert.isDefined(donationTemplate);

    const usdRecentGifts = Array.from({ length: 100 }, (_, index) => ({
      ...donationTemplate,
      id: `donation-usd-${String(index + 1).padStart(3, "0")}`,
      intake_format: "legacy_header",
      currency: "usd",
      status: "completed",
      gift_date: "2026-02-10",
      created_at: new Date(Date.UTC(2026, 1, 10, 0, index)).toISOString(),
      amount: 1000,
    }));

    const cadOlderGift = {
      ...donationTemplate,
      id: "donation-cad-unlisted",
      intake_format: "legacy_header",
      currency: "cad",
      status: "completed",
      gift_date: "2025-01-01",
      created_at: "2025-01-01T00:00:00.000Z",
      amount: 7500,
    };

    const detail = await getAdminCrmDonorDetail({
      assignment: staffAssignment("tenant-1"),
      crmWritesEnabled: false,
      donorId: "donor-1",
      isTenantAdministrator: false,
      sessionClient: createSupabaseFixture({
        ...baseTables,
        donations: [...usdRecentGifts, cadOlderGift],
        staged_gifts: [],
        posted_gifts: [],
        posted_gift_effective_lines: [],
      }).sessionClient,
      tenantId: "tenant-1",
    });

    expect(detail.giftHistory).toHaveLength(100);
    expect(detail.giftHistoryTruncated).toBe(true);
    expect(detail.support.unlistedGivingCents).toBe(0);
    expect(detail.support.lifetimeGivingCents).toBe(107_500);
    expect(detail.support.givingByCurrency).toEqual([
      { currencyCode: "CAD", lifetimeCents: 7500, unlistedCents: 7500 },
      { currencyCode: "USD", lifetimeCents: 100_000, unlistedCents: 0 },
    ]);
    expect(detail.support.byFund).toMatchObject([{ amountCents: 107_500 }]);
    expect(detail.support.byMissionary).toMatchObject([
      { amountCents: 107_500 },
    ]);
  });

  it("says the timeline holds only the newest activities when the donor has more than 50 (FR-05, SD-07)", async () => {
    const [activityTemplate] = baseTables.donor_activities.slice(1);

    assert.isDefined(activityTemplate);

    const activities = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        ...activityTemplate,
        date: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
        id: `activity-${String(index + 1).padStart(3, "0")}`,
      }));

    const read = async (count: number) =>
      await getAdminCrmDonorDetail({
        assignment: staffAssignment("tenant-1"),
        crmWritesEnabled: false,
        donorId: "donor-1",
        isTenantAdministrator: false,
        sessionClient: createSupabaseFixture({
          ...baseTables,
          donor_activities: activities(count),
        }).sessionClient,
        tenantId: "tenant-1",
      });

    const over = await read(51);

    expect(
      over.timeline.filter((entry) => entry.kind === "activity"),
    ).toHaveLength(50);
    expect(
      over.timeline.some((entry) => entry.id === "activity:activity-001"),
    ).toBe(false);
    expect(over.timelineActivityTruncated).toBe(true);

    const at = await read(50);

    expect(
      at.timeline.filter((entry) => entry.kind === "activity"),
    ).toHaveLength(50);
    expect(at.timelineActivityTruncated).toBe(false);
  });

  describe("a donor with many possible duplicates", () => {
    const candidate = (index: number, overrides: Row = {}): Row => {
      const suffix = String(index).padStart(2, "0");

      return {
        ...baseTables.crm_duplicate_pairs[0],
        pair_id: `candidate-${suffix}`,
        right_donor_id: `other-${suffix}`,
        right_display_name: `Other ${suffix}`,
        ...overrides,
      };
    };

    const candidates = (count: number) =>
      Array.from({ length: count }, (_, index) => candidate(index + 1));

    const otherTenantAndClosed = [
      candidate(0, { pair_id: "candidate-00-theirs", tenant_id: "tenant-2" }),
      candidate(0, { pair_id: "candidate-00-closed", status: "dismissed" }),
    ];

    const read = async (rows: Row[]) => {
      const client = createSupabaseFixture({
        ...baseTables,
        crm_duplicate_pairs: [...otherTenantAndClosed, ...rows],
      });

      const detail = await getAdminCrmDonorDetail({
        assignment: staffAssignment("tenant-1"),
        donorId: "donor-1",
        isTenantAdministrator: false,
        sessionClient: client.sessionClient,
        tenantId: "tenant-1",
      });

      return { client, detail };
    };

    const ids = (rows: Row[]) => rows.map((row) => row.pair_id);

    it("lists the first ten and says the list is cut when there are eleven", async () => {
      const { client, detail } = await read(candidates(11));

      expect(detail.duplicateWarnings.map((warning) => warning.id)).toEqual(
        ids(candidates(10)),
      );
      expect(detail.duplicateWarningsTruncated).toBe(true);
      expect(client.candidateQuery.mock.calls).toEqual([
        [
          expect.objectContaining({
            p_donor_id: "donor-1",
            p_tenant_id: "tenant-1",
            p_limit: 10,
          }),
        ],
      ]);
    });

    it.each([0, 10])("says nothing is cut when there are %i", async (count) => {
      const { detail } = await read(candidates(count));

      expect(detail.duplicateWarnings.map((warning) => warning.id)).toEqual(
        ids(candidates(count)),
      );
      expect(detail.duplicateWarningsTruncated).toBe(false);
    });

    it.each([10, 11])(
      "counts only the %i visible pairs when the tenth is omitted",
      async (count) => {
        const visible = candidates(count);

        const rows = visible.toSpliced(
          9,
          0,
          candidate(12, { right_donor_id: null }),
        );

        const { detail } = await read(rows);

        expect(detail.duplicateWarnings.map((warning) => warning.id)).toEqual(
          ids(visible.slice(0, 10)),
        );
        expect(detail.duplicateWarningsTruncated).toBe(count > 10);
      },
    );

    it("uses the surviving names on either side of a comparison", async () => {
      const { detail } = await read([
        candidate(1, {
          left_donor_id: "survivor",
          left_display_name: "Pat Rivers",
          right_donor_id: "donor-1",
        }),
        candidate(2, {
          original_id: "donor-1",
          left_donor_id: "survivor",
          left_display_name: "Pat Rivers",
        }),
      ]);

      expect(detail.duplicateWarnings).toMatchObject([
        { candidateId: "survivor", candidateLabel: "Pat Rivers" },
        {
          candidateId: null,
          reason: "Possible duplicate: Pat Rivers and Other 02",
        },
      ]);
    });
  });

  it("builds auditable report slices and CSV exports", async () => {
    const report = await buildAdminCrmReport({
      params: {
        filters: {
          dateFrom: null,
          dateTo: null,
          search: null,
        },
        slice: "funds",
      },
      sessionClient: createSupabaseFixture(baseTables).sessionClient,
      tenantId: "tenant-1",
    });

    expect(report.rows).toEqual([
      expect.objectContaining({
        amountCents: 12_500,
        donorCount: 1,
        giftCount: 1,
        label: "General Fund",
      }),
    ]);
    expect(report.audit.loggedEvents).toEqual([
      "actor",
      "tenant",
      "filters",
      "rowCount",
      "timestamp",
    ]);
  });

  it.each([
    [null, true],
    [{}, true],
    [
      { defaultAnonymousToRecipient: true, defaultAnonymousToPublic: false },
      false,
    ],
    [
      { defaultAnonymousToRecipient: false, defaultAnonymousToPublic: true },
      false,
    ],
    [
      { defaultAnonymousToRecipient: false, defaultAnonymousToPublic: false },
      true,
    ],
  ] as const)(
    "binds export groups and protects donor names before filtering: %j",
    async (preferences, named) => {
      const tables = {
        ...baseTables,
        donations: [
          ...baseTables.donations,
          {
            ...baseTables.donations[0],
            tenant_id: "tenant-2",
            id: "other-gift",
            donor_id: "other-donor",
          },
        ],
        donors: [
          ...baseTables.donors.map((donor) => ({
            ...donor,
            giving_preferences: preferences,
          })),
          { id: "other-donor", tenant_id: "tenant-2", name: "Other tenant" },
        ],
      };

      const report = (search: string | null, seesGivers: boolean) =>
        buildAdminCrmExportGroups({
          tenantId: "tenant-1",
          sessionClient: createSupabaseFixture(tables, undefined, {
            seesGivers,
          }).sessionClient,
          params: {
            slice: "donors",
            filters: { dateFrom: null, dateTo: null, search },
          },
        });

      for (const staffRole of ["finance", "development"] as const) {
        for (const isTenantAdmin of [false, true]) {
          const seesGivers = staffRole === "finance" || isTenantAdmin;
          const seesName = named || seesGivers;

          for (const search of [null, "Ada"]) {
            const groups = await report(search, seesGivers);
            expect(groups.rows).toHaveLength(1);

            const exported = serializeAdminCrmReportCsv(
              groups,
              {
                assignmentId: "membership-1",
                userId: "user-1",
                tenantId: "tenant-1",
                revision: "v1",
                membershipRole: "staff",
                staffRole,
                isTenantAdmin,
              },
              policies("mission_control", "crm_report_groups", [
                { fieldKey: "label" },
                { fieldKey: "gift_count" },
              ]),
            );

            expect(exported.csv.includes("Ada Donor")).toBe(seesName);
            expect(exported.csv).not.toContain("Other tenant");
            expect(exported.rowCount).toBe(!search || seesName ? 1 : 0);
            const masked = !named && !seesGivers && !search;
            const audited = masked ? "donors:unassigned" : "donors:donor-1";
            expect(exported.groupIds).toEqual(named || masked ? [audited] : []);
            expect(exported.anonymousGroups).toBe(!named && seesGivers ? 1 : 0);
            expect(JSON.stringify(groups).includes("donor-1")).toBe(seesName);
          }
        }
      }
    },
  );

  // F11(c), fix check G3: a group's source revision is a digest of its
  // tenant, slice, group and values, so a group whose values change after it
  // was built fails the export instead of leaving the file incomplete.
  it("fails the export when a group's values changed after the export bound them", async () => {
    const groups = await buildAdminCrmExportGroups({
      tenantId: "tenant-1",
      sessionClient: createSupabaseFixture(baseTables).sessionClient,
      params: {
        slice: "funds",
        filters: { dateFrom: null, dateTo: null, search: null },
      },
    });

    const assignment = {
      assignmentId: "membership-1",
      userId: "user-1",
      tenantId: "tenant-1",
      revision: "v1",
      membershipRole: "staff",
      staffRole: "finance",
      isTenantAdmin: false,
    } as const;

    const fields = policies("mission_control", "crm_report_groups", [
      { fieldKey: "label" },
      { fieldKey: "net_amount_cents" },
      { fieldKey: "currency" },
    ]);

    expect(groups.rows).toHaveLength(1);
    const bound = serializeAdminCrmReportCsv(groups, assignment, fields);
    expect(bound.groupIds).toEqual(["funds:fund-1"]);
    expect(bound.csv).toContain('"General Fund","12500","USD"');
    expect(() =>
      serializeAdminCrmReportCsv(
        {
          ...groups,
          rows: groups.rows.map((group) => ({
            ...group,
            row: {
              ...group.row,
              amounts: group.row.amounts.map((amount) => ({
                ...amount,
                amountCents: amount.amountCents + 1,
              })),
            },
          })),
        },
        assignment,
        fields,
      ),
    ).toThrow("A report group failed its binding");
  });

  it.each(["donors", "missionaries", "funds"] as const)(
    "does not label %s from another tenant",
    async (slice) => {
      const tables = {
        ...baseTables,
        [slice]: baseTables[slice].map((row) => ({
          ...row,
          tenant_id: "other",
        })),
      };

      const report = await buildAdminCrmReport({
        tenantId: "tenant-1",
        sessionClient: createSupabaseFixture(tables).sessionClient,
        params: {
          slice,
          filters: { dateFrom: null, dateTo: null, search: null },
        },
      });

      expect(report.rows).toHaveLength(1);
      expect(report.rows[0]?.label).not.toMatch(
        /Ada Donor|Mina Missionary|General Fund/,
      );
    },
  );

  describe("one gift split between a real General Fund, a worker and a fund that cannot be found (FR-69)", () => {
    const baseDonation = baseTables.donations[0];

    const splitTables = {
      ...baseTables,
      staged_gifts: [],
      donations: [
        {
          ...baseDonation,
          id: "donation-split",
          amount: 10_000,
          refund_amount: 0,
          fund_id: null,
          missionary_id: null,
        },
      ],
      contribution_adjustments: [
        {
          id: "adjustment-split",
          tenant_id: "tenant-1",
          donation_id: "donation-split",
          adjustment_type: "allocation",
          status: "applied",
          created_at: "2026-05-11T00:00:00.000Z",
          effective_values: {
            designationLines: [
              { id: "l1", amountCents: 5000, fundId: "fund-1" },
              { id: "l2", amountCents: 3000, missionaryId: "missionary-1" },
              { id: "l3", amountCents: 2000, fundId: "fund-lost" },
            ].map((line) => ({
              fundId: null,
              missionaryId: null,
              memo: null,
              ...line,
            })),
          },
        },
      ],
    } satisfies Record<string, Row[]>;

    it("groups each part under its own label in the record's giving summary", async () => {
      const detail = await getAdminCrmDonorDetail({
        assignment: staffAssignment("tenant-1"),
        crmWritesEnabled: false,
        donorId: "donor-1",
        isTenantAdministrator: false,
        sessionClient: createSupabaseFixture(splitTables).sessionClient,
        tenantId: "tenant-1",
      });

      expect(
        detail.support.byFund.map((fund) => [
          fund.fundId,
          fund.fundName,
          fund.amountCents,
        ]),
      ).toEqual([
        ["fund-1", "General Fund", 5000],
        ["fund-lost", "Unnamed fund", 2000],
      ]);
    });

    it("groups each part under its own label in the fund report", async () => {
      const report = await buildAdminCrmReport({
        tenantId: "tenant-1",
        sessionClient: createSupabaseFixture(splitTables).sessionClient,
        params: {
          slice: "funds",
          filters: { dateFrom: null, dateTo: null, search: null },
        },
      });

      expect(report.rows.map((row) => [row.label, row.amountCents])).toEqual([
        ["General Fund", 5000],
        ["No fund", 3000],
        ["Unnamed fund", 2000],
      ]);
    });

    it("writes the same two labels to the CSV", async () => {
      const [splitGift] = splitTables.contribution_adjustments;
      const [donation] = splitTables.donations;
      assert.isDefined(splitGift);
      assert.isDefined(donation);

      const groups = await buildAdminCrmExportGroups({
        tenantId: "tenant-1",
        sessionClient: createSupabaseFixture({
          ...splitTables,
          donations: [{ ...donation, amount: 8000 }],
          contribution_adjustments: [
            {
              ...splitGift,
              effective_values: {
                designationLines:
                  splitGift.effective_values.designationLines.slice(0, 2),
              },
            },
          ],
        }).sessionClient,
        params: {
          slice: "funds",
          filters: { dateFrom: null, dateTo: null, search: null },
        },
      });

      const { csv } = serializeAdminCrmReportCsv(
        groups,
        {
          assignmentId: "membership-1",
          userId: "user-1",
          tenantId: "tenant-1",
          revision: "v1",
          membershipRole: "staff",
          staffRole: "finance",
          isTenantAdmin: false,
        },
        policies("mission_control", "crm_report_groups", [
          { fieldKey: "label" },
          { fieldKey: "net_amount_cents" },
          { fieldKey: "currency" },
        ]),
      );

      expect(csv).toContain('"General Fund","5000"');
      expect(csv).toContain('"No fund","3000"');
      expect(csv).not.toContain("Unassigned");
    });
  });

  it("answers the removed sync-failures slice as it answers any unknown slice", () => {
    const parse = (slice: string) => () =>
      parseAdminCrmReportParams(new URLSearchParams({ slice }));

    expect(parse("sync-failures")).toThrow(z.ZodError);
    expect(parse("regions")).toThrow(z.ZodError);
    expect(parse("funds")()).toMatchObject({ slice: "funds" });
  });

  it.each(["dateFrom", "dateTo"])(
    "refuses a %s the calendar does not have, instead of moving it to the next month",
    (bound) => {
      const parse = (date: string) => () =>
        parseAdminCrmReportParams(new URLSearchParams({ [bound]: date }));

      expect(parse("2026-04-31")).toThrow(z.ZodError);
      expect(parse("2026-02-29")).toThrow(z.ZodError);
      expect(parse("2028-02-29")().filters).toMatchObject({
        [bound]: "2028-02-29",
      });
      expect(parse("2026-04-31T00:00:00.000Z")).toThrow(z.ZodError);
      expect(parse("2026-04-30T23:30:00.000Z")().filters).toMatchObject({
        [bound]: "2026-04-30T23:30:00.000Z",
      });
    },
  );

  it("A11: identity-restricted export treats a donor with named defaults whose posted gift in period was anonymous as anonymous and omits their group id from audit", async () => {
    const tables = {
      ...baseTables,
      donations: [],
      donors: [
        {
          id: "donor-anon-gift",
          tenant_id: "tenant-1",
          name: "Secret Supporter",
          organization: null,
          status: "active",
          giving_preferences: {
            defaultAnonymousToRecipient: false,
            defaultAnonymousToPublic: false,
          },
        },
        {
          id: "donor-named-gift",
          tenant_id: "tenant-1",
          name: "Open Supporter",
          organization: null,
          status: "active",
          giving_preferences: {
            defaultAnonymousToRecipient: false,
            defaultAnonymousToPublic: false,
          },
        },
      ],
      posted_gift_effective_lines: [
        {
          tenant_id: "tenant-1",
          posted_gift_id: "pg-anon-1",
          fund_id: "fund-1",
          missionary_id: null,
          legal_entity_id: "le-1",
          donor_id: "donor-anon-gift",
          gift_date: "2026-11-15",
          currency: "usd",
          effective_amount_cents: 5000,
          recorded_outside_asym: false,
        },
        {
          tenant_id: "tenant-1",
          posted_gift_id: "pg-named-1",
          fund_id: "fund-1",
          missionary_id: null,
          legal_entity_id: "le-1",
          donor_id: "donor-named-gift",
          gift_date: "2026-11-16",
          currency: "usd",
          effective_amount_cents: 7500,
          recorded_outside_asym: false,
        },
      ],
      posted_gift_anonymity: [
        { posted_gift_id: "pg-anon-1", is_anonymous: true },
        { posted_gift_id: "pg-named-1", is_anonymous: false },
      ],
    };

    const groupsFor = (seesGivers: boolean) =>
      buildAdminCrmExportGroups({
        tenantId: "tenant-1",
        sessionClient: createSupabaseFixture(tables, undefined, { seesGivers })
          .sessionClient,
        params: {
          slice: "donors",
          filters: { dateFrom: null, dateTo: null, search: null },
        },
      });

    const groups = await groupsFor(true);
    const withheldGroups = await groupsFor(false);
    expect(JSON.stringify(withheldGroups)).not.toContain("donor-anon-gift");
    const anonGroup = groups.rows.find((r) => r.row.id === "donor-anon-gift");
    const namedGroup = groups.rows.find((r) => r.row.id === "donor-named-gift");
    expect(anonGroup?.anonymous).toBe(true);
    expect(namedGroup?.anonymous).toBe(false);

    const fieldPolicies = policies("mission_control", "crm_report_groups", [
      { fieldKey: "label" },
      { fieldKey: "net_amount_cents" },
      { fieldKey: "gift_count" },
    ]);

    const restricted = serializeAdminCrmReportCsv(
      withheldGroups,
      {
        assignmentId: "membership-dev",
        userId: "user-dev",
        tenantId: "tenant-1",
        revision: "v1",
        membershipRole: "staff",
        staffRole: "development",
        isTenantAdmin: false,
      },
      fieldPolicies,
    );

    expect(restricted.csv).not.toContain("Secret Supporter");
    expect(restricted.csv).not.toContain("donor-anon-gift");
    expect(restricted.csv).toContain("Open Supporter");
    expect(restricted.csv).toContain("Anonymous donor");
    expect(restricted.groupIds).toEqual([
      "donors:donor-named-gift",
      "donors:unassigned",
    ]);
    expect(restricted.anonymousGroups).toBe(0);

    const finance = serializeAdminCrmReportCsv(
      groups,
      {
        assignmentId: "membership-fin",
        userId: "user-fin",
        tenantId: "tenant-1",
        revision: "v1",
        membershipRole: "staff",
        staffRole: "finance",
        isTenantAdmin: false,
      },
      fieldPolicies,
    );

    expect(finance.csv).toContain("Secret Supporter");
    expect(finance.groupIds).toEqual(["donors:donor-named-gift"]);
    expect(finance.anonymousGroups).toBe(1);
  });

  it("K5(b): ordinary donor-group report hides anonymous and missing-flag posted gifts from identity-restricted viewers and keeps them visible to finance", async () => {
    const tables = {
      ...baseTables,
      donations: [],
      donors: [
        {
          id: "donor-anon-import",
          tenant_id: "tenant-1",
          name: "Hidden Imported Donor",
          organization: null,
          status: "active",
          giving_preferences: {
            defaultAnonymousToRecipient: false,
            defaultAnonymousToPublic: false,
          },
        },
        {
          id: "donor-missing-flag",
          tenant_id: "tenant-1",
          name: "Missing Flag Donor",
          organization: null,
          status: "active",
          giving_preferences: {
            defaultAnonymousToRecipient: false,
            defaultAnonymousToPublic: false,
          },
        },
        {
          id: "donor-named-import",
          tenant_id: "tenant-1",
          name: "Open Imported Donor",
          organization: null,
          status: "active",
          giving_preferences: {
            defaultAnonymousToRecipient: false,
            defaultAnonymousToPublic: false,
          },
        },
      ],
      posted_gift_effective_lines: [
        {
          tenant_id: "tenant-1",
          posted_gift_id: "pg-anon-import",
          fund_id: "fund-1",
          missionary_id: null,
          legal_entity_id: "le-1",
          donor_id: "donor-anon-import",
          gift_date: "2026-11-15",
          currency: "usd",
          effective_amount_cents: 5000,
          recorded_outside_asym: true,
        },
        {
          tenant_id: "tenant-1",
          posted_gift_id: "pg-missing-flag",
          fund_id: "fund-1",
          missionary_id: null,
          legal_entity_id: "le-1",
          donor_id: "donor-missing-flag",
          gift_date: "2026-11-16",
          currency: "usd",
          effective_amount_cents: 4000,
          recorded_outside_asym: true,
        },
        {
          tenant_id: "tenant-1",
          posted_gift_id: "pg-named-import",
          fund_id: "fund-1",
          missionary_id: null,
          legal_entity_id: "le-1",
          donor_id: "donor-named-import",
          gift_date: "2026-11-17",
          currency: "usd",
          effective_amount_cents: 7500,
          recorded_outside_asym: true,
        },
      ],
      posted_gift_anonymity: [
        { posted_gift_id: "pg-anon-import", is_anonymous: true },
        { posted_gift_id: "pg-named-import", is_anonymous: false },
      ],
    };

    const report = (seesGivers: boolean, search: string | null = null) =>
      buildAdminCrmReport({
        tenantId: "tenant-1",
        sessionClient: createSupabaseFixture(tables, undefined, { seesGivers })
          .sessionClient,
        params: {
          slice: "donors",
          filters: { dateFrom: null, dateTo: null, search },
        },
      });

    const restricted = await report(false);

    expect(JSON.stringify(restricted.rows)).not.toContain(
      "Hidden Imported Donor",
    );
    expect(JSON.stringify(restricted.rows)).not.toContain("donor-anon-import");
    expect(JSON.stringify(restricted.rows)).not.toContain("Missing Flag Donor");
    expect(JSON.stringify(restricted.rows)).not.toContain("donor-missing-flag");
    expect(restricted.rows).toEqual([
      expect.objectContaining({
        id: "unassigned",
        label: "Anonymous donor",
        amountCents: 9000,
        giftCount: 2,
        donorCount: 0,
      }),
      expect.objectContaining({
        id: "donor-named-import",
        label: "Open Imported Donor",
        amountCents: 7500,
        giftCount: 1,
        donorCount: 1,
      }),
    ]);

    const hiddenSearch = await report(false, "Hidden Imported");

    expect(hiddenSearch.rows).toEqual([]);

    const finance = await report(true);

    expect(finance.rows.map((row) => row.label)).toEqual([
      "Open Imported Donor",
      "Hidden Imported Donor",
      "Missing Flag Donor",
    ]);
  });
});

describe("a gift's refund on the CRM person record (AL-2671)", () => {
  const retired =
    "Direct legacy refunds are retired. Approve and post eligible gifts, then use the Posted gift requests panel on the contribution detail screen for refunds.";

  it.each([
    ["a charge", { stripe_charge_id: "ch_1" }, retired],
    ["a payment intent alone", { stripe_payment_intent_id: "pi_1" }, retired],
    [
      "no charge",
      {},
      "This gift has no payment provider charge to refund against.",
    ],
  ])(
    "tells staff who may refund but may not see processor ids whether a gift with %s was charged",
    async (_kind, charge, blockedReason) => {
      const detail = await getAdminCrmDonorDetail({
        assignment: staffAssignment("tenant-1"),
        crmWritesEnabled: false,
        donorId: "donor-1",
        isTenantAdministrator: false,
        sessionClient: createSupabaseFixture({
          ...baseTables,
          donations: baseTables.donations.map((row) => ({ ...row, ...charge })),
        }).sessionClient,
        tenantId: "tenant-1",
        viewerCapabilities: [
          "contributions.run_refunds",
          "contributions.request_corrections",
        ],
      });

      expect(
        detail.giftHistory[0]?.inlineActions?.entries.find(
          ({ actionType }) => actionType === "refund",
        ),
      ).toMatchObject({ blockedReason });
      expect(JSON.stringify(detail)).not.toMatch(/\b(?:ch|pi)_1\b/);
    },
  );
});
