import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  CATALOG_RULES_SINCE,
  LOCKED_READ_COLUMNS,
  STAFF_ONLY_READS,
  TENANT_CONDITION,
  evaluateTenantRlsCatalog,
  formatTenantRlsCatalogSummary,
} from "../../../scripts/verify/tenant-rls-catalog.mjs";

const STAFF = "( SELECT authz.staff_read() AS staff_read)";

const role = (name: string) =>
  `( SELECT authz.assignment_is('${name}'::authz.membership_role) AS assignment_is)`;

const OWN_ROWS =
  "(missionary_id IN ( SELECT authz.caller_missionary_ids() AS caller_missionary_ids))";

const DONOR_BRANCH = `(${role("donor")} AND (donor_id IN ( SELECT d.id\n   FROM donors d)))`;
const MISSIONARY_BRANCH = `(${role("missionary")} AND ${OWN_ROWS})`;

const within = (...branches: string[]) =>
  `((${TENANT_CONDITION}) AND ${branches.length > 1 ? `(${branches.join(" OR ")})` : branches.join("")})`;

type Policy = {
  table: string;
  policy: string;
  cmd: string;
  roles: string[];
  permissive: boolean;
  using: string | null;
  check: string | null;
  granted: boolean;
  writable: boolean;
};

const policy = (
  table: string,
  using: string | null,
  over: Partial<Policy> = {},
): Policy => ({
  table,
  policy: `${table} select`,
  cmd: "SELECT",
  roles: ["authenticated"],
  permissive: true,
  using,
  check: null,
  granted: true,
  writable: false,
  ...over,
});

const reviewed = (): Policy[] => [
  policy("donations", within(STAFF)),
  policy("donor_activities", within(STAFF)),
  policy("donor_pledges", within(STAFF)),
  policy("donors", within(STAFF)),
];

type Column = { column: string; exists: boolean; readable_by: string[] };

const columns = (over: Partial<Record<string, Partial<Column>>> = {}) =>
  LOCKED_READ_COLUMNS.map((column) => ({
    column,
    exists: true,
    readable_by: [],
    ...over[column],
  }));

const RULES = new Set([
  "LOCKED_READ_COLUMN_MISSING",
  "LOCKED_READ_COLUMN_GRANTED",
  "DIRECT_READ_POLICY_MISSING",
  "DIRECT_READ_WIDENED",
]);

const failuresSchema = z.array(
  z.looseObject({
    code: z.string(),
    table: z.string().optional(),
    detail: z.string(),
  }),
);

function judge(
  input: { policies?: Policy[]; locked_read_columns?: Column[] | undefined },
  appliedThrough?: string,
) {
  return evaluateTenantRlsCatalog(
    {
      tables: [],
      definers: [],
      commands: [],
      wrappers: [],
      grants: [],
      published: [],
      policies: reviewed(),
      locked_read_columns: columns(),
      ...input,
    },
    { entries: [] },
    { entries: [] },
    { entries: [] },
    undefined,
    undefined,
    [],
    undefined,
    undefined,
    undefined,
    appliedThrough,
  );
}

const failures = (...args: Parameters<typeof judge>) =>
  failuresSchema
    .parse(judge(...args).failures)
    .filter((failure) => RULES.has(failure.code));

const codes = (...args: Parameters<typeof judge>) =>
  failures(...args).map((failure) => `${failure.code} ${failure.table}`);

const replacing = (changed: Policy) =>
  reviewed().map((item) => (item.table === changed.table ? changed : item));

describe("the columns no signed-in role is granted", () => {
  it("are the ones the gated readers answer", () => {
    expect(LOCKED_READ_COLUMNS).toEqual([
      "donations.donor_id",
      "donations.pledge_id",
      "donations.provider_account_ref",
      "donations.stripe_charge_id",
      "donations.stripe_payment_intent_id",
      "donations.stripe_refund_ids",
      "donor_activities.donor_id",
      "donor_pledges.donor_id",
      "donor_pledges.payment_method",
      "donor_pledges.stripe_payment_method_id",
      "donor_pledges.stripe_subscription_id",
      "donors.stripe_customer_id",
      "email_send_logs.recipient_id",
      "email_send_logs.recipient_kind",
      "gift_receipt_facts.donor_address",
      "gift_receipt_facts.donor_id",
      "gift_receipt_facts.donor_legal_name",
      "gift_receipt_facts.fact_reason",
      "posted_gift_entries.entry_kind",
      "posted_gift_entries.entry_reason",
      "posted_gift_entries.source_key",
      "posted_gifts.donor_id",
    ]);
  });

  it("pass while neither Data API role reads any of them", () => {
    expect(failures({})).toEqual([]);
  });

  it.each(
    LOCKED_READ_COLUMNS.flatMap((column) =>
      ["authenticated", "anon"].map((reader) => ({ column, reader })),
    ),
  )("fail when $reader may read $column", ({ column, reader }) => {
    const [failure, ...rest] = failures({
      locked_read_columns: columns({ [column]: { readable_by: [reader] } }),
    });

    expect(rest).toEqual([]);
    expect(failure).toMatchObject({
      code: "LOCKED_READ_COLUMN_GRANTED",
      table: column.split(".")[0],
    });
    expect(failure?.detail).toContain(`${reader} may SELECT public.${column}`);
  });

  it("fail when the catalog has no such column, or the snapshot no row for it", () => {
    const name = "posted_gifts.donor_id";

    expect(
      codes({ locked_read_columns: columns({ [name]: { exists: false } }) }),
    ).toEqual(["LOCKED_READ_COLUMN_MISSING posted_gifts"]);
    expect(
      codes({
        locked_read_columns: columns().filter((row) => row.column !== name),
      }),
    ).toEqual(["LOCKED_READ_COLUMN_MISSING posted_gifts"]);
  });
});

describe("the tables read directly by staff alone", () => {
  it("are donors with their gifts, pledges and activity", () => {
    expect(STAFF_ONLY_READS).toEqual([
      "donations",
      "donor_activities",
      "donor_pledges",
      "donors",
    ]);
  });

  it.each([
    ["donations", "a donor branch", within(STAFF, DONOR_BRANCH)],
    ["donations", "a missionary branch", within(STAFF, MISSIONARY_BRANCH)],
    ["donor_activities", "a donor branch", within(STAFF, DONOR_BRANCH)],
    ["donor_pledges", "a donor branch", within(STAFF, DONOR_BRANCH)],
    ["donor_pledges", "a missionary branch", within(STAFF, MISSIONARY_BRANCH)],
    ["donors", "a donor branch", within(STAFF, DONOR_BRANCH)],
    ["donors", "a missionary branch", within(STAFF, MISSIONARY_BRANCH)],
    [
      "donor_pledges",
      "a missionary branch without its rows",
      within(STAFF, role("missionary")),
    ],
    [
      "donor_pledges",
      "a missionary's rows for any role",
      within(STAFF, OWN_ROWS),
    ],
    ["donations", "no condition but the tenant", `(${TENANT_CONDITION})`],
    ["donations", "no USING at all", null],
    [
      "donations",
      "the staff check only inside a sub-select",
      within(`(id IN ( SELECT d.id\n   FROM donations d\n  WHERE ${STAFF}))`),
    ],
  ])("%s fails with %s", (table, _title, using) => {
    expect(codes({ policies: replacing(policy(table, using)) })).toEqual([
      `DIRECT_READ_WIDENED ${table}`,
    ]);
  });

  it("fail for a second policy that widens the read, FOR SELECT or FOR ALL, whatever its role", () => {
    for (const over of [
      { cmd: "SELECT" },
      { cmd: "ALL" },
      { roles: ["public"] },
      { roles: ["anon"] },
    ]) {
      expect(
        codes({
          policies: [
            ...reviewed(),
            policy("donations", within(DONOR_BRANCH), {
              policy: "second",
              ...over,
            }),
          ],
        }),
      ).toEqual(["DIRECT_READ_WIDENED donations"]);
    }
  });

  it("pass beside a deny, a restrictive policy and a policy that governs no read", () => {
    expect(
      codes({
        policies: [
          ...reviewed(),
          policy("donations", "false", { policy: "deny", cmd: "ALL" }),
          policy("donations", within(DONOR_BRANCH), {
            policy: "narrower",
            permissive: false,
          }),
          policy("donations", within(DONOR_BRANCH), {
            policy: "update",
            cmd: "UPDATE",
          }),
        ],
      }),
    ).toEqual([]);
  });

  it("fail when a listed table has no policy that governs reads, so a rename cannot empty the rule", () => {
    expect(
      codes({
        policies: reviewed().filter((item) => item.table !== "donor_pledges"),
      }),
    ).toEqual(["DIRECT_READ_POLICY_MISSING donor_pledges"]);
  });
});

describe("where the direct-read rules hold", () => {
  const widened = {
    policies: replacing(policy("donations", within(STAFF, DONOR_BRANCH))),
    locked_read_columns: columns({
      "posted_gifts.donor_id": { readable_by: ["authenticated"] },
    }),
  };

  it("from 20270357399000 on, not on a replay that stops before it", () => {
    expect(CATALOG_RULES_SINCE.DIRECT_READS).toBe("20270357399000");
    expect(codes(widened, "20270357398000")).toEqual([]);

    for (const appliedThrough of ["20270357399000", undefined]) {
      expect(codes(widened, appliedThrough)).toEqual([
        "LOCKED_READ_COLUMN_GRANTED posted_gifts",
        "DIRECT_READ_WIDENED donations",
      ]);
    }
  });

  it("are counted in the summary line only when they were judged", () => {
    expect(formatTenantRlsCatalogSummary(judge({}))).toContain(
      "Direct reads: 22 columns are granted to no signed-in role, and 4 tables admit staff alone.",
    );
    expect(
      formatTenantRlsCatalogSummary(judge({}, "20270357398000")),
    ).not.toContain("Direct reads");
  });
});
