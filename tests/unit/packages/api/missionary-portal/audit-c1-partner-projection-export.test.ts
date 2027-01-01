import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { isNumeric } from "../../../../../packages/auth/guards";
import { readFileSync } from "node:fs";
import path from "node:path";

import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  PARTNER_EXPORT_COLUMNS,
  partnersToCsv,
} from "../../../../../apps/missionary/app/donors/partners-export";
import { getMissionaryDonorRows } from "../../../../../packages/api/src/missionary-portal/donors";
import { getMissionaryPortalSnapshot } from "../../../../../packages/api/src/missionary-portal/service";
import { NO_MONTHLY_SUPPORT } from "../../../../../packages/api/tests/fixtures/monthly-support";
import {
  StrictTableQuery,
  strictTableClient,
} from "../../../../../packages/api/tests/fixtures/strict-table-client";

import type { Donor } from "../../../../../apps/missionary/app/donors/donor-types";
import type { Json } from "@asym/database/types";

const fieldPolicies = z.record(
  z.string(),
  z.object({ category: z.string(), missionary: z.string() }),
);

const manifest = z
  .object({
    record_types: z.object({
      donors: fieldPolicies,
      missionaries: fieldPolicies,
      parties: fieldPolicies,
      org_profiles: fieldPolicies,
    }),
  })
  .parse(
    JSON.parse(
      readFileSync(
        path.resolve(
          import.meta.dirname,
          "../../../../../docs/security/field-policies/manifest.json",
        ),
        "utf-8",
      ),
    ),
  );

const DONOR_POLICIES = Object.entries(manifest.record_types.donors).map(
  ([fieldKey, entry]) => ({
    record_type: "donors",
    field_key: fieldKey,
    surface: "missionary",
    tenant_id: null,
    visible: entry.missionary.includes("v"),
    editable: entry.missionary.includes("e"),
    exportable: entry.missionary.includes("x"),
    sensitivity_category: entry.category,
  }),
);

const MISSIONARY_POLICIES = Object.entries(
  manifest.record_types.missionaries,
).map(([fieldKey, entry]) => ({
  record_type: "missionaries",
  field_key: fieldKey,
  surface: "missionary",
  tenant_id: null,
  visible: entry.missionary.includes("v"),
  editable: entry.missionary.includes("e"),
  exportable: entry.missionary.includes("x"),
  sensitivity_category: entry.category,
}));

const PARTY_POLICIES = Object.entries(manifest.record_types.parties).map(
  ([fieldKey, entry]) => ({
    record_type: "parties",
    field_key: fieldKey,
    surface: "missionary",
    tenant_id: null,
    visible: entry.missionary.includes("v"),
    editable: entry.missionary.includes("e"),
    exportable: entry.missionary.includes("x"),
    sensitivity_category: entry.category,
  }),
);

const ORG_PROFILE_POLICIES = Object.entries(
  manifest.record_types.org_profiles,
).map(([fieldKey, entry]) => ({
  record_type: "org_profiles",
  field_key: fieldKey,
  surface: "missionary",
  tenant_id: null,
  visible: entry.missionary.includes("v"),
  editable: entry.missionary.includes("e"),
  exportable: entry.missionary.includes("x"),
  sensitivity_category: entry.category,
}));

const TENANT = "11111111-1111-4111-8111-111111111111";
const WORKER = "22222222-2222-4222-8222-222222222222";
const PROFILE = "33333333-3333-4333-8333-333333333333";
const ASSIGNMENT = "44444444-4444-4444-8444-444444444444";
const POSTGREST_MAX_ROWS = 1000;

const pledgeArgs = z.strictObject({
  p_donor_ids: z.array(z.string()),
  p_after_id: z.string().optional(),
  p_limit: z.number(),
});

const pledgeRows = z.array(
  z
    .object({ id: z.string(), donor_id: z.string(), status: z.string() })
    .catchall(z.json()),
);

interface Row {
  [column: string]: Json | undefined;
}

function createCappedClient(tables: Record<string, Row[]>) {
  const strict = strictTableClient(
    {
      ...tables,
      field_policies: [
        ...DONOR_POLICIES,
        ...MISSIONARY_POLICIES,
        ...PARTY_POLICIES,
        ...ORG_PROFILE_POLICIES,
      ],
    },
    { cap: POSTGREST_MAX_ROWS },
  );

  const answer = (name: string, rows: readonly Row[]) =>
    new StrictTableQuery(name, rows, {
      cap: POSTGREST_MAX_ROWS,
      functionCall: true,
    });

  function rpc(name: string, args?: Row) {
    if (name === "missionary_own_workspace_record") {
      return strict.from("missionaries");
    }

    if (name === "missionary_supporters") {
      const all = tables.donors ?? [];
      const offset = isNumeric(args?.p_offset) ? args.p_offset : 0;

      const limit = isNumeric(args?.p_limit) ? args.p_limit : all.length;

      return answer(name, all.slice(offset, offset + limit));
    }

    if (name === "missionary_supporter_recent_gifts") {
      return answer(
        name,
        (tables.donors ?? []).map(({ id }) => ({
          posted_gift_id: "gift-1",
          donor_id: id,
          gift_date: "2026-08-01",
          currency: "usd",
          amount_cents: 5000,
          is_recurring: false,
        })),
      );
    }

    if (name === "missionary_supporter_names") {
      return answer(name, tables.donors ?? []);
    }

    if (name === "missionary_own_donor_activities") {
      const ids = Array.isArray(args?.p_donor_ids)
        ? z.array(z.string()).parse(args.p_donor_ids)
        : [];

      return answer(
        name,
        (tables.donor_activities ?? []).filter((row) =>
          ids.some((id) => id === row.donor_id),
        ),
      );
    }

    if (
      name === "missionary_partners_with_gifts" ||
      name === "missionary_partner_kinds" ||
      name === "missionary_removed_update_readers" ||
      name === "missionary_posted_gift_history"
    ) {
      return answer(name, []);
    }

    if (name === "missionary_own_pledge_rows") {
      const { p_donor_ids, p_after_id, p_limit } = pledgeArgs.parse(args);

      return answer(
        name,
        pledgeRows
          .parse(tables.donor_pledges ?? [])
          .filter(
            (row) =>
              p_donor_ids.includes(row.donor_id) && row.id > (p_after_id ?? ""),
          )
          .sort((a, b) => (a.id < b.id ? -1 : 1))
          .slice(0, p_limit),
      );
    }

    if (name === "missionary_own_legacy_adjustments") {
      return answer(name, tables.contribution_adjustments ?? []);
    }

    if (name === "missionary_own_legacy_gifts") {
      return answer(name, tables.donations ?? []);
    }

    throw new Error(`Unexpected RPC ${name}`);
  }

  return createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const name = pathname.replace("/rest/v1/", "");

    if (name === "rpc/missionary_task_page") {
      return Response.json({ tasks: [], next: null });
    }

    if (name === "rpc/missionary_supporter_monthly") {
      const { p_donor_ids } = await parsePostgrestJsonBody(
        init,
        z.object({ p_donor_ids: z.array(z.string()).optional() }),
      );

      const givers = pledgeRows
        .parse(tables.donor_pledges ?? [])
        .filter((row) => row.status === "active")
        .map((row) => row.donor_id);

      return Response.json({
        ...NO_MONTHLY_SUPPORT,
        current: { giver_count: givers.length, monthly: [] },
        named_donor_ids: givers.filter(
          (id) => p_donor_ids?.includes(id) ?? true,
        ),
      });
    }

    const idFilter = searchParams.get("id");
    const after = idFilter?.startsWith("gt.") ? idFilter.slice(3) : null;

    const query = name.startsWith("rpc/")
      ? rpc(
          name.slice(4),
          await parsePostgrestJsonBody(init, z.record(z.string(), z.json())),
        )
      : strict.from(name);

    for (const [key, value] of searchParams) {
      if (key === "select") {
        query.select(value);
      } else if (key === "order") {
        for (const term of value.split(",")) {
          const [column, direction, nulls] = term.split(".");
          assert.isDefined(column);
          const ascending = direction !== "desc";
          query.order(column, {
            ascending,
            nullsFirst:
              nulls === undefined ? !ascending : nulls === "nullsfirst",
          });
        }
      } else if (key === "limit") {
        if (after === null) {
          const offset = Number(searchParams.get("offset"));
          query.range(offset, offset + Number(value) - 1);
        }
      } else if (key === "offset" || (key === "id" && after !== null)) {
        continue;
      } else if (value.startsWith("eq.")) {
        query.eq(key, value.slice(3));
      } else if (value === "is.null") {
        query.is(key, null);
      } else if (value.startsWith("in.(")) {
        query.in(key, value.slice(4, -1).split(","));
      } else {
        throw new Error(`Unexpected filter: ${key}`);
      }
    }

    if (
      new Headers(init?.headers).get("accept") ===
      "application/vnd.pgrst.object+json"
    ) {
      query.single();
    }

    const result = await query;

    if (result.error) {
      return Response.json(result.error, { status: 400 });
    }

    return Response.json(
      after === null
        ? result.data
        : z
            .array(z.looseObject({ id: z.string() }))
            .parse(result.data)
            .filter((row) => row.id > after)
            .slice(0, Number(searchParams.get("limit"))),
    );
  });
}

describe("Audit 2 H-2: missionary partner projection and CSV export respect manifest.json", () => {
  it("prevents manifest-denied raw column values from leaking through getMissionaryDonorRows and getMissionaryPortalSnapshot", async () => {
    const namedDonor = {
      id: "donor-named-1",
      tenant_id: TENANT,
      ministry_assignment_id: WORKER,
      name: "Grace Community",
      email: "office@grace.example",
      phone: "+1-555-0100",
      mobile: "+1-555-0101",
      work_phone: "+1-555-0102",
      preferred_contact: "email",
      avatar_url: "https://cdn.example.test/grace.png",
      location: "Toronto, ON",
      website: "https://grace.example",
      organization: "Grace Fellowship",
      birthday: "1980-05-12",
      anniversary: "2005-06-15",
      spouse: "Jordan",
      frequency: "monthly",
      last_gift_date: "2026-08-01T00:00:00.000Z",
      gift_count: 4,
      notes: "CONFIDENTIAL_PASTORAL_CARE_NOTE",
      tags: ["SENSITIVE_SECURITY_TAG"],
      address: { street: "123 Secret Home Rd", city: "Toronto", country: "CA" },
      work_address: { street: "456 Secret Work Ave", city: "Toronto" },
      title: "SECRET_CARE_TITLE",
      type: "Church",
      status: "Lapsed",
      score: 97,
      joined_date: "2019-03-14",
      created_at: "2019-03-14T00:00:00.000Z",
      giving_preferences: {
        defaultAnonymousToRecipient: false,
        internalFlag: "SECRET_PREF",
      },
      named_to_worker: true,
      donor_is_restricted_party: false,
      has_active_pledge: false,
    };

    const client = createCappedClient({
      profiles: [
        {
          id: PROFILE,
          email: "worker@example.test",
          first_name: "Sam",
          last_name: "Ortiz",
          full_name: "Sam Ortiz",
          display_name: "Sam Ortiz",
          phone: null,
        },
      ],
      missionaries: [
        {
          id: WORKER,
          tenant_id: TENANT,
          worker_public_profile: null,
          mission_field: "East Asia",
          funding_goal: 500_000,
          current_funding: 200_000,
          location: "Tokyo",
          phone: null,
          timezone: "Asia/Tokyo",
          region: "Asia",
          social_links: {},
        },
      ],
      donors: [namedDonor],
      donor_activities: [],
      donor_pledges: [],
      donations: [],
      posts: [],
    });

    const page = await getMissionaryDonorRows({
      sessionClient: client,
      assignmentId: ASSIGNMENT,
      profileId: PROFILE,
      tenantId: TENANT,
      limit: 25,
      offset: 0,
    });

    expect(page.donors).toHaveLength(1);
    const partner = page.donors[0];
    assert.isDefined(partner);
    expect(partner.name).toBe("Grace Community");
    expect(partner.email).toBe("office@grace.example");
    expect(partner.notes).toBeUndefined();
    expect(partner.tags).toEqual([]);
    expect(partner.address).toEqual({});
    expect(partner.work_address).toBeUndefined();
    expect(partner.title).toBeUndefined();
    expect(partner.type).toBeNull();
    expect(partner.status).toBe("Active");
    expect(partner.score).toBe(0);
    expect(partner.joined_date).toBe("");
    expect(Object.hasOwn(partner, "giving_preferences")).toBe(false);

    const serialized = JSON.stringify(partner);

    for (const forbidden of [
      "Grace Fellowship",
      "Jordan",
      "CONFIDENTIAL_PASTORAL_CARE_NOTE",
      "SENSITIVE_SECURITY_TAG",
      "123 Secret Home Rd",
      "456 Secret Work Ave",
      "SECRET_CARE_TITLE",
      "SECRET_PREF",
      "2019-03-14",
      "Lapsed",
      "Church",
    ]) {
      expect(serialized).not.toContain(forbidden);
    }

    const snapshot = await getMissionaryPortalSnapshot({
      sessionClient: client,
      assignmentId: ASSIGNMENT,
      profileId: PROFILE,
      tenantId: TENANT,
      assignment: {
        assignmentId: ASSIGNMENT,
        userId: PROFILE,
        tenantId: TENANT,
        revision: "1",
        membershipRole: "missionary",
        staffRole: null,
        isTenantAdmin: false,
      },
      loginEmail: null,
    });

    expect(snapshot.donorRelationships).toHaveLength(1);
    const donorRelationship = snapshot.donorRelationships?.[0];
    assert.isDefined(donorRelationship);
    expect(donorRelationship.displayName).toBe("Grace Community");
    expect(donorRelationship.status).toBe("active");
    expect(donorRelationship.tags).toEqual([]);

    for (const forbidden of [
      "Lapsed",
      "SENSITIVE_SECURITY_TAG",
      "Grace Fellowship",
      "Jordan",
      "CONFIDENTIAL_PASTORAL_CARE_NOTE",
      "+1-555-0100",
      "Toronto",
    ]) {
      expect(JSON.stringify(snapshot)).not.toContain(forbidden);
    }
  });

  it("restricts partnersToCsv exported columns strictly to fields whose manifest.json missionary export flag is x", () => {
    const allowedExportFields = new Set(
      Object.entries(manifest.record_types.donors)
        .filter(([, entry]) => entry.missionary.includes("x"))
        .map(([fieldKey]) => fieldKey),
    );

    expect(PARTNER_EXPORT_COLUMNS.length).toBeGreaterThan(0);

    for (const column of PARTNER_EXPORT_COLUMNS) {
      expect(allowedExportFields.has(column.fieldKey)).toBe(true);
    }

    const sampleDonor: Donor = {
      id: "donor-1",
      name: "Ada Lovelace",
      initials: "AL",
      type: "Person",
      status: "Active",
      total_given: null,
      last_gift_date: "2026-07-01T00:00:00.000Z",
      last_gift_amount: null,
      frequency: "Monthly",
      email: "ada@example.test",
      phone: "+1-555-0100",
      preferred_contact: "email",
      avatar_url: "https://cdn.example.test/ada.png",
      location: "London",
      address: {
        street: "1 Analytical Way",
        city: "London",
        state: "LDN",
        zip: "SW1A",
      },
      joined_date: "2024-01-01",
      notes: "PRIVATE_NOTE",
      tags: ["PRIVATE_TAG"],
      score: 90,
      activities: [],
      recurring_donations: [],
      has_active_pledge: true,
      is_anonymous: false,
      own_partner: true,
      can_edit: true,
    };

    const csv = partnersToCsv([sampleDonor]);
    const [headerLine, rowLine] = csv.trim().split("\r\n");

    expect(headerLine).toBe('"Avatar URL"');
    expect(rowLine).toBe('"https://cdn.example.test/ada.png"');

    for (const forbidden of [
      "Ada Lovelace",
      "ada@example.test",
      "555-0100",
      "1 Analytical Way",
      "PRIVATE_NOTE",
      "PRIVATE_TAG",
      "Monthly",
    ]) {
      expect(csv).not.toContain(forbidden);
    }
  });
});

describe("Audit 3 M6: per-partner active pledge accuracy without cross-partner shared-limit truncation", () => {
  it("preserves partner B older active pledge when partner A has more than 1,000 newer pledges on the same page", async () => {
    const busyPartnerPledges: Row[] = Array.from({ length: 1050 }, (_, i) => ({
      id: `pl-busy-${String(i).padStart(4, "0")}`,
      tenant_id: TENANT,
      donor_id: "donor-busy",
      missionary_id: WORKER,
      amount: 2500,
      currency: "USD",
      frequency: "monthly",
      status: "cancelled",
      start_date: "2026-01-01",
      created_at: `2026-06-01T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
      total_paid: 2500,
      total_expected: 2500,
      payments_completed: 1,
      payments_remaining: 0,
    }));

    const quietPartnerActivePledge: Row = {
      id: "pl-quiet-active",
      tenant_id: TENANT,
      donor_id: "donor-quiet",
      missionary_id: WORKER,
      amount: 10_000,
      currency: "USD",
      frequency: "monthly",
      status: "active",
      start_date: "2023-02-01",
      created_at: "2023-02-01T00:00:00.000Z",
      total_paid: 120_000,
      total_expected: 240_000,
      payments_completed: 12,
      payments_remaining: 12,
    };

    const client = createCappedClient({
      missionaries: [{ id: WORKER, tenant_id: TENANT }],
      donors: [
        {
          id: "donor-busy",
          tenant_id: TENANT,
          ministry_assignment_id: WORKER,
          name: "Busy Partner",
          giving_preferences: { defaultAnonymousToRecipient: false },
          named_to_worker: true,
          donor_is_restricted_party: false,
          has_active_pledge: false,
        },
        {
          id: "donor-quiet",
          tenant_id: TENANT,
          ministry_assignment_id: WORKER,
          name: "Quiet Loyal Partner",
          giving_preferences: { defaultAnonymousToRecipient: false },
          named_to_worker: true,
          donor_is_restricted_party: false,
          has_active_pledge: true,
        },
      ],
      donor_activities: [],
      donor_pledges: [...busyPartnerPledges, quietPartnerActivePledge],
      donations: [],
    });

    const page = await getMissionaryDonorRows({
      sessionClient: client,
      assignmentId: ASSIGNMENT,
      profileId: PROFILE,
      tenantId: TENANT,
      limit: 50,
      offset: 0,
    });

    const busy = page.donors.find((d) => d.id === "donor-busy");
    const quiet = page.donors.find((d) => d.id === "donor-quiet");
    assert.isDefined(busy);
    assert.isDefined(quiet);

    expect(busy.has_active_pledge).toBe(false);
    expect(quiet.has_active_pledge).toBe(true);
    expect(quiet.recurring_donations).toEqual([
      expect.objectContaining({
        id: "pl-quiet-active",
        amount: 10_000,
        status: "active",
      }),
    ]);
  });
});
