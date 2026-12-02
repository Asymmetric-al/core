type Row = Record<string, unknown>;

export const TENANT = "11111111-1111-4111-8111-111111111111";
export const OTHER_TENANT = "22222222-2222-4222-8222-222222222222";

export const ORG_GENERAL = "aaaaaaaa-0000-4000-8000-00000000000a";
export const ORG_BUILDING = "aaaaaaaa-0000-4000-8000-00000000000b";
export const ORG_MERCY = "aaaaaaaa-0000-4000-8000-00000000000c";
export const ORG_CLOSED = "aaaaaaaa-0000-4000-8000-00000000000d";
export const FEE_COVER = "aaaaaaaa-0000-4000-8000-00000000000e";
export const MISSIONARY_FUND = "aaaaaaaa-0000-4000-8000-00000000000f";
export const PROJECT_FUND = "aaaaaaaa-0000-4000-8000-000000000010";
export const OTHER_ORG_FUND = "aaaaaaaa-0000-4000-8000-000000000011";

function splitTopLevel(expression: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of expression) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  if (current) parts.push(current);
  return parts;
}

function matchesTerm(row: Row, term: string): boolean {
  if (term.startsWith("and(") && term.endsWith(")")) {
    return splitTopLevel(term.slice(4, -1)).every((part) =>
      matchesTerm(row, part),
    );
  }
  const [column, op, ...rest] = term.split(".");
  const value = rest.join(".");
  const cell = row[column!];
  if (op === "is") return value === "null" ? cell == null : false;
  if (cell == null) return false;
  const text = String(cell);
  if (op === "eq") return text === value;
  if (op === "gte") return text >= value;
  if (op === "lte") return text <= value;
  if (op === "lt") return text < value;
  throw new Error("Unsupported filter term: " + term);
}

export class QueryBuilder implements PromiseLike<{ data: Row[]; error: null }> {
  private filters: Array<(row: Row) => boolean> = [];
  private orders: Array<{
    column: string;
    ascending: boolean;
    nullsFirst: boolean;
  }> = [];
  private rangeWindow: { from: number; to: number } | null = null;
  private limitCount: number | null = null;

  constructor(private readonly rows: Row[]) {}

  select() {
    return this;
  }

  eq(column: string, value: unknown) {
    this.filters.push((row) => row[column] === value);
    return this;
  }

  neq(column: string, value: unknown) {
    this.filters.push((row) => row[column] !== value);
    return this;
  }

  is(column: string, value: null) {
    this.filters.push((row) => (row[column] ?? null) === value);
    return this;
  }

  in(column: string, values: unknown[]) {
    if (values.length > 150) throw new Error("Lookup exceeded 150 IDs");
    this.filters.push((row) => values.includes(row[column]));
    return this;
  }

  or(expression: string) {
    const terms = splitTopLevel(expression);
    this.filters.push((row) => terms.some((term) => matchesTerm(row, term)));
    return this;
  }

  order(
    column: string,
    options?: { ascending?: boolean; nullsFirst?: boolean },
  ) {
    this.orders.push({
      column,
      ascending: options?.ascending ?? true,
      nullsFirst: options?.nullsFirst ?? false,
    });
    return this;
  }

  range(from: number, to: number) {
    this.rangeWindow = { from, to };
    return this;
  }

  limit(count: number) {
    this.limitCount = count;
    return this;
  }

  then<TResult1 = { data: Row[]; error: null }, TResult2 = never>(
    onfulfilled?:
      | ((value: {
          data: Row[];
          error: null;
        }) => TResult1 | PromiseLike<TResult1>)
      | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return Promise.resolve({ data: this.resolveRows(), error: null }).then(
      onfulfilled,
      onrejected,
    );
  }

  private resolveRows() {
    let rows = this.rows.filter((row) =>
      this.filters.every((filter) => filter(row)),
    );
    if (this.orders.length > 0) {
      rows = [...rows].sort((left, right) => {
        for (const { column, ascending, nullsFirst } of this.orders) {
          const a = left[column];
          const b = right[column];
          if (a == null || b == null) {
            if (a == null && b == null) continue;
            return (a == null) === nullsFirst ? -1 : 1;
          }
          const compared =
            typeof a === "number" && typeof b === "number"
              ? a - b
              : String(a).localeCompare(String(b));
          if (compared !== 0) return ascending ? compared : -compared;
        }
        return 0;
      });
    }
    if (this.rangeWindow) {
      rows = rows.slice(this.rangeWindow.from, this.rangeWindow.to + 1);
    }
    if (this.limitCount != null) rows = rows.slice(0, this.limitCount);
    return rows.slice(0, 1000);
  }
}

/**
 * A caller-token client over in-memory tables: reads see only the caller's
 * tenant, as RLS does, and the staff effective-lines function answers the
 * caller's tenant's posted lines.
 */
export function createCallerClient(
  tables: Record<string, Row[]>,
  callerTenant: string = TENANT,
) {
  const rpcCalls: string[] = [];
  const fromCalls: string[] = [];
  const ownTenant = (rows: Row[]) =>
    rows.filter((row) => row.tenant_id === callerTenant);
  return {
    rpcCalls,
    fromCalls,
    rpc(name: string) {
      rpcCalls.push(name);
      if (name === "posted_gift_effective_lines_for_staff") {
        return new QueryBuilder(
          ownTenant(tables.posted_gift_effective_lines ?? []),
        );
      }
      throw new Error(`Unexpected rpc ${name}`);
    },
    from(table: string) {
      fromCalls.push(table);
      return new QueryBuilder(ownTenant(tables[table] ?? []));
    },
  };
}

function fund(row: Row): Row {
  return {
    tenant_id: TENANT,
    currency: "usd",
    description: "Internal care notes",
    public_note: null,
    public_visibility: "hidden",
    restriction_class: "unrestricted",
    system_purpose: null,
    missionary_id: null,
    is_active: true,
    shortcut_rank: null,
    ...row,
  };
}

export const FUNDS: Row[] = [
  fund({
    id: ORG_GENERAL,
    name: "General Fund",
    fund_kind: "organization",
    shortcut_rank: 1,
    public_visibility: "listed",
  }),
  fund({
    id: ORG_BUILDING,
    name: "Building Fund",
    fund_kind: "organization",
    restriction_class: "purpose_restricted",
    shortcut_rank: 2,
  }),
  fund({ id: ORG_MERCY, name: "Mercy Fund", fund_kind: "organization" }),
  fund({
    id: ORG_CLOSED,
    name: "Old Appeal",
    fund_kind: "organization",
    is_active: false,
  }),
  fund({
    id: FEE_COVER,
    name: "Fee cover",
    fund_kind: "system",
    system_purpose: "fee_cover",
  }),
  fund({
    id: MISSIONARY_FUND,
    name: "Mina's support",
    fund_kind: "missionary",
    missionary_id: "missionary-1",
    restriction_class: "purpose_restricted",
  }),
  fund({ id: PROJECT_FUND, name: "Well project", fund_kind: "project" }),
  fund({
    id: OTHER_ORG_FUND,
    tenant_id: OTHER_TENANT,
    name: "Other org general",
    fund_kind: "organization",
    shortcut_rank: 1,
  }),
];

let donationSeq = 0;
function donation(row: Row): Row {
  donationSeq += 1;
  return {
    id: `dddddddd-0000-4000-8000-${String(donationSeq).padStart(12, "0")}`,
    tenant_id: TENANT,
    donor_id: "donor-1",
    missionary_id: null,
    amount: 10000,
    refund_amount: 0,
    currency: "usd",
    status: "completed",
    intake_format: "legacy_header",
    is_anonymous: false,
    gift_date: "2026-05-01",
    created_at: "2026-05-01T00:00:00.000Z",
    ...row,
  };
}

/** Legacy 60/40: one gift of 100 split 60 to General, 40 to a project. */
export const LEGACY_SPLIT = donation({
  fund_id: ORG_GENERAL,
  donor_id: "donor-1",
});
/** Legacy 100 -> B: a missionary gift moved whole into the Building Fund. */
export const LEGACY_MOVED = donation({
  fund_id: MISSIONARY_FUND,
  donor_id: "donor-2",
});
/** A legacy gift to the fee-cover fund never counts for an organization fund. */
export const LEGACY_FEE = donation({ fund_id: FEE_COVER, amount: 500 });
/** A closed fund keeps its history in Reports. */
export const LEGACY_CLOSED = donation({
  fund_id: ORG_CLOSED,
  amount: 2000,
  donor_id: "donor-3",
});
/** Another organization's gift never reaches this tenant's figures. */
export const OTHER_TENANT_GIFT = donation({
  tenant_id: OTHER_TENANT,
  fund_id: OTHER_ORG_FUND,
  amount: 99900,
});

export const ADJUSTMENTS: Row[] = [
  {
    id: "adj-split",
    adjustment_type: "allocation",
    tenant_id: TENANT,
    donation_id: LEGACY_SPLIT.id,
    status: "applied",
    created_at: "2026-05-02T00:00:00.000Z",
    effective_values: {
      designationLines: [
        {
          id: "l1",
          amountCents: 6000,
          fundId: ORG_GENERAL,
          missionaryId: null,
          memo: null,
        },
        {
          id: "l2",
          amountCents: 4000,
          fundId: PROJECT_FUND,
          missionaryId: null,
          memo: null,
        },
      ],
    },
  },
  {
    id: "adj-move",
    adjustment_type: "amount_fund",
    tenant_id: TENANT,
    donation_id: LEGACY_MOVED.id,
    status: "applied",
    created_at: "2026-05-02T00:00:00.000Z",
    effective_values: { fundId: ORG_BUILDING, missionaryId: null },
  },
];

function line(row: Row): Row {
  return {
    tenant_id: TENANT,
    missionary_id: null,
    legal_entity_id: "entity-1",
    donor_id: "donor-4",
    gift_date: "2026-05-03",
    currency: "usd",
    recorded_outside_asym: false,
    ...row,
  };
}

/** Posted gift ids, as the effective view names them. */
export const POSTED_ORG_GIFT = "eeeeeeee-0000-4000-8000-000000000001";
export const POSTED_ZEROED = "eeeeeeee-0000-4000-8000-000000000002";
export const POSTED_USD_MERCY = "eeeeeeee-0000-4000-8000-000000000003";

/**
 * The staff effective view, as the database answers it: fee-cover lines are
 * never in it, a posted line delta is already applied, and a zeroed line
 * answers zero.
 */
export const POSTED_LINES: Row[] = [
  // A posted organization-fund gift whose intake names no header fund.
  line({
    posted_gift_id: POSTED_ORG_GIFT,
    fund_id: ORG_GENERAL,
    effective_amount_cents: 2500,
  }),
  line({
    posted_gift_id: POSTED_ORG_GIFT,
    fund_id: MISSIONARY_FUND,
    missionary_id: "missionary-1",
    effective_amount_cents: 1500,
  }),
  // A line zeroed by a posted delta stays in the view at zero.
  line({
    posted_gift_id: POSTED_ZEROED,
    fund_id: ORG_BUILDING,
    effective_amount_cents: 0,
  }),
  line({
    posted_gift_id: POSTED_ZEROED,
    fund_id: ORG_MERCY,
    currency: "eur",
    effective_amount_cents: 3000,
  }),
  line({
    posted_gift_id: POSTED_USD_MERCY,
    fund_id: ORG_MERCY,
    effective_amount_cents: 1000,
  }),
  line({
    tenant_id: OTHER_TENANT,
    posted_gift_id: "eeeeeeee-0000-4000-8000-000000000099",
    fund_id: OTHER_ORG_FUND,
    effective_amount_cents: 77700,
  }),
];

/** A line-based gift still in review: 7 to General, 1 to fee cover. */
export const STAGED_GIFTS: Row[] = [
  {
    id: "ffffffff-0000-4000-8000-000000000001",
    tenant_id: TENANT,
    status: "needs_review",
    intake_format: "line_based",
    currency: "usd",
  },
  {
    id: "ffffffff-0000-4000-8000-000000000002",
    tenant_id: TENANT,
    status: "posted",
    intake_format: "line_based",
    currency: "usd",
  },
];

export const STAGED_ALLOCATIONS: Row[] = [
  {
    id: "alloc-1",
    tenant_id: TENANT,
    staged_gift_id: "ffffffff-0000-4000-8000-000000000001",
    fund_id: ORG_GENERAL,
    amount: 700,
  },
  {
    id: "alloc-2",
    tenant_id: TENANT,
    staged_gift_id: "ffffffff-0000-4000-8000-000000000001",
    fund_id: FEE_COVER,
    amount: 100,
  },
  {
    id: "alloc-3",
    tenant_id: TENANT,
    staged_gift_id: "ffffffff-0000-4000-8000-000000000002",
    fund_id: ORG_GENERAL,
    amount: 900,
  },
];

/** Each posted gift's donation row, as posted_gifts links them. */
export const POSTED_DONATION_IDS: Record<string, string> = {
  [POSTED_ORG_GIFT]: "dddddddd-0000-4000-8000-0000000000a1",
  [POSTED_ZEROED]: "dddddddd-0000-4000-8000-0000000000a2",
  [POSTED_USD_MERCY]: "dddddddd-0000-4000-8000-0000000000a3",
};

export const POSTED_GIFTS: Row[] = [
  ...Object.entries(POSTED_DONATION_IDS).map(([id, donationId]) => ({
    id,
    tenant_id: TENANT,
    donation_id: donationId,
  })),
  {
    id: "eeeeeeee-0000-4000-8000-000000000099",
    tenant_id: OTHER_TENANT,
    donation_id: "dddddddd-0000-4000-8000-0000000000b9",
  },
];

export function givingTables(): Record<string, Row[]> {
  return {
    funds: FUNDS,
    donations: [
      LEGACY_SPLIT,
      LEGACY_MOVED,
      LEGACY_FEE,
      LEGACY_CLOSED,
      OTHER_TENANT_GIFT,
    ],
    contribution_adjustments: ADJUSTMENTS,
    posted_gift_effective_lines: POSTED_LINES,
    posted_gifts: POSTED_GIFTS,
    staged_gifts: STAGED_GIFTS,
    staged_gift_allocations: STAGED_ALLOCATIONS,
    donors: [],
  };
}
