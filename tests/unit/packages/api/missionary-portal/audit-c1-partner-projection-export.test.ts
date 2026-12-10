import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  PARTNER_EXPORT_COLUMNS,
  partnersToCsv,
} from "../../../../../apps/missionary/app/donors/partners-export";
import { getMissionaryDonorRows } from "../../../../../packages/api/src/missionary-portal/donors";
import { getMissionaryPortalSnapshot } from "../../../../../packages/api/src/missionary-portal/service";

import type { Donor } from "../../../../../apps/missionary/app/donors/donor-types";

const manifest = JSON.parse(
  readFileSync(
    path.resolve(
      import.meta.dirname,
      "../../../../../docs/security/field-policies/manifest.json",
    ),
    "utf8",
  ),
) as {
  record_types: {
    donors: Record<string, { category: string; missionary: string }>;
    missionaries: Record<string, { category: string; missionary: string }>;
  };
};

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

const TENANT = "11111111-1111-4111-8111-111111111111";
const WORKER = "22222222-2222-4222-8222-222222222222";
const PROFILE = "33333333-3333-4333-8333-333333333333";
const ASSIGNMENT = "44444444-4444-4444-8444-444444444444";
const POSTGREST_MAX_ROWS = 1000;

type Row = Record<string, unknown>;

function createCappedClient(tables: Record<string, Row[]>) {
  return {
    rpc(name: string, args?: Row) {
      if (name === "missionary_own_workspace_record") {
        return this.from("missionaries");
      }
      if (name === "missionary_own_partners") {
        const all = tables.donors ?? [];
        const offset = typeof args?.p_offset === "number" ? args.p_offset : 0;
        const limit =
          typeof args?.p_limit === "number" ? args.p_limit : all.length;
        return this.fromData("donors", all.slice(offset, offset + limit));
      }
      if (name === "missionary_own_donor_activities") {
        const ids = Array.isArray(args?.p_donor_ids)
          ? (args.p_donor_ids as string[])
          : [];
        const rows = (tables.donor_activities ?? []).filter((r) =>
          ids.includes(String(r.donor_id)),
        );
        return this.fromData("donor_activities", rows);
      }
      if (name === "missionary_posted_effective_lines") {
        return this.fromData("posted_lines", []);
      }
      if (name === "missionary_own_tasks") {
        return this.fromData("missionary_tasks", tables.missionary_tasks ?? []);
      }
      if (name === "missionary_own_legacy_adjustments") {
        return this.fromData(
          "contribution_adjustments",
          tables.contribution_adjustments ?? [],
        );
      }
      if (name === "missionary_own_legacy_gifts") {
        return this.from("donations");
      }
      throw new Error(`Unexpected RPC ${name}`);
    },
    from(table: string) {
      if (table === "field_policies") {
        return this.fromData("field_policies", [
          ...DONOR_POLICIES,
          ...MISSIONARY_POLICIES,
        ]);
      }
      return this.fromData(table, tables[table] ?? []);
    },
    fromData(table: string, source: Row[]) {
      const filters: Array<(row: Row) => boolean> = [];
      let limitVal: number | null = null;
      let rangeVal: [number, number] | null = null;
      const query = {
        select: () => query,
        eq: (col: string, val: unknown) => {
          filters.push((r) => r[col] === val);
          return query;
        },
        is: (col: string, val: unknown) => {
          filters.push((r) => r[col] === val);
          return query;
        },
        neq: (col: string, val: unknown) => {
          filters.push((r) => r[col] !== val);
          return query;
        },
        in: (col: string, vals: unknown[]) => {
          filters.push((r) => vals.includes(r[col]));
          return query;
        },
        gt: (col: string, val: string) => {
          filters.push((r) => String(r[col]) > val);
          return query;
        },
        order: () => query,
        limit: (n: number) => {
          limitVal = n;
          return query;
        },
        range: (from: number, to: number) => {
          rangeVal = [from, to];
          return query;
        },
        maybeSingle: () => {
          const rows = source.filter((r) => filters.every((f) => f(r)));
          return Promise.resolve({ data: rows[0] ?? null, error: null });
        },
        single: () => {
          const rows = source.filter((r) => filters.every((f) => f(r)));
          return Promise.resolve({
            data: rows[0] ?? null,
            error: rows[0] ? null : { code: "PGRST116", message: "not found" },
          });
        },
        then: (resolve: (val: { data: Row[]; error: null }) => unknown) => {
          let rows = source.filter((r) => filters.every((f) => f(r)));
          if (rangeVal) {
            rows = rows.slice(rangeVal[0], rangeVal[1] + 1);
          } else if (limitVal !== null) {
            rows = rows.slice(0, limitVal);
          }
          if (table !== "field_policies") {
            rows = rows.slice(0, POSTGREST_MAX_ROWS);
          }
          return Promise.resolve({ data: rows, error: null }).then(resolve);
        },
      };
      return query;
    },
  };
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
      missionary_tasks: [],
    });

    const page = await getMissionaryDonorRows({
      sessionClient: client as never,
      assignmentId: ASSIGNMENT,
      profileId: PROFILE,
      tenantId: TENANT,
      limit: 25,
      offset: 0,
    });

    expect(page.donors).toHaveLength(1);
    const partner = page.donors[0]!;
    expect(partner.name).toBe("Grace Community");
    expect(partner.email).toBe("office@grace.example");
    expect(partner.notes).toBeUndefined();
    expect(partner.tags).toEqual([]);
    expect(partner.address).toEqual({});
    expect(partner.work_address).toBeUndefined();
    expect(partner.title).toBeUndefined();
    expect(partner.type).toBe("Individual");
    expect(partner.status).toBe("Active");
    expect(partner.score).toBe(0);
    expect(partner.joined_date).toBe("");
    expect(Object.hasOwn(partner, "giving_preferences")).toBe(false);

    const serialized = JSON.stringify(partner);
    for (const forbidden of [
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
      sessionClient: client as never,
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
    });

    expect(snapshot.donorRelationships).toHaveLength(1);
    expect(snapshot.donorRelationships[0]!.status).toBe("active");
    expect(snapshot.donorRelationships[0]!.tags).toEqual([]);
    expect(JSON.stringify(snapshot.donorRelationships[0])).not.toContain(
      "Lapsed",
    );
    expect(JSON.stringify(snapshot.donorRelationships[0])).not.toContain(
      "SENSITIVE_SECURITY_TAG",
    );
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
      type: "Individual",
      status: "Active",
      total_given: 50_000,
      last_gift_date: "2026-07-01T00:00:00.000Z",
      last_gift_amount: 10_000,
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
    });

    const page = await getMissionaryDonorRows({
      sessionClient: client as never,
      assignmentId: ASSIGNMENT,
      profileId: PROFILE,
      tenantId: TENANT,
      limit: 50,
      offset: 0,
    });

    const busy = page.donors.find((d) => d.id === "donor-busy")!;
    const quiet = page.donors.find((d) => d.id === "donor-quiet")!;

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
