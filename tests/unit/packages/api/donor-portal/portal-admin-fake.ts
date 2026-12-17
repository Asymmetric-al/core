export const PORTAL_DONOR = "00000000-0000-4000-8000-000000000001";

export const receiptFixtureId = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export type Row = Record<string, unknown>;

export function fixtureGiftPage(
  donations: Row[],
  postedLines: Row[],
  args: Row,
) {
  const rows = new Map<
    string,
    {
      gift_key: string;
      donation: Row | null;
      posted_lines: Row[];
      intakes_complete: boolean;
    }
  >();

  function row(key: string): NonNullable<ReturnType<typeof rows.get>> {
    const existing = rows.get(key);

    if (existing) {
      return existing;
    }

    const next = {
      gift_key: key,
      donation: null,
      posted_lines: [],
      intakes_complete: donations.length <= 250,
    };

    rows.set(key, next);

    return next;
  }

  for (const donation of donations.slice(0, 250)) {
    row(`i:${donation.id}`).donation = donation;
  }

  for (const line of postedLines) {
    row(
      line.donation_id ? `i:${line.donation_id}` : `p:${line.posted_gift_id}`,
    ).posted_lines.push(line);
  }

  return [...rows.values()]
    .filter((r) => r.gift_key > String(args.p_after))
    .sort((a, b) => (a.gift_key < b.gift_key ? -1 : 1))
    .slice(0, Number(args.p_limit));
}

export function fakeAdmin(input: {
  donations: Row[];
  postedLines: Row[];
  tables: Record<string, Row[]>;
}) {
  const reads: {
    table: string;
    filters: Record<string, unknown>;
    lists: Record<string, unknown[]>;
  }[] = [];

  const client = {
    rpc: (fn: string, args: Row = {}) => {
      if (fn === "donor_own_gift_page" || fn === "donor_portal_gift_page") {
        const donations = input.donations.filter(
          (r) =>
            (!r.tenant_id || r.tenant_id === "t-1") &&
            (!r.donor_id || r.donor_id === PORTAL_DONOR),
        );

        const postedLines = input.postedLines.filter(
          (r) =>
            (!r.tenant_id || r.tenant_id === "t-1") &&
            (!r.donor_id || r.donor_id === PORTAL_DONOR),
        );

        return Promise.resolve({
          data: fixtureGiftPage(donations, postedLines, args),
          error: null,
        });
      }

      if (fn === "donor_own_refund_entry_count") {
        return Promise.resolve({ data: 0, error: null });
      }

      if (fn === "donor_own_pledges") {
        return Promise.resolve({ data: [], error: null });
      }

      if (fn === "donor_own_avatar_state") {
        return Promise.resolve({
          data: [{ state: "none", asset_id: null }],
          error: null,
        });
      }

      if (
        fn === "donor_own_receipt_file_states" ||
        fn === "donor_own_receipt_file_projections"
      ) {
        const ids = (args.p_posted_gift_ids as string[] | undefined) ?? [];
        reads.push({
          table: fn,
          filters: { tenant_id: "t-1" },
          lists: { posted_gift_id: ids },
        });
        const idSet = new Set(ids);
        const latestFacts = new Map<string, Row>();

        for (const row of input.tables.gift_receipt_facts ?? []) {
          if (row.tenant_id !== "t-1") {
            continue;
          }

          const gId = String(row.posted_gift_id);

          if (!idSet.has(gId)) {
            continue;
          }

          const seen = latestFacts.get(gId);

          if (!seen || Number(row.facts_version) > Number(seen.facts_version)) {
            latestFacts.set(gId, row);
          }
        }

        const ownFacts = new Map<string, Row>();

        for (const f of latestFacts.values()) {
          if (f.donor_id === PORTAL_DONOR) {
            ownFacts.set(String(f.id), f);
          }
        }

        const latestFiles = new Map<string, Row>();

        for (const row of input.tables.gift_receipt_files ?? []) {
          if (row.tenant_id !== "t-1") {
            continue;
          }

          const fId = String(row.facts_id);

          if (!ownFacts.has(fId)) {
            continue;
          }

          const seen = latestFiles.get(fId);

          if (
            !seen ||
            Number(row.template_version) > Number(seen.template_version)
          ) {
            latestFiles.set(fId, row);
          }
        }

        const rows: Row[] = [];

        for (const [fId, f] of ownFacts) {
          const file = latestFiles.get(fId);

          if (fn === "donor_own_receipt_file_states") {
            if (!file) {
              continue;
            }

            rows.push({
              posted_gift_id: f.posted_gift_id,
              facts_id: f.id,
              facts_version: f.facts_version,
              template_version: file.template_version,
              status: file.status,
              claimed_at: file.claimed_at,
              receipt_file_reissue_pending: file.receipt_file_reissue_pending,
            });
            continue;
          }

          const reason =
            typeof file?.pending_reason === "string"
              ? file.pending_reason
              : null;

          const fileState =
            file?.receipt_file_reissue_pending === true
              ? "reissuing"
              : file?.status === "ready"
                ? "ready"
                : file?.status === "pending" &&
                    (reason === "render_failed" ||
                      reason === "template_unknown" ||
                      reason === "renderer_not_configured")
                  ? "unavailable"
                  : "pending";

          rows.push({
            posted_gift_id: f.posted_gift_id,
            file_state: fileState,
            pending_reason: fileState === "ready" ? null : reason,
            facts_id: f.id,
            facts_version: f.facts_version,
            template_version: file ? file.template_version : 1,
            file_status: file ? file.status : null,
            claimed_at: file ? (file.claimed_at ?? null) : null,
            receipt_file_reissue_pending:
              file?.receipt_file_reissue_pending === true,
          });
        }

        return Promise.resolve({ data: rows, error: null });
      }

      return Promise.resolve({
        data:
          fn === "donor_own_lifetime" ||
          fn === "donor_portal_lifetime" ||
          fn === "donor_portal_login_lifetime"
            ? [{ given_cents: 0, gift_count: 0 }]
            : [],
        error: null,
      });
    },
    from(table: string) {
      const filters: Record<string, unknown> = {};
      const lists: Record<string, unknown[]> = {};
      reads.push({ table, filters, lists });
      let exactHeadCount = false;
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

      let rows: Row[] | null = input.tables[table]
        ? [...input.tables[table]!]
        : identities[table]
          ? [...identities[table]!]
          : null;

      const answer = () => {
        if (exactHeadCount) {
          return { data: null, count: rows?.length ?? null, error: null };
        }

        if (table === "profiles" || table === "account_links") {
          return { data: rows?.[0] ?? null, error: null };
        }

        if (table === "donations") {
          return { data: input.donations, error: null };
        }

        return {
          data: span && rows ? rows.slice(span[0], span[1] + 1) : rows,
          error: null,
        };
      };

      const query: Row = {
        select: (
          _columns: string,
          options?: { count?: string; head?: boolean },
        ) => {
          exactHeadCount = options?.head === true && options.count === "exact";

          return query;
        },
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
  [receiptFixtureId(101)]: { state: "pending" },
  [receiptFixtureId(102)]: { state: "pending" },
  [receiptFixtureId(103)]: { state: "pending" },
  [receiptFixtureId(104)]: { state: "unavailable" },
  [receiptFixtureId(105)]: { state: "unavailable" },
  [receiptFixtureId(106)]: { state: "unavailable" },
  [receiptFixtureId(107)]: { state: "pending" },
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
  donations: readonly { id: string; receiptFile?: unknown }[];
}) {
  return Object.fromEntries(
    snapshot.donations
      .filter((donation) => donation.receiptFile !== undefined)
      .map((donation) => [donation.id, donation.receiptFile]),
  );
}
