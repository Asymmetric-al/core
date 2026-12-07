export const PORTAL_DONOR = "00000000-0000-4000-8000-000000000001";
export const receiptFixtureId = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export type Row = Record<string, unknown>;

export function fakeAdmin(input: {
  donations: Row[];
  postedLines: Row[];
  tables: Record<string, Row[]>;
}) {
  const reads: Array<{
    table: string;
    filters: Record<string, unknown>;
    lists: Record<string, unknown[]>;
  }> = [];
  const client = {
    rpc: (fn: string, args: Record<string, unknown>) => {
      if (fn === "posted_gift_effective_lines_for_tenant") {
        return {
          range: (from: number, to: number) =>
            Promise.resolve({
              data: input.postedLines
                .filter(
                  (r) =>
                    r.tenant_id === args.p_tenant_id &&
                    (!args.p_donor_id || r.donor_id === args.p_donor_id),
                )
                .slice(from, to + 1),
              error: null,
            }),
        };
      }
      return Promise.resolve({
        data:
          fn === "donor_portal_lifetime" || fn === "donor_portal_login_lifetime"
            ? [{ given_cents: 0, gift_count: 0 }]
            : [],
        error: null,
      });
    },
    from(table: string) {
      const filters: Record<string, unknown> = {};
      const lists: Record<string, unknown[]> = {};
      reads.push({ table, filters, lists });
      let span: [number, number] | null = null;
      const identities: Record<string, Row[]> = {
        profiles: [
          { id: "p-1", display_name: "Dana", user_id: "u-1" },
          { id: "p-2", user_id: "u-2" },
        ],
        account_links: [
          { tenant_id: "t-1", user_id: "u-1", party_id: "party-1" },
          { tenant_id: "t-2", user_id: "u-1", party_id: "party-2" },
          { tenant_id: "t-1", user_id: "u-2", party_id: "party-3" },
        ],
        donors: [
          { id: PORTAL_DONOR, tenant_id: "t-1", party_id: "party-1" },
          { id: receiptFixtureId(2), tenant_id: "t-2", party_id: "party-2" },
          { id: receiptFixtureId(3), tenant_id: "t-1", party_id: "party-3" },
        ],
      };
      let rows: Row[] | null = input.tables[table] ?? identities[table] ?? null;
      const answer = () => {
        if (table === "profiles" || table === "account_links")
          return { data: rows?.[0] ?? null, error: null };
        if (table === "donations")
          return { data: input.donations, error: null };
        return {
          data: span && rows ? rows.slice(span[0], span[1] + 1) : rows,
          error: null,
        };
      };
      const query: Row = {
        select: () => query,
        eq: (column: string, value: unknown) => {
          filters[column] = value;
          rows = rows?.filter((entry) => entry[column] === value) ?? null;
          return query;
        },
        in: (column: string, values: unknown[]) => {
          lists[column] = values;
          rows =
            rows?.filter((entry) => values.includes(entry[column])) ?? null;
          return query;
        },
        or: () => query,
        order: () => query,
        range: (from: number, to: number) => {
          span = [from, to];
          return query;
        },
        limit: () => query,
        single: () => Promise.resolve(answer()),
        maybeSingle: () => Promise.resolve(answer()),
        then: (ok: (value: unknown) => unknown) =>
          Promise.resolve(answer()).then(ok),
      };
      return query;
    },
  };
  return { client: client as never, reads };
}

const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

export function fileStateCases(): Record<string, Row | null> {
  return {
    live: {
      status: "rendering",
      pending_reason: null,
      claimed_at: minutesAgo(2),
    },
    lapsed: {
      status: "rendering",
      pending_reason: null,
      claimed_at: minutesAgo(11),
    },
    unclaimed: { status: "rendering", pending_reason: null, claimed_at: null },
    waiting: {
      status: "pending",
      pending_reason: "awaiting_render",
      claimed_at: null,
    },
    held: {
      status: "pending",
      pending_reason: "renderer_not_configured",
      claimed_at: null,
    },
    failed: {
      status: "pending",
      pending_reason: "render_failed",
      claimed_at: null,
    },
    unknown: {
      status: "pending",
      pending_reason: "template_unknown",
      claimed_at: null,
    },
    norow: null,
    ready: { status: "ready", pending_reason: null, claimed_at: null },
  };
}

export const EXPECTED_FILE_STATES = {
  [receiptFixtureId(100)]: { state: "pending" },
  [receiptFixtureId(108)]: {
    state: "ready",
    url: `/api/donor/receipt-files/${receiptFixtureId(108)}`,
  },
};

export function portalWithFiles(cases: Record<string, Row | null>) {
  const names = Object.keys(cases);
  return fakeAdmin({
    donations: [],
    postedLines: names.map((_name, index) => ({
      tenant_id: "t-1",
      donor_id: PORTAL_DONOR,
      donation_id: null,
      posted_gift_id: receiptFixtureId(100 + index),
      legal_entity_id: "entity-1",
      fund_id: null,
      missionary_id: null,
      gift_date: "2026-03-01",
      currency: "usd",
      effective_amount_cents: 1000,
      recorded_outside_asym: false,
      is_anonymous: false,
      posted_at: "2026-03-01T00:00:00Z",
    })),
    tables: {
      gift_receipt_facts: names.map((_name, index) => ({
        id: receiptFixtureId(200 + index),
        tenant_id: "t-1",
        posted_gift_id: receiptFixtureId(100 + index),
        facts_version: 1,
        donor_id: PORTAL_DONOR,
      })),
      gift_receipt_files: names.flatMap((name, index) => {
        const file = cases[name];
        return file
          ? [
              {
                tenant_id: "t-1",
                facts_id: receiptFixtureId(200 + index),
                template_version: 1,
                receipt_file_reissue_pending: false,
                ...file,
              },
            ]
          : [];
      }),
    },
  });
}

export function fileStatesOf(snapshot: {
  donations: ReadonlyArray<{ id: string; receiptFile?: unknown }>;
}) {
  return Object.fromEntries(
    snapshot.donations
      .filter((donation) => donation.receiptFile !== undefined)
      .map((donation) => [donation.id, donation.receiptFile]),
  );
}
