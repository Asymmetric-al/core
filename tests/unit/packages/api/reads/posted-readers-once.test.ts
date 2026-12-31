import { readFileSync } from "node:fs";
import { staffGiverRows } from "../../../../../packages/api/tests/fixtures/staff-giver-readers";
import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { staffGiftReaderRows } from "../../../../../packages/api/tests/fixtures/staff-gift-readers";
import { defined } from "../../../../../packages/api/tests/fixtures/defined";
import { standardWorker } from "../../../../../packages/api/tests/fixtures/worker-names";
import { isObject, isString } from "../../../helpers/workflow-values";
import { z } from "zod";
import type { Json } from "@asym/database/types";
import { SupabaseQuery } from "../../../../../packages/api/tests/fixtures/supabase-query";
import { AuthClient, SupabaseClient } from "@supabase/supabase-js";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { getAdminCrmDonorDetail } from "../../../../../packages/api/src/admin/crm/detail/service";
import { staffAssignment } from "../../../../../packages/api/tests/fixtures/staff-person-communications";
import { buildAdminCrmReport } from "../../../../../packages/api/src/admin/crm/reports/service";
import { getDonorPortalSnapshot } from "../../../../../packages/api/src/donor-portal/service";
import { readMissionaryGiftHistory } from "../../../../../packages/api/src/missionaries/metrics";
import { getMissionaryDonorRows } from "../../../../../packages/api/src/missionary-portal/donors";
import { getMissionaryPortalSnapshot } from "../../../../../packages/api/src/missionary-portal/service";
import { getDashboardStats } from "../../../../../packages/api/src/reads/dashboard-stats";
import { loadPostedEffectiveLinesForTenant } from "../../../../../packages/api/src/shared/line-based-gifts";
import {
  expectedFieldPolicyRows,
  loadManifest,
} from "../../../../../scripts/verify/field-policy-census.mjs";
import { crmPersonRecordDocument } from "../admin/crm-person-record-document";
import { staffReportAnswer } from "../admin/staff-report-document";
import type { Row as PortalRow } from "../donor-portal/portal-admin-fake";
import { fixtureGiftPage } from "../donor-portal/portal-admin-fake";
import { recentGiftRows } from "../../../../../packages/api/tests/fixtures/home-gifts";
import { NO_MONTHLY_SUPPORT } from "../../../../../packages/api/tests/fixtures/monthly-support";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "dashboard-fixture");
});

afterAll(() => vi.unstubAllEnvs());

const handlers: ReturnType<typeof vi.fn<typeof fetch>>[] = [];

const unexpected = vi.fn<typeof fetch>(async () => {
  throw new Error("Readers must use their caller's client");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();

  for (const handler of handlers.splice(0)) {
    for (const result of handler.mock.settledResults) {
      if (result.type !== "fulfilled") {
        throw result.value instanceof Error
          ? result.value
          : new Error("Unexpected reader request", { cause: result.value });
      }
    }
  }

  if (unexpected.mock.calls.length !== 0) {
    throw new Error("Unexpected network request");
  }
});

const MANIFEST_FIELD_POLICIES = z
  .array(z.record(z.string(), z.json()))
  .parse(expectedFieldPolicyRows(loadManifest()));

type Row = Record<string, Json | undefined>;

const text = z.coerce.string();

function jsonAt(row: PortalRow, column: string): Json | undefined {
  const [head = "", ...path] = column.split(/->>?/);
  let value = row[head];

  for (const key of path) {
    value = isObject(value)
      ? Object.entries(value).find(([field]) => field === key)?.[1]
      : undefined;
  }

  return value;
}

function containsAll(haystack: unknown, needle: unknown): boolean {
  if (Array.isArray(needle)) {
    return (
      Array.isArray(haystack) &&
      needle.every((want) => haystack.some((have) => containsAll(have, want)))
    );
  }

  if (isObject(needle)) {
    return (
      isObject(haystack) &&
      Object.entries(needle).every(([key, want]) =>
        containsAll(
          Object.entries(haystack).find(([field]) => field === key)?.[1],
          want,
        ),
      )
    );
  }

  return haystack === needle;
}

class FakeQuery extends SupabaseQuery<{
  data: PortalRow[];
  count: number;
  error: null;
}> {
  private readonly filters: ((row: PortalRow) => boolean)[] = [];
  private readonly orders: { column: string; ascending: boolean }[] = [];
  private limitCount: number | null = null;
  private rangeWindow: { from: number; to: number } | null = null;
  private headOnly = false;

  private readonly rows: PortalRow[];

  constructor(rows: PortalRow[]) {
    super();
    this.rows = rows;
  }

  select(_columns?: string, options?: { count?: string; head?: boolean }) {
    this.headOnly = Boolean(options?.head);

    return this;
  }

  eq(column: string, value: unknown) {
    this.filters.push((row) => jsonAt(row, column) === value);

    return this;
  }

  contains(column: string, value: unknown) {
    const needle: unknown = isString(value) ? JSON.parse(value) : value;

    this.filters.push((row) => containsAll(jsonAt(row, column), needle));

    return this;
  }

  neq(column: string, value: unknown) {
    this.filters.push((row) => row[column] !== value);

    return this;
  }

  is(column: string, value: unknown) {
    this.filters.push((row) => (row[column] ?? null) === value);

    return this;
  }

  not(column: string, op: string, value: unknown) {
    if (op === "is" && value === null) {
      this.filters.push(
        (row) => row[column] !== null && row[column] !== undefined,
      );
    }

    return this;
  }

  in(column: string, values: unknown[]) {
    this.filters.push((row) => values.includes(row[column]));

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

  gt(column: string, value: string) {
    this.filters.push((row) => text.parse(row[column] ?? "") > value);

    return this;
  }

  donorMatch(donorId: string) {
    this.filters.push(
      (row) =>
        row.existing_donor_id === donorId || row.incoming_donor_id === donorId,
    );

    return this;
  }

  giftDateFrom(date: string, createdAt: string) {
    this.filters.push((row) =>
      row.gift_date === null || row.gift_date === undefined
        ? text.parse(row.created_at) >= createdAt
        : text.parse(row.gift_date) >= date,
    );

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

  private matched() {
    let result = this.rows.filter((row) =>
      this.filters.every((filter) => filter(row)),
    );

    if (this.orders.length > 0) {
      result = [...result].sort((left, right) => {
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

    return result;
  }

  private resolved() {
    const all = this.matched();
    let sliced = all;

    if (this.rangeWindow) {
      sliced = sliced.slice(this.rangeWindow.from, this.rangeWindow.to + 1);
    }

    if (this.limitCount !== null) {
      sliced = sliced.slice(0, this.limitCount);
    }

    return {
      data: this.headOnly ? [] : sliced,
      count: all.length,
      error: null,
    };
  }

  single() {
    const [first] = this.resolved().data;

    return Promise.resolve(
      first
        ? { data: first, error: null }
        : { data: null, error: { code: "PGRST116", message: "not found" } },
    );
  }

  maybeSingle() {
    return Promise.resolve({
      data: this.resolved().data[0] ?? null,
      error: null,
    });
  }

  protected result() {
    return Promise.resolve(this.resolved());
  }
}

const readerArgs = z.looseObject({
  p_after: z.string().nullish(),
  p_limit: z.number().optional(),
  p_tenant_id: z.string().nullish(),
  p_donor_id: z.string().nullish(),
  p_fund_id: z.string().nullish(),
  p_missionary_id: z.string().nullish(),
  p_date_from: z.string().nullish(),
  p_date_to: z.string().nullish(),
  p_posted_gift_ids: z.array(z.string()).nullish(),
  p_ids: z.array(z.string()).nullish(),
  p_donation_ids: z.array(z.string()).nullish(),
});

type ReaderArgs = z.infer<typeof readerArgs>;

function readFilters(query: FakeQuery, params: URLSearchParams) {
  const start = z.coerce
    .number()
    .int()
    .parse(params.get("offset") ?? 0);

  const limit = params.get("limit");

  if (limit !== null) {
    query.range(start, start + z.coerce.number().int().parse(limit) - 1);
  }

  for (const [name, term] of params) {
    if (["select", "limit", "offset"].includes(name)) {
      continue;
    }

    if (name === "order") {
      for (const part of term.split(",")) {
        const [key, dir] = part.split(".");
        query.order(defined(key), { ascending: dir !== "desc" });
      }
    } else if (name === "or") {
      const donor =
        /^\(existing_donor_id\.eq\.([^,]+),incoming_donor_id\.eq\.\1\)$/.exec(
          term,
        );

      if (donor) {
        query.donorMatch(defined(donor[1]));
        continue;
      }

      const period =
        /^\(gift_date\.gte\.([^,]+),and\(gift_date\.is\.null,created_at\.gte\.([^()]+)\)\)$/.exec(
          term,
        );

      if (!period) {
        throw new Error(`Unexpected date scope ${term}`);
      }

      query.giftDateFrom(defined(period[1]), defined(period[2]));
    } else if (term.startsWith("eq.")) {
      const value = term.slice(3);
      query.eq(
        name,
        value === "true" || value === "false" ? value === "true" : value,
      );
    } else if (term.startsWith("neq.")) {
      query.neq(name, term.slice(4));
    } else if (term.startsWith("in.(")) {
      query.in(name, term.slice(4, -1).split(","));
    } else if (term === "is.null") {
      query.is(name, null);
    } else if (term === "not.is.null") {
      query.not(name, "is", null);
    } else if (term.startsWith("gte.")) {
      query.gte(name, term.slice(4));
    } else if (term.startsWith("lte.")) {
      query.lte(name, term.slice(4));
    } else if (term.startsWith("gt.")) {
      query.gt(name, term.slice(3));
    } else if (term.startsWith("cs.")) {
      query.contains(name, term.slice(3));
    } else {
      throw new Error(`Unexpected reader filter ${name}=${term}`);
    }
  }
}

type RowReader = (args: ReaderArgs) => Row[];

type ReaderHandlers = Record<
  string,
  (args: ReaderArgs) => Row[] | number | null
> & {
  missionary_workspace_activities?: RowReader;
  posted_gift_effective_lines_for_tenant?: RowReader;
  line_based_gift_lines?: RowReader;
  donor_portal_login_lifetime?: RowReader;
};

function isReaderPrototype(
  prototype: unknown,
  client: SupabaseClient,
): prototype is Pick<typeof client, "from" | "rpc"> {
  return (
    isObject(prototype) &&
    "from" in prototype &&
    prototype.from === client.from &&
    "rpc" in prototype &&
    prototype.rpc === client.rpc
  );
}

function createFakeClient(
  tables: Record<string, Row[]>,
  rpcHandlers: ReaderHandlers = {},
) {
  const rpcCalls: { fn: string; args: ReaderArgs }[] = [];

  const client = {
    rpc(fn: string, args: ReaderArgs = {}) {
      rpcCalls.push({ fn, args });

      if (
        fn === "missionary_own_workspace_record" ||
        fn === "missionary_workspace_record"
      ) {
        return new FakeQuery(tables.missionaries ?? []).eq("tenant_id", TENANT);
      }

      if (fn === "missionary_supporters") {
        return new FakeQuery(tables.donors ?? []).eq("tenant_id", TENANT);
      }

      if (fn === "missionary_own_pledge_rows") {
        return new FakeQuery(tables.donor_pledges ?? []);
      }

      if (fn === "donor_own_record") {
        return new FakeQuery(tables.donors ?? []).in(
          "party_id",
          (tables.account_links ?? []).map((link) => link.party_id),
        );
      }

      if (fn === "missionary_own_legacy_gifts") {
        return new FakeQuery(tables.donations ?? [])
          .eq("tenant_id", TENANT)
          .eq("missionary_id", WORKER_1)
          .neq("intake_format", "line_based");
      }

      if (fn === "missionary_task_page") {
        return Promise.resolve({
          data: { tasks: [], next: null },
          error: null,
        });
      }

      if (fn === "missionary_supporter_monthly") {
        return Promise.resolve({ data: NO_MONTHLY_SUPPORT, error: null });
      }

      if (fn === "missionary_own_donor_activities") {
        const rows = rpcHandlers.missionary_workspace_activities?.(args) ?? [];

        return new FakeQuery(rows);
      }

      if (/_partners_with_gifts$|_removed_update_readers$/.test(fn)) {
        return new FakeQuery([]);
      }

      if (
        fn === "missionary_posted_gift_history" ||
        fn === "missionary_supporter_recent_gifts"
      ) {
        const rows =
          rpcHandlers.posted_gift_effective_lines_for_tenant?.({
            ...args,
            p_tenant_id: TENANT,
            p_missionary_id: WORKER_1,
          }) ?? [];

        return new FakeQuery(
          fn === "missionary_supporter_recent_gifts"
            ? recentGiftRows(rows)
            : rows,
        );
      }

      if (fn === "missionary_supporter_names") {
        return new FakeQuery(tables.donors ?? [])
          .eq("tenant_id", TENANT)
          .in("id", z.array(z.string()).parse(args.p_donor_ids));
      }

      if (fn === "donor_own_gift_page" || fn === "donor_portal_gift_page") {
        const lines = rpcHandlers.line_based_gift_lines?.(args) ?? [];

        const tenantFilter = args.p_tenant_id ?? TENANT;
        const donorFilter = args.p_donor_id ?? DONOR;

        const donations = (tables.donations ?? [])
          .filter(
            (d) => d.tenant_id === tenantFilter && d.donor_id === donorFilter,
          )
          .map((d) => ({
            ...d,
            lines: lines.filter((l) => l.donation_id === d.id),
            staged_gift: tables.staged_gifts?.find(
              (g) => g.donation_id === d.id,
            ),
          }));

        const posted =
          rpcHandlers.posted_gift_effective_lines_for_tenant?.({
            ...args,
            p_tenant_id: tenantFilter,
            p_donor_id: donorFilter,
          }) ?? [];

        return new FakeQuery(
          fixtureGiftPage(donations, posted, {
            p_after: args.p_after ?? undefined,
            p_limit: args.p_limit,
          }),
        );
      }

      if (fn === "donor_own_lifetime") {
        const payload = rpcHandlers.donor_portal_login_lifetime?.(args) ?? [
          { given_cents: 0, gift_count: 0 },
        ];

        return new FakeQuery(payload);
      }

      if (fn === "donor_own_refund_entry_count") {
        return Promise.resolve({ data: 0, error: null });
      }

      if (fn === "donor_own_pledges") {
        return Promise.resolve({ data: [], error: null });
      }

      if (fn === "donor_own_news_opt_out") {
        return Promise.resolve({ data: false, error: null });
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
        return Promise.resolve({ data: [], error: null });
      }

      const gifts = staffGiftReaderRows(fn, args, tables, TENANT);

      if (gifts) {
        return new FakeQuery(gifts);
      }

      const handler = rpcHandlers[fn];

      const givers = handler ? undefined : staffGiverRows(fn, tables, args);

      if (givers) {
        return new FakeQuery(givers);
      }

      if (!handler) {
        throw new Error(`Unregistered RPC ${fn}`);
      }

      const payload = handler(args);

      if (Array.isArray(payload)) {
        return new FakeQuery(payload);
      }

      return Promise.resolve({ data: payload, error: null });
    },
    from(table: string) {
      if (table === "field_policies" && !tables.field_policies) {
        return new FakeQuery(MANIFEST_FIELD_POLICIES);
      }

      const rows =
        tables[table] ??
        ([
          "contribution_adjustments",
          "contribution_approval_policies",
          "posted_gifts",
          "contribution_corrections",
          "contribution_correction_requests",
          "staged_gift_allocations",
          "gift_disputes",
        ].includes(table)
          ? []
          : undefined);

      if (!rows) {
        throw new Error(`Unregistered table ${table}`);
      }

      return new FakeQuery(rows);
    },
  };

  const read: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const match = /^\/rest\/v1\/(rpc\/)?([a-z_0-9]+)$/.exec(url.pathname);
    const name = match?.[2];

    if (
      !name ||
      url.origin !== FAKE_SUPABASE_URL ||
      (match?.[1]
        ? request.method !== "POST"
        : !["GET", "HEAD"].includes(request.method))
    ) {
      throw new Error("Unexpected reader destination");
    }

    if (name === "staff_giving_report_snapshot") {
      return staffReportAnswer(tables, await request.json());
    }

    if (name === "crm_duplicate_pairs") {
      return Response.json([]);
    }

    if (
      name === "missionaries" &&
      url.searchParams.get("select") === "id,party_id"
    ) {
      return Response.json([{ id: WORKER_1, party_id: WORKER_1 }]);
    }

    if (name === "crm_party_rows") {
      if (url.searchParams.get("party_id")?.startsWith("in.")) {
        return Response.json([
          {
            worker_id: WORKER_1,
            display_name: "Mina",
            lifecycle_status: "active",
          },
        ]);
      }

      return Response.json([
        {
          tenant_id: TENANT,
          party_id: "party-1",
          donor_id: DONOR,
          display_name: "Ada",
          party_kind: "person",
          lifecycle_status: "active",
          has_login: false,
          org_type: null,
          email: null,
          phone: null,
          location: null,
          tags: [],
        },
      ]);
    }

    if (name === "staff_crm_person_record") {
      return Response.json(
        crmPersonRecordDocument(tables, await request.json()),
      );
    }

    const query = match?.[1]
      ? client.rpc(name, readerArgs.parse(await request.json()))
      : client.from(name);

    if (!(query instanceof FakeQuery)) {
      return Response.json((await query).data);
    }

    readFilters(query, url.searchParams);

    if (request.headers.get("accept") === "application/vnd.pgrst.object+json") {
      const { data, error } = await query.single();

      return Response.json(error ?? data, {
        status: error === null ? 200 : 406,
      });
    }

    const { data, count } = await query;
    const headers = { "content-range": `0-${data.length - 1}/${count}` };

    if (request.method === "HEAD") {
      return new Response(null, { headers });
    }

    return Response.json(data, { headers });
  };

  const transport = vi.fn<typeof fetch>(read);
  handlers.push(transport);

  return { client: createFakeSupabaseClient(transport), rpcCalls };
}

const TENANT = "tenant-1";
const DONOR = "donor-1";
const FUND_A = "fund-a";
const FUND_B = "fund-b";
const WORKER_1 = "missionary-1";
const WORKER_2 = "missionary-2";

const POSTED_LINES_TENANT = [
  {
    tenant_id: TENANT,
    posted_gift_id: "pg-1",
    donation_id: "don-posted",
    fund_id: FUND_A,
    missionary_id: null,
    legal_entity_id: "le-1",
    donor_id: DONOR,
    is_anonymous: false,
    gift_date: "2026-11-10",
    currency: "usd",
    effective_amount_cents: 6000,
    recorded_outside_asym: false,
    posted_at: "2026-11-10T12:00:00.000Z",
  },
  {
    tenant_id: TENANT,
    posted_gift_id: "pg-1",
    donation_id: "don-posted",
    fund_id: null,
    missionary_id: WORKER_1,
    legal_entity_id: "le-1",
    donor_id: DONOR,
    is_anonymous: false,
    gift_date: "2026-11-10",
    currency: "usd",
    effective_amount_cents: 4000,
    recorded_outside_asym: false,
    posted_at: "2026-11-10T12:00:00.000Z",
  },
  {
    tenant_id: TENANT,
    posted_gift_id: "pg-import",
    donation_id: null,
    fund_id: FUND_B,
    missionary_id: null,
    legal_entity_id: "le-1",
    donor_id: DONOR,
    is_anonymous: false,
    gift_date: "2026-11-12",
    currency: "usd",
    effective_amount_cents: 7500,
    recorded_outside_asym: true,
    posted_at: "2026-11-12T12:00:00.000Z",
  },
  {
    tenant_id: TENANT,
    posted_gift_id: "pg-anon",
    donation_id: "don-anon",
    fund_id: null,
    missionary_id: WORKER_1,
    legal_entity_id: "le-1",
    donor_id: DONOR,
    is_anonymous: true,
    gift_date: "2026-11-14",
    currency: "usd",
    effective_amount_cents: 3000,
    recorded_outside_asym: false,
    posted_at: "2026-11-14T12:00:00.000Z",
  },
  {
    tenant_id: TENANT,
    posted_gift_id: "pg-refunded",
    donation_id: "don-refunded",
    fund_id: FUND_A,
    missionary_id: null,
    legal_entity_id: "le-1",
    donor_id: DONOR,
    is_anonymous: false,
    gift_date: "2026-11-15",
    currency: "usd",
    effective_amount_cents: 0,
    recorded_outside_asym: false,
    posted_at: "2026-11-15T12:00:00.000Z",
  },
];

const MIXED_DONATIONS: Row[] = [
  {
    id: "don-legacy",
    tenant_id: TENANT,
    donor_id: DONOR,
    fund_id: FUND_A,
    missionary_id: WORKER_1,
    amount: 2500,
    refund_amount: 0,
    currency: "usd",
    status: "completed",
    intake_format: "legacy_header",
    donation_type: "one_time",
    payment_method: "card",
    is_recurring: false,
    recurring_interval: null,
    gift_date: "2026-11-05",
    created_at: "2026-11-05T10:00:00.000Z",
    updated_at: "2026-11-05T10:00:00.000Z",
    completed_at: null,
    processed_at: null,
    pledge_id: null,
    refunded_at: null,
    stripe_payment_intent_id: null,
    stripe_charge_id: null,
    fund: { id: FUND_A, name: "General Fund" },
    missionary: null,
  },
  {
    id: "don-in-review",
    tenant_id: TENANT,
    donor_id: DONOR,
    fund_id: FUND_A,
    missionary_id: WORKER_1,
    amount: 9300,
    refund_amount: 0,
    currency: "usd",
    status: "completed",
    intake_format: "line_based",
    donation_type: "one_time",
    payment_method: "card",
    is_recurring: false,
    recurring_interval: null,
    gift_date: "2026-11-08",
    created_at: "2026-11-08T10:00:00.000Z",
    updated_at: "2026-11-08T10:00:00.000Z",
    completed_at: null,
    processed_at: null,
    pledge_id: null,
    refunded_at: null,
    stripe_payment_intent_id: null,
    stripe_charge_id: null,
    fund: null,
    missionary: null,
  },
  {
    id: "don-posted",
    tenant_id: TENANT,
    donor_id: DONOR,
    fund_id: null,
    missionary_id: WORKER_1,
    amount: 10_300,
    refund_amount: 0,
    currency: "usd",
    status: "completed",
    intake_format: "line_based",
    donation_type: "one_time",
    payment_method: "card",
    is_recurring: false,
    recurring_interval: null,
    gift_date: "2026-11-10",
    created_at: "2026-11-10T10:00:00.000Z",
    updated_at: "2026-11-10T10:00:00.000Z",
    completed_at: null,
    processed_at: null,
    pledge_id: null,
    refunded_at: null,
    stripe_payment_intent_id: null,
    stripe_charge_id: null,
    fund: null,
    missionary: null,
  },
];

const HOME_COUNTS = {
  crm_record_count: 1,
  missionary_count: 1,
  active_fund_count: 1,
} satisfies Row;

const KEPT_MONTHS_NOT_READY = {
  ready: false,
  month_start: null,
  currency: null,
  designated_cents: null,
  fee_cover_cents: null,
  designated_gift_count: null,
} satisfies Row;

const KEPT_NOVEMBER_FROM_POSTED_LINES = {
  ready: true,
  month_start: "2026-11-01",
  currency: "usd",
  designated_cents: 20_500,
  fee_cover_cents: 0,
  designated_gift_count: 3,
} satisfies Row;

const POSTED_GIFT_HEADERS: Row[] = [
  {
    id: "pg-1",
    tenant_id: TENANT,
    donor_id: DONOR,
    donation_id: "don-posted",
    amount: 10_300,
    fee_cover_amount_cents: 300,
    posted_at: "2026-11-10T12:00:00.000Z",
  },
  {
    id: "pg-import",
    tenant_id: TENANT,
    donor_id: DONOR,
    donation_id: null,
    amount: 7500,
    fee_cover_amount_cents: 0,
    posted_at: "2026-11-12T12:00:00.000Z",
  },
  {
    id: "pg-anon",
    tenant_id: TENANT,
    donor_id: DONOR,
    donation_id: "don-anon",
    amount: 3000,
    fee_cover_amount_cents: 0,
    posted_at: "2026-11-14T12:00:00.000Z",
  },
  {
    id: "pg-refunded",
    tenant_id: TENANT,
    donor_id: DONOR,
    donation_id: "don-refunded",
    amount: 2000,
    fee_cover_amount_cents: 0,
    posted_at: "2026-11-15T12:00:00.000Z",
  },
];

const POSTED_INTAKE_ROWS: Row[] = [
  {
    ...MIXED_DONATIONS[2],
    id: "don-anon",
    fund_id: null,
    amount: 3000,
    gift_date: "2026-11-14",
    created_at: "2026-11-14T10:00:00.000Z",
    updated_at: "2026-11-14T10:00:00.000Z",
  },
  {
    ...MIXED_DONATIONS[2],
    id: "don-refunded",
    fund_id: FUND_A,
    missionary_id: null,
    amount: 2000,
    refund_amount: 2000,
    status: "refunded",
    gift_date: "2026-11-15",
    created_at: "2026-11-15T10:00:00.000Z",
    updated_at: "2026-11-15T10:00:00.000Z",
  },
];

function postedContributionRows(args: ReaderArgs): Row[] {
  return (args.p_donation_ids ?? []).map((donationId) => {
    const matching = POSTED_LINES_TENANT.filter(
      (line) => line.donation_id === donationId,
    );

    const lines = matching.map((line, index) => ({
      line_number: index + 1,
      fund_id: line.fund_id,
      fund_name: null,
      missionary_id: line.missionary_id,
      worker_public_name: null,
      is_fee_cover: false,
      amount: line.effective_amount_cents,
    }));

    return {
      donation_id: donationId,
      correction_state: "none",
      line_count: lines.length,
      lines,
    };
  });
}

function hasFilter(value: string | null | undefined) {
  return value !== undefined && value !== null && value !== "";
}

function filterPostedLines(lines: Row[], args: ReaderArgs): Row[] {
  return lines.filter((line) => {
    if (hasFilter(args.p_tenant_id) && line.tenant_id !== args.p_tenant_id) {
      return false;
    }

    if (hasFilter(args.p_donor_id) && line.donor_id !== args.p_donor_id) {
      return false;
    }

    if (hasFilter(args.p_fund_id) && line.fund_id !== args.p_fund_id) {
      return false;
    }

    if (
      hasFilter(args.p_missionary_id) &&
      line.missionary_id !== args.p_missionary_id
    ) {
      return false;
    }

    if (
      args.p_date_from !== undefined &&
      args.p_date_from !== null &&
      args.p_date_from !== "" &&
      text.parse(line.gift_date) < args.p_date_from
    ) {
      return false;
    }

    if (
      args.p_date_to !== undefined &&
      args.p_date_to !== null &&
      args.p_date_to !== "" &&
      text.parse(line.gift_date) > args.p_date_to
    ) {
      return false;
    }

    return true;
  });
}

describe("AL-2681 WP8b PR 2b never line 6: every surface reader counts posted gifts once and never counts unposted line-based gifts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", unexpected);
  });

  it("donor portal snapshot counts posted gifts once at effective non-fee-cover cents, includes imported posted gifts, and excludes in-review line-based gifts from totals", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-20T12:00:00.000Z"));

    const { client } = createFakeClient(
      {
        profiles: [{ id: "prof-1", user_id: "user-1", display_name: "Ada" }],
        account_links: [
          { tenant_id: TENANT, user_id: "user-1", party_id: "party-1" },
        ],
        donors: [
          { id: DONOR, tenant_id: TENANT, party_id: "party-1", name: "Ada" },
        ],
        donations: MIXED_DONATIONS,
        staged_gifts: [
          {
            tenant_id: TENANT,
            donation_id: "don-in-review",
            status: "needs_review",
          },
          { tenant_id: TENANT, donation_id: "don-posted", status: "posted" },
        ],
        funds: [
          { id: FUND_A, tenant_id: TENANT, name: "General Fund" },
          { id: FUND_B, tenant_id: TENANT, name: "Building Fund" },
        ],
        donor_pledges: [],
        donor_feed_preferences: [],
      },
      {
        actor_gifts_without_donor: () => [],
        donor_portal_login_lifetime: () => [
          { given_cents: 23_000, gift_count: 4 },
        ],
        line_based_gift_lines: () => [
          {
            donation_id: "don-in-review",
            line_number: 1,
            fund_id: FUND_A,
            fund_name: "General Fund",
            missionary_id: null,
            worker_public_name: null,
            is_fee_cover: false,
            amount: 9000,
          },
          {
            donation_id: "don-posted",
            line_number: 1,
            fund_id: FUND_A,
            fund_name: "General Fund",
            missionary_id: null,
            worker_public_name: null,
            is_fee_cover: false,
            amount: 6000,
          },
          {
            donation_id: "don-posted",
            line_number: 2,
            fund_id: null,
            fund_name: null,
            missionary_id: WORKER_1,
            worker_public_name: "Field Worker",
            is_fee_cover: false,
            amount: 4000,
          },
        ],
        posted_gift_effective_lines_for_tenant: (args) =>
          filterPostedLines(POSTED_LINES_TENANT, args),
      },
    );

    const snapshot = await getDonorPortalSnapshot({
      sessionClient: client,
      profileId: "prof-1",
      tenantId: TENANT,
      loginEmail: null,
    });

    const byId = new Map(snapshot.donations.map((gift) => [gift.id, gift]));
    expect(byId.get("don-in-review")?.status).toBe("Received");
    expect(byId.get("don-posted")).toMatchObject({
      status: "Paid",
      amountCents: 10_000,
    });
    expect(byId.get("pg-import")).toMatchObject({
      status: "Paid",
      amountCents: 7500,
    });
    expect(snapshot.summary.yearToDateCents).toBe(23_000);
    expect(snapshot.summary.lifetimeGivenCents).toBe(23_000);
    expect(snapshot.summary.giftCount).toBe(4);
  });

  it("missionary portal snapshot reads worker lines from posted_gift_effective_lines_for_tenant, excludes unposted line-based rows, and redacts anonymous posted gifts", async () => {
    const { client } = createFakeClient(
      {
        profiles: [{ id: "prof-w", first_name: "Jordan", last_name: "Hale" }],
        missionaries: [
          { id: WORKER_1, tenant_id: TENANT, profile_id: "prof-w" },
        ],
        donations: MIXED_DONATIONS,
        donors: [
          {
            id: DONOR,
            tenant_id: TENANT,
            ministry_assignment_id: WORKER_1,
            name: "Ada",
            status: "active",
            giving_preferences: { defaultAnonymousToRecipient: false },
            named_to_worker: true,
            donor_is_restricted_party: false,
          },
        ],
        donor_pledges: [],
        posts: [],
      },
      {
        posted_gift_effective_lines_for_tenant: (args) =>
          filterPostedLines(POSTED_LINES_TENANT, args),
      },
    );

    const snapshot = await getMissionaryPortalSnapshot({
      sessionClient: client,
      tenantId: TENANT,
      profileId: "prof-w",
      assignmentId: "asg-1",
      loginEmail: null,
    });

    expect(snapshot.support.giftCount).toBe(3);
    expect(
      snapshot.recentGifts?.map((gift) => ({
        id: gift.id,
        amountCents: gift.amountCents,
        donorId: gift.donorId,
      })),
    ).toEqual([
      { id: "pg-anon", amountCents: 3000, donorId: null },
      { id: "pg-1", amountCents: 4000, donorId: DONOR },
      { id: "don-legacy", amountCents: 2500, donorId: DONOR },
    ]);
  });

  it("missionary metrics history excludes unposted line-based donations and reads posted worker lines once via the missionary or the staff reader", async () => {
    const { client: missionaryReader } = createFakeClient(
      { donations: MIXED_DONATIONS },
      {
        posted_gift_effective_lines_for_tenant: (args) =>
          filterPostedLines(POSTED_LINES_TENANT, args),
      },
    );

    const fromMissionary = await readMissionaryGiftHistory(
      missionaryReader,
      WORKER_1,
      "2026-01-01T00:00:00.000Z",
      { tenantId: TENANT, useMissionaryReader: true },
    );

    expect(fromMissionary.error).toBeNull();
    expect(
      (fromMissionary.data ?? []).map((gift) => ({
        id: gift.id,
        amount: gift.amount,
        donor_id: gift.donor_id,
      })),
    ).toEqual([
      { id: "don-legacy", amount: 2500, donor_id: DONOR },
      { id: "pg-1", amount: 4000, donor_id: DONOR },
      { id: "pg-anon", amount: 3000, donor_id: null },
    ]);

    const { client: staffReader } = createFakeClient(
      {
        donations: MIXED_DONATIONS,
        donors: [
          { id: DONOR, tenant_id: TENANT, ministry_assignment_id: WORKER_1 },
        ],
      },
      {
        posted_gift_effective_lines_for_staff: (args) =>
          filterPostedLines(POSTED_LINES_TENANT, args),
        posted_gift_anonymity_for_staff: (args) =>
          POSTED_LINES_TENANT.flatMap((row) =>
            (args.p_posted_gift_ids ?? []).includes(row.posted_gift_id)
              ? [
                  {
                    posted_gift_id: row.posted_gift_id,
                    is_anonymous: row.is_anonymous,
                  },
                ]
              : [],
          ),
      },
    );

    const fromStaff = await readMissionaryGiftHistory(
      staffReader,
      WORKER_1,
      "2026-01-01T00:00:00.000Z",
      { tenantId: TENANT, useStaffReader: true },
    );

    expect(fromStaff.error).toBeNull();
    expect(
      (fromStaff.data ?? []).map((gift) => ({
        id: gift.id,
        donor_id: gift.donor_id,
      })),
    ).toEqual([
      { id: "don-legacy", donor_id: DONOR },
      { id: "pg-1", donor_id: DONOR },
      { id: "pg-anon", donor_id: null },
    ]);
  });

  it("K5(a): missionary metrics on a staff session looks up frozen anonymity and fails closed when a flag is missing", async () => {
    const staffLines = [
      {
        tenant_id: TENANT,
        posted_gift_id: "pg-named",
        fund_id: null,
        missionary_id: WORKER_1,
        legal_entity_id: "le-1",
        donor_id: DONOR,
        gift_date: "2026-11-10",
        currency: "usd",
        effective_amount_cents: 4000,
        recorded_outside_asym: false,
      },
      {
        tenant_id: TENANT,
        posted_gift_id: "pg-anon",
        fund_id: null,
        missionary_id: WORKER_1,
        legal_entity_id: "le-1",
        donor_id: DONOR,
        gift_date: "2026-11-12",
        currency: "usd",
        effective_amount_cents: 3000,
        recorded_outside_asym: false,
      },
      {
        tenant_id: TENANT,
        posted_gift_id: "pg-missing-flag",
        fund_id: null,
        missionary_id: WORKER_1,
        legal_entity_id: "le-1",
        donor_id: DONOR,
        gift_date: "2026-11-14",
        currency: "usd",
        effective_amount_cents: 2000,
        recorded_outside_asym: false,
      },
    ];

    const { client: staffReader, rpcCalls } = createFakeClient(
      { donations: [] },
      {
        posted_gift_effective_lines_for_staff: () => staffLines,
        posted_gift_anonymity_for_staff: (args) =>
          [
            { posted_gift_id: "pg-named", is_anonymous: false },
            { posted_gift_id: "pg-anon", is_anonymous: true },
          ].filter((row) =>
            (args.p_posted_gift_ids ?? []).includes(row.posted_gift_id),
          ),
      },
    );

    const result = await readMissionaryGiftHistory(
      staffReader,
      WORKER_1,
      "2026-01-01T00:00:00.000Z",
      { tenantId: TENANT, useStaffReader: true },
    );

    expect(result.error).toBeNull();
    expect(
      rpcCalls.some((call) => call.fn === "posted_gift_anonymity_for_staff"),
    ).toBe(true);
    expect(
      (result.data ?? []).map((gift) => ({
        id: gift.id,
        donor_id: gift.donor_id,
      })),
    ).toEqual([
      { id: "pg-named", donor_id: DONOR },
      { id: "pg-anon", donor_id: null },
      { id: "pg-missing-flag", donor_id: null },
    ]);

    const { client: tenantReader } = createFakeClient(
      {},
      {
        posted_gift_effective_lines_for_tenant: () => [
          {
            tenant_id: TENANT,
            posted_gift_id: "pg-missing-tenant-flag",
            donation_id: null,
            fund_id: null,
            missionary_id: WORKER_1,
            legal_entity_id: "le-1",
            donor_id: DONOR,
            gift_date: "2026-11-14",
            currency: "usd",
            effective_amount_cents: 1500,
            recorded_outside_asym: true,
            posted_at: "2026-11-14T00:00:00.000Z",
          },
        ],
      },
    );

    const loaded = await loadPostedEffectiveLinesForTenant(tenantReader, {
      tenantId: TENANT,
      missionaryId: WORKER_1,
    });

    expect(loaded[0]?.is_anonymous).toBe(true);
  });

  it("B3: staff missionary gift history maps created_at from posted_gifts.posted_at when present and falls back to gift_date", async () => {
    const staffLines = [
      {
        tenant_id: TENANT,
        posted_gift_id: "pg-with-ts",
        fund_id: null,
        missionary_id: WORKER_1,
        legal_entity_id: "le-1",
        donor_id: DONOR,
        gift_date: "2026-11-10",
        currency: "usd",
        effective_amount_cents: 4000,
        recorded_outside_asym: false,
      },
      {
        tenant_id: TENANT,
        posted_gift_id: "pg-no-ts",
        fund_id: null,
        missionary_id: WORKER_1,
        legal_entity_id: "le-1",
        donor_id: DONOR,
        gift_date: "2026-11-12",
        currency: "usd",
        effective_amount_cents: 3000,
        recorded_outside_asym: false,
      },
    ];

    const { client: staffReader } = createFakeClient(
      {
        donations: [],
        posted_gifts: [
          {
            id: "pg-with-ts",
            tenant_id: TENANT,
            posted_at: "2026-11-10T18:45:12.000Z",
          },
        ],
      },
      {
        posted_gift_effective_lines_for_staff: () => staffLines,
        posted_gift_anonymity_for_staff: () => [
          { posted_gift_id: "pg-with-ts", is_anonymous: false },
          { posted_gift_id: "pg-no-ts", is_anonymous: false },
        ],
      },
    );

    const result = await readMissionaryGiftHistory(
      staffReader,
      WORKER_1,
      "2026-01-01T00:00:00.000Z",
      { tenantId: TENANT, useStaffReader: true },
    );

    expect(result.error).toBeNull();
    expect(
      (result.data ?? []).map((gift) => ({
        id: gift.id,
        created_at: gift.created_at,
      })),
    ).toEqual([
      { id: "pg-with-ts", created_at: "2026-11-10T18:45:12.000Z" },
      { id: "pg-no-ts", created_at: "2026-11-12T00:00:00.000Z" },
    ]);
  });

  it("Mission Control dashboard stats counts each posted gift once alongside legacy gifts and excludes unposted line-based gifts", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-20T12:00:00.000Z"));

    try {
      const { client } = createFakeClient(
        {
          donors: [{ id: DONOR, tenant_id: TENANT }],
          missionaries: [{ id: WORKER_1, tenant_id: TENANT }],
          funds: [
            {
              id: FUND_A,
              tenant_id: TENANT,
              is_active: true,
              system_purpose: null,
            },
          ],
          donations: MIXED_DONATIONS,
          contribution_adjustments: [],
        },
        {
          posted_gift_effective_lines_for_staff: (args) =>
            filterPostedLines(POSTED_LINES_TENANT, args),
          staff_home_counts: () => [HOME_COUNTS],
          staff_giving_months: () => [KEPT_MONTHS_NOT_READY],
        },
      );

      const session = Reflect.getPrototypeOf(client);

      if (!isReaderPrototype(session, client)) {
        throw new Error("Missing reader client methods");
      }

      const sessionTables = vi.spyOn(session, "from");
      const sessionRpc = vi.spyOn(session, "rpc");
      const clients = vi.spyOn(AuthClient.prototype, "onAuthStateChange");
      const tables = vi.spyOn(SupabaseClient.prototype, "from");
      const rpc = vi.spyOn(SupabaseClient.prototype, "rpc");

      const stats = await getDashboardStats(client, TENANT);
      expect(
        readFileSync(
          new URL(
            "../../../../../packages/api/src/reads/dashboard-stats.ts",
            import.meta.url,
          ),
          "utf-8",
        ),
      ).not.toMatch(/getAdminClient|createAdminClient|supabase\/admin/);
      expect(clients).not.toHaveBeenCalled();
      expect(sessionTables).toHaveBeenCalledWith("donations");
      expect(sessionRpc).toHaveBeenCalledWith("staff_giving_months", {
        p_from_month: "2025-11-01",
        p_to_month: "2026-11-01",
      });
      expect(sessionRpc).toHaveBeenCalledWith(
        "posted_gift_effective_lines_for_staff",
        { p_date_from: "2025-11-01" },
      );
      expect(
        sessionTables.mock.contexts.every((context) => context === client),
      ).toBe(true);
      expect(
        sessionRpc.mock.contexts.every((context) => context === client),
      ).toBe(true);
      expect(tables.mock.contexts.every((context) => context === client)).toBe(
        true,
      );
      expect(rpc.mock.contexts.every((context) => context === client)).toBe(
        true,
      );
      expect(unexpected).not.toHaveBeenCalled();
      expect(stats.totalDonationsThisMonth).toBe(4);
      expect(stats.revenueThisMonthCents).toBe(23_000);
      expect(stats.givingTrend.months.at(-1)).toMatchObject({
        giftCount: 4,
        netCents: 23_000,
      });
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it("Mission Control dashboard stats adds the ready kept months to legacy gifts once and reads no posted line", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-20T12:00:00.000Z"));

    try {
      const { client, rpcCalls } = createFakeClient(
        {
          donations: MIXED_DONATIONS,
          contribution_adjustments: [],
        },
        {
          staff_home_counts: () => [HOME_COUNTS],
          staff_giving_months: () => [KEPT_NOVEMBER_FROM_POSTED_LINES],
        },
      );

      const stats = await getDashboardStats(client, TENANT);

      expect(rpcCalls).toEqual([
        { fn: "staff_home_counts", args: { p_tenant_id: TENANT } },
        {
          fn: "staff_giving_months",
          args: { p_from_month: "2025-11-01", p_to_month: "2026-11-01" },
        },
      ]);
      expect(unexpected).not.toHaveBeenCalled();
      expect(stats.totalDonationsThisMonth).toBe(4);
      expect(stats.revenueThisMonthCents).toBe(23_000);
      expect(stats.givingTrend.months.at(-1)).toMatchObject({
        giftCount: 4,
        netCents: 23_000,
      });
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it("CRM reports read staff_giving_report_snapshot, count split posted gifts once, and never count unposted line-based donations", async () => {
    const { client } = createFakeClient({
      donations: MIXED_DONATIONS,
      contribution_adjustments: [],
      posted_gift_effective_lines: POSTED_LINES_TENANT,
      donors: [{ id: DONOR, tenant_id: TENANT, name: "Ada", status: "active" }],
      funds: [
        { id: FUND_A, tenant_id: TENANT, name: "General Fund" },
        { id: FUND_B, tenant_id: TENANT, name: "Building Fund" },
      ],
      missionaries: [
        standardWorker(WORKER_1, TENANT, "Mina"),
        standardWorker(WORKER_2, TENANT, "Noah"),
      ],
    });

    const fundReport = await buildAdminCrmReport({
      sessionClient: client,
      tenantId: TENANT,
      params: {
        slice: "funds",
        filters: { dateFrom: null, dateTo: null, search: null },
      },
    });

    expect(fundReport.totals.giftCount).toBe(4);
    expect(fundReport.totals.amountCents).toBe(23_000);
    expect(fundReport.rows.find((row) => row.id === FUND_A)?.amountCents).toBe(
      8500,
    );
    expect(fundReport.rows.find((row) => row.id === FUND_B)?.amountCents).toBe(
      7500,
    );

    const donorReport = await buildAdminCrmReport({
      sessionClient: client,
      tenantId: TENANT,
      params: {
        slice: "donors",
        filters: { dateFrom: null, dateTo: null, search: null },
      },
    });

    expect(donorReport.totals.giftCount).toBe(4);
    expect(donorReport.totals.amountCents).toBe(23_000);
  });

  it("CRM donor detail support summary excludes unposted line-based gifts and sums posted lines once alongside legacy gifts", async () => {
    const { client } = createFakeClient(
      {
        donors: [
          {
            id: DONOR,
            tenant_id: TENANT,
            name: "Ada",
            party_id: "party-1",
            email: "ada@example.test",
            status: "active",
            total_given: 2500,
            last_gift_date: "2026-11-05",
            tags: [],
          },
        ],
        donations: [...MIXED_DONATIONS, ...POSTED_INTAKE_ROWS],
        posted_gifts: POSTED_GIFT_HEADERS,
        posted_gift_effective_lines: POSTED_LINES_TENANT,
        staff_posted_contribution_rows: postedContributionRows({
          p_donation_ids: ["don-posted", "don-anon", "don-refunded"],
        }),
        staged_gifts: [],
        donor_activities: [],
        donor_pledges: [],
        contribution_adjustments: [],
        funds: [
          { id: FUND_A, tenant_id: TENANT, name: "General Fund" },
          { id: FUND_B, tenant_id: TENANT, name: "Building Fund" },
        ],
        missionaries: [standardWorker(WORKER_1, TENANT, "Mina")],
      },
      {
        staff_receipt_delivery_states: () => [],
      },
    );

    const detail = await getAdminCrmDonorDetail({
      sessionClient: client,
      tenantId: TENANT,
      assignment: staffAssignment(TENANT),
      donorId: DONOR,
      isTenantAdministrator: false,
    });

    expect(detail.support.lifetimeGivingCents).toBe(23_000);
    expect(
      detail.support.byFund.find((row) => row.fundId === FUND_A)?.amountCents,
    ).toBe(8500);
    expect(
      detail.support.byFund.find((row) => row.fundId === FUND_B)?.amountCents,
    ).toBe(7500);
    expect(
      detail.support.byMissionary.find((row) => row.missionaryId === WORKER_1)
        ?.amountCents,
    ).toBe(9500);
    expect(detail.support.lastGiftAt).toBe("2026-11-14T00:00:00.000Z");
  });

  it("A8(b): CRM donor detail dates the last gift by posted gifts and ignores zero-effective lines", async () => {
    const { client } = createFakeClient({
      donors: [
        {
          id: DONOR,
          tenant_id: TENANT,
          name: "Ada",
          party_id: "party-1",
          email: "ada@example.test",
          status: "active",
          total_given: 0,
          last_gift_date: null,
          tags: [],
        },
      ],
      donations: [],
      posted_gifts: [
        {
          id: "pg-positive",
          tenant_id: TENANT,
          donor_id: DONOR,
          donation_id: null,
          amount: 4500,
          fee_cover_amount_cents: 0,
          posted_at: "2026-11-14T12:00:00.000Z",
        },
        {
          id: "pg-zero",
          tenant_id: TENANT,
          donor_id: DONOR,
          donation_id: null,
          amount: 1000,
          fee_cover_amount_cents: 0,
          posted_at: "2026-12-01T12:00:00.000Z",
        },
      ],
      posted_gift_effective_lines: [
        {
          tenant_id: TENANT,
          posted_gift_id: "pg-positive",
          fund_id: FUND_A,
          missionary_id: null,
          legal_entity_id: "le-1",
          donor_id: DONOR,
          gift_date: "2026-11-14",
          currency: "usd",
          effective_amount_cents: 4500,
          recorded_outside_asym: false,
        },
        {
          tenant_id: TENANT,
          posted_gift_id: "pg-zero",
          fund_id: FUND_A,
          missionary_id: null,
          legal_entity_id: "le-1",
          donor_id: DONOR,
          gift_date: "2026-12-01",
          currency: "usd",
          effective_amount_cents: 0,
          recorded_outside_asym: false,
        },
      ],
      staged_gifts: [],
      donor_activities: [],
      donor_pledges: [],
      contribution_adjustments: [],
      funds: [{ id: FUND_A, tenant_id: TENANT, name: "General Fund" }],
      missionaries: [],
    });

    const detail = await getAdminCrmDonorDetail({
      sessionClient: client,
      tenantId: TENANT,
      assignment: staffAssignment(TENANT),
      donorId: DONOR,
      isTenantAdministrator: false,
    });

    expect(detail.support.lastGiftAt).toBe("2026-11-14T00:00:00.000Z");
  });

  it("R4: missionary portal donorRelationships and partner rows count each named posted gift once and never attach anonymous or in-review gifts to a donor row", async () => {
    const profileId = "profile-r4-1";
    const anonDonorId = "donor-r4-anon";
    const splitPostedGiftId = "pg-r4-split";
    const anonPostedGiftId = "pg-r4-anon";

    const postedLines = [
      {
        tenant_id: TENANT,
        posted_gift_id: splitPostedGiftId,
        donation_id: "don-r4-1",
        fund_id: FUND_A,
        missionary_id: WORKER_1,
        legal_entity_id: "le-1",
        donor_id: DONOR,
        is_anonymous: false,
        gift_date: "2026-12-01",
        currency: "usd",
        effective_amount_cents: 6000,
        recorded_outside_asym: false,
        posted_at: "2026-12-01T10:00:00.000Z",
      },
      {
        tenant_id: TENANT,
        posted_gift_id: splitPostedGiftId,
        donation_id: "don-r4-1",
        fund_id: FUND_B,
        missionary_id: WORKER_1,
        legal_entity_id: "le-1",
        donor_id: DONOR,
        is_anonymous: false,
        gift_date: "2026-12-01",
        currency: "usd",
        effective_amount_cents: 4000,
        recorded_outside_asym: false,
        posted_at: "2026-12-01T10:00:00.000Z",
      },
      {
        tenant_id: TENANT,
        posted_gift_id: anonPostedGiftId,
        donation_id: "don-r4-2",
        fund_id: FUND_A,
        missionary_id: WORKER_1,
        legal_entity_id: "le-1",
        donor_id: anonDonorId,
        is_anonymous: true,
        gift_date: "2026-12-02",
        currency: "usd",
        effective_amount_cents: 5000,
        recorded_outside_asym: false,
        posted_at: "2026-12-02T10:00:00.000Z",
      },
    ];

    const donorRows = [
      {
        id: DONOR,
        tenant_id: TENANT,
        ministry_assignment_id: WORKER_1,
        name: "Ada Named",
        email: "ada@example.test",
        status: "active",
        gift_count: 1,
        last_gift_date: "2026-12-01T00:00:00+00:00",
        total_given: 2500,
        created_at: "2026-01-01T00:00:00.000Z",
        giving_preferences: { defaultAnonymousToRecipient: false },
        named_to_worker: true,
        donor_is_restricted_party: false,
      },
      {
        id: anonDonorId,
        tenant_id: TENANT,
        ministry_assignment_id: WORKER_1,
        name: "Sam Secret",
        email: "sam@example.test",
        status: "active",
        gift_count: 0,
        last_gift_date: null,
        total_given: 0,
        created_at: "2026-01-01T00:00:00.000Z",
        giving_preferences: { defaultAnonymousToRecipient: false },
        named_to_worker: true,
        donor_is_restricted_party: false,
      },
    ];

    const { client } = createFakeClient(
      {
        profiles: [
          {
            id: profileId,
            email: "mina@example.test",
            display_name: "Mina",
          },
        ],
        missionaries: [
          { id: WORKER_1, tenant_id: TENANT, profile_id: profileId },
        ],
        donations: [
          {
            id: "legacy-m-1",
            tenant_id: TENANT,
            donor_id: DONOR,
            missionary_id: WORKER_1,
            amount: 2500,
            currency: "usd",
            status: "completed",
            intake_format: "legacy_header",
            gift_date: "2026-11-05",
            created_at: "2026-11-05T00:00:00.000Z",
          },
        ],
        donors: donorRows,
        donor_pledges: [],
        posts: [],
      },
      {
        missionary_partner_kinds: () => [],
        missionary_workspace_activities: () => [],
        posted_gift_effective_lines_for_tenant: (args) =>
          filterPostedLines(postedLines, args),
      },
    );

    const snapshot = await getMissionaryPortalSnapshot({
      sessionClient: client,
      tenantId: TENANT,
      profileId,
      assignmentId: "assign-1",
      loginEmail: null,
    });

    expect(snapshot.support.giftCount).toBe(3);
    const namedRel = snapshot.donorRelationships?.find((d) => d.id === DONOR);

    const anonRel = snapshot.donorRelationships?.find(
      (d) => d.id === anonDonorId,
    );

    expect(namedRel?.giftCount).toBe(2);
    expect(namedRel?.lastGiftAt).toBe("2026-12-01");
    expect(anonRel).toBeUndefined();

    const partnerPage = await getMissionaryDonorRows({
      sessionClient: client,
      tenantId: TENANT,
      profileId,
      assignmentId: "assign-1",
    });

    const namedPartner = partnerPage.donors.find((d) => d.id === DONOR);
    const anonPartner = partnerPage.donors.find((d) => d.id === anonDonorId);
    expect(namedPartner?.last_gift_date).toBe("2026-12-01T00:00:00+00:00");
    expect(anonPartner?.last_gift_date).toBeNull();
  });

  it("R7: a gift with a covered fee shows the donor's charged amount before and after posting across history, lifetime and YTD while the missionary's total counts designated lines only", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-20T12:00:00.000Z"));

    const giftId = "don-r7-fee";
    const postedGiftId = "pg-r7-fee";
    const profileId = "prof-r7";
    const workerProfileId = "prof-r7-worker";

    const donationRow = {
      id: giftId,
      tenant_id: TENANT,
      donor_id: DONOR,
      fund_id: null,
      missionary_id: null,
      amount: 10_300,
      refund_amount: 0,
      currency: "usd",
      status: "completed",
      intake_format: "line_based",
      donation_type: "one_time",
      payment_method: "card",
      is_recurring: false,
      recurring_interval: null,
      gift_date: "2026-11-20",
      created_at: "2026-11-20T10:00:00.000Z",
      updated_at: "2026-11-20T10:00:00.000Z",
      completed_at: null,
      processed_at: null,
      pledge_id: null,
      refunded_at: null,
      stripe_payment_intent_id: null,
      stripe_charge_id: null,
      fund: null,
      missionary: null,
    };

    const giftLines: Row[] = [
      {
        donation_id: giftId,
        line_number: 1,
        fund_id: null,
        fund_name: null,
        missionary_id: WORKER_1,
        worker_public_name: "Jordan Hale",
        is_fee_cover: false,
        amount: 10_000,
      },
      {
        donation_id: giftId,
        line_number: 2,
        fund_id: "fund-fee",
        fund_name: "Fee cover",
        missionary_id: null,
        worker_public_name: null,
        is_fee_cover: true,
        amount: 300,
      },
    ];

    const { client: beforeClient } = createFakeClient(
      {
        profiles: [
          { id: profileId, user_id: "user-r7", display_name: "Ada" },
          {
            id: workerProfileId,
            first_name: "Jordan",
            last_name: "Hale",
            email: "jordan@example.test",
          },
        ],
        missionaries: [
          { id: WORKER_1, tenant_id: TENANT, profile_id: workerProfileId },
        ],
        account_links: [
          { tenant_id: TENANT, user_id: "user-r7", party_id: "party-r7" },
        ],
        donors: [
          {
            id: DONOR,
            tenant_id: TENANT,
            party_id: "party-r7",
            ministry_assignment_id: WORKER_1,
            name: "Ada",
            giving_preferences: { defaultAnonymousToRecipient: false },
            named_to_worker: true,
            donor_is_restricted_party: false,
          },
        ],
        donations: [donationRow],
        staged_gifts: [
          { tenant_id: TENANT, donation_id: giftId, status: "needs_review" },
        ],
        funds: [],
        donor_pledges: [],
        donor_feed_preferences: [],
        posts: [],
      },
      {
        actor_gifts_without_donor: () => [],
        donor_portal_login_lifetime: () => [{ given_cents: 0, gift_count: 0 }],
        line_based_gift_lines: () => giftLines,
        posted_gift_effective_lines_for_tenant: () => [],
      },
    );

    const donorBefore = await getDonorPortalSnapshot({
      sessionClient: beforeClient,
      profileId,
      tenantId: TENANT,
      loginEmail: null,
    });

    expect(donorBefore.donations).toHaveLength(1);
    expect(donorBefore.donations[0]).toMatchObject({
      id: giftId,
      status: "Received",
      amountCents: 10_300,
      amount: 103,
    });
    expect(donorBefore.summary.yearToDateCents).toBe(0);
    expect(donorBefore.summary.lifetimeGivenCents).toBe(0);

    const postedLineRow = {
      tenant_id: TENANT,
      posted_gift_id: postedGiftId,
      donation_id: giftId,
      fund_id: null,
      missionary_id: WORKER_1,
      legal_entity_id: "entity-1",
      donor_id: DONOR,
      is_anonymous: false,
      gift_date: "2026-11-20",
      currency: "usd",
      effective_amount_cents: 10_000,
      fee_cover_amount_cents: 300,
      recorded_outside_asym: false,
      posted_at: "2026-11-20T12:00:00.000Z",
    };

    const { client: afterClient } = createFakeClient(
      {
        profiles: [
          { id: profileId, user_id: "user-r7", display_name: "Ada" },
          {
            id: workerProfileId,
            first_name: "Jordan",
            last_name: "Hale",
            email: "jordan@example.test",
          },
        ],
        missionaries: [
          { id: WORKER_1, tenant_id: TENANT, profile_id: workerProfileId },
        ],
        account_links: [
          { tenant_id: TENANT, user_id: "user-r7", party_id: "party-r7" },
        ],
        donors: [
          {
            id: DONOR,
            tenant_id: TENANT,
            party_id: "party-r7",
            ministry_assignment_id: WORKER_1,
            name: "Ada",
            giving_preferences: { defaultAnonymousToRecipient: false },
            named_to_worker: true,
            donor_is_restricted_party: false,
          },
        ],
        donations: [donationRow],
        staged_gifts: [
          { tenant_id: TENANT, donation_id: giftId, status: "posted" },
        ],
        funds: [],
        donor_pledges: [],
        donor_feed_preferences: [],
        posts: [],
      },
      {
        actor_gifts_without_donor: () => [],
        donor_portal_login_lifetime: () => [
          { given_cents: 10_300, gift_count: 1 },
        ],
        line_based_gift_lines: () => giftLines,
        posted_gift_effective_lines_for_tenant: (args) =>
          filterPostedLines([postedLineRow], args),
      },
    );

    const donorAfter = await getDonorPortalSnapshot({
      sessionClient: afterClient,
      profileId,
      tenantId: TENANT,
      loginEmail: null,
    });

    expect(donorAfter.donations).toHaveLength(1);
    expect(donorAfter.donations[0]).toMatchObject({
      id: giftId,
      status: "Paid",
      amountCents: 10_300,
      amount: 103,
      refundedAmountCents: 0,
    });
    expect(donorAfter.summary.yearToDateCents).toBe(10_300);
    expect(donorAfter.summary.lifetimeGivenCents).toBe(10_300);

    const missionaryAfter = await getMissionaryPortalSnapshot({
      sessionClient: afterClient,
      profileId: workerProfileId,
      tenantId: TENANT,
      assignmentId: "assign-r7",
      loginEmail: null,
    });

    expect(missionaryAfter.recentGifts).toHaveLength(1);
    expect(missionaryAfter.recentGifts?.[0]?.amountCents).toBe(10_000);

    const metricsAfter = await readMissionaryGiftHistory(
      afterClient,
      WORKER_1,
      "2026-11-01T00:00:00.000Z",
      { tenantId: TENANT, useMissionaryReader: true },
    );

    expect(metricsAfter.error).toBeNull();
    expect((metricsAfter.data ?? []).map((row) => row.amount)).toEqual([
      10_000,
    ]);
  });
});
