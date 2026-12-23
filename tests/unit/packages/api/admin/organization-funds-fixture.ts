import { z } from "zod";
import type {
  JsonObject,
  MembershipRole,
  StaffSubrole,
} from "@asym/database/types";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { SupabaseQuery } from "../../../../../packages/api/tests/fixtures/supabase-query";
import { staffGiverRows } from "../../../../../packages/api/tests/fixtures/staff-giver-readers";
import { StrictTableQuery } from "../../../../../packages/api/tests/fixtures/strict-table-client";

type Row = JsonObject;

const scalar = z.union([z.string(), z.number(), z.boolean()]);
const numeric = z.number();

export interface Caller {
  tenantId: string;
  userId: string;
  profileId: string;
  email: string | null;
  assignmentId: string;
  role: MembershipRole;
  staffRole: StaffSubrole | null;
  isTenantAdmin: boolean;
  revision: string;
}

export const administrator: Caller = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  assignmentId: "20000000-0000-4000-8000-000000000001",
  userId: "30000000-0000-4000-8000-000000000001",
  profileId: "40000000-0000-4000-8000-000000000001",
  email: "admin@example.test",
  role: "staff",
  staffRole: "finance",
  isTenantAdmin: true,
  revision: "1",
};

export function callerHeaders(caller: Caller, token = "fixture") {
  return { authorization: `Bearer ${token}`, "x-asym-role-class": caller.role };
}

export function callerFetch(
  caller: Caller,
  handle: (url: URL, request: Request) => Promise<Response>,
  token = "fixture",
): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);

    if (request.headers.get("authorization") !== `Bearer ${token}`) {
      throw new Error("Expected the caller token");
    }

    if (url.pathname === "/auth/v1/user") {
      return Response.json({ id: caller.userId, email: caller.email });
    }

    if (
      url.pathname === "/rest/v1/profiles" &&
      url.searchParams.get("select") === "id" &&
      url.searchParams.get("user_id") === `eq.${caller.userId}`
    ) {
      return Response.json({ id: caller.profileId });
    }

    if (url.pathname === "/rest/v1/rpc/current_user_assignments") {
      return Response.json([
        {
          id: caller.assignmentId,
          user_id: caller.userId,
          tenant_id: caller.tenantId,
          role: caller.role,
          staff_role: caller.staffRole,
          is_tenant_admin: caller.isTenantAdmin,
          updated_at: caller.revision,
        },
      ]);
    }

    if (
      request.headers.get("x-asym-tenant") !== caller.tenantId ||
      request.headers.get("x-asym-assignment") !== caller.assignmentId
    ) {
      throw new Error("Missing caller scope");
    }

    return await handle(url, request);
  };
}

export function rpcFetch(
  caller: Caller,
  rpc: (name: string, args: Row) => Promise<{ data: unknown; error: unknown }>,
): typeof fetch {
  return callerFetch(caller, async (url, request) => {
    if (!url.pathname.startsWith("/rest/v1/rpc/")) {
      throw new Error(`Unexpected query ${url.pathname}`);
    }

    const args = z.record(z.string(), z.json()).parse(await request.json());

    const { data, error } = await rpc(
      url.pathname.slice("/rest/v1/rpc/".length),
      args,
    );

    return Response.json(error ?? data, { status: error === null ? 200 : 400 });
  });
}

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
    if (char === "(") {
      depth += 1;
    }

    if (char === ")") {
      depth -= 1;
    }

    if (char === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }

  if (current) {
    parts.push(current);
  }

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
  const cell = row[z.string().parse(column)];

  if (op === "is") {
    return value === "null" && (cell === null || cell === undefined);
  }

  if (cell === null || cell === undefined) {
    return false;
  }

  const text = String(scalar.parse(cell));

  if (op === "eq") {
    return text === value;
  }

  if (op === "gte") {
    return text >= value;
  }

  if (op === "lte") {
    return text <= value;
  }

  if (op === "lt") {
    return text < value;
  }

  throw new Error(`Unsupported filter term: ${term}`);
}

export class QueryBuilder extends SupabaseQuery<{ data: Row[]; error: null }> {
  private readonly filters: ((row: Row) => boolean)[] = [];
  private readonly orders: {
    column: string;
    ascending: boolean;
    nullsFirst: boolean;
  }[] = [];
  private rangeWindow: { from: number; to: number } | null = null;
  private limitCount: number | null = null;

  private readonly rows: Row[];

  constructor(rows: Row[]) {
    super();
    this.rows = rows;
  }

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
    if (values.length > 150) {
      throw new Error("Lookup exceeded 150 IDs");
    }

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

  protected result() {
    return Promise.resolve({ data: this.resolveRows(), error: null });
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

          const missingA = a === null || a === undefined;
          const missingB = b === null || b === undefined;

          if (missingA || missingB) {
            if (missingA && missingB) {
              continue;
            }

            return missingA === nullsFirst ? -1 : 1;
          }

          const leftNumber = numeric.safeParse(a);
          const rightNumber = numeric.safeParse(b);

          const compared =
            leftNumber.success && rightNumber.success
              ? leftNumber.data - rightNumber.data
              : String(scalar.parse(a)).localeCompare(String(scalar.parse(b)));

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

    if (this.limitCount !== null) {
      rows = rows.slice(0, this.limitCount);
    }

    return rows.slice(0, 1000);
  }
}

function applyReadFilters(
  query: QueryBuilder | StrictTableQuery<Row>,
  params: URLSearchParams,
) {
  const limit = params.get("limit");
  const offset = params.get("offset");

  if (limit !== null) {
    if (offset === null) {
      query.limit(Number(limit));
    } else {
      query.range(Number(offset), Number(offset) + Number(limit) - 1);
    }
  }

  for (const [key, value] of params) {
    if (["select", "limit", "offset"].includes(key)) {
      continue;
    }

    if (key === "order") {
      for (const term of value.split(",")) {
        const [column, direction, nulls] = term.split(".");
        query.order(z.string().parse(column), {
          ascending: direction !== "desc",
          nullsFirst: nulls === "nullsfirst",
        });
      }
    } else if (key === "or" && query instanceof QueryBuilder) {
      query.or(value.slice(1, -1));
    } else if (value.startsWith("eq.")) {
      const filter = value.slice(3);

      if (filter === "true" || filter === "false") {
        query.eq(key, filter === "true");
      } else {
        query.eq(key, filter);
      }
    } else if (value.startsWith("neq.")) {
      query.neq(key, value.slice(4));
    } else if (value.startsWith("in.(")) {
      query.in(key, value.slice(4, -1).split(","));
    } else if (value === "is.null") {
      query.is(key, null);
    } else {
      throw new Error(`Unexpected filter ${key}=${value}`);
    }
  }
}

export function createCallerClient(
  tables: Record<string, Row[]>,
  callerTenant: string = TENANT,
) {
  const rpcCalls: string[] = [];
  const fromCalls: string[] = [];

  const ownTenant = (rows: Row[]) =>
    rows.filter((row) => row.tenant_id === callerTenant);

  const client = createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const name = z.string().parse(pathname.split("/").at(-1));
    let table = name;

    if (name === "staff_contribution_list") {
      rpcCalls.push(name);

      const givers = staffGiverRows(
        name,
        { donations: ownTenant(tables.donations ?? []) },
        await new Request(input, init).json(),
      );

      const listed = new QueryBuilder(givers ?? []);
      applyReadFilters(listed, searchParams);

      return Response.json((await listed).data);
    }

    if (pathname.includes("/rpc/")) {
      rpcCalls.push(name);

      if (name !== "posted_gift_effective_lines_for_staff") {
        throw new Error(`Unexpected rpc ${name}`);
      }

      table = "posted_gift_effective_lines";
    } else {
      fromCalls.push(name);
    }

    const query = new QueryBuilder(ownTenant(tables[table] ?? []));
    applyReadFilters(query, searchParams);

    return Response.json((await query).data);
  });

  return Object.assign(client, { rpcCalls, fromCalls });
}

const optionalTexts = z.array(z.string()).nullish();

const contributionListArgs = z.looseObject({
  p_donation_ids: optionalTexts,
  p_statuses: optionalTexts,
  p_donation_types: optionalTexts,
  p_payment_methods: optionalTexts,
  p_sources: optionalTexts,
  p_gift_date_from: z.string().nullish(),
  p_gift_date_to: z.string().nullish(),
  p_amount_min: z.number().nullish(),
  p_amount_max: z.number().nullish(),
  p_anonymous_only: z.boolean().nullish(),
  p_search_pattern: z.string().nullish(),
  p_search_donor_ids: optionalTexts,
  p_sort: z
    .enum([
      "gift_date",
      "amount",
      "created_at",
      "status",
      "payment_method",
      "source",
    ])
    .nullish(),
  p_descending: z.boolean().nullish(),
  p_after_value: z.string().nullish(),
  p_after_id: z.string().nullish(),
  p_limit: z.number().nullish(),
});

const listedRow = z.looseObject({
  id: z.string(),
  amount: z.number().optional(),
  gift_date: z.string().nullish(),
  created_at: z.string().nullish(),
  status: z.string().nullish(),
  donation_type: z.string().nullish(),
  payment_method: z.string().nullish(),
  source: z.string().nullish(),
  stripe_payment_intent_id: z.string().nullish(),
  stripe_charge_id: z.string().nullish(),
  donor_id: z.string().nullish(),
  pledge_id: z.string().nullish(),
  is_anonymous: z.boolean().nullish(),
  giver_withheld: z.boolean().nullish(),
});

type ListedRow = z.infer<typeof listedRow>;

type SortValue = string | number | null;

function likeMatches(value: string | null | undefined, pattern: string) {
  if (value === null || value === undefined) {
    return false;
  }

  const literal = (character: string) =>
    character.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`);

  let source = "";

  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern.charAt(index);

    if (character === "\\") {
      index += 1;
      source += literal(pattern.charAt(index));
    } else if (character === "%") {
      source += "[\\s\\S]*";
    } else if (character === "_") {
      source += "[\\s\\S]";
    } else {
      source += literal(character);
    }
  }

  return new RegExp(`^${source}$`, "iu").test(value);
}

function inList(
  values: readonly string[] | null | undefined,
  value: string | null | undefined,
) {
  if (!values || values.length === 0) {
    return true;
  }

  return value !== null && value !== undefined && values.includes(value);
}

function sortValueOf(
  row: ListedRow,
  column: NonNullable<z.infer<typeof contributionListArgs>["p_sort"]>,
): SortValue {
  switch (column) {
    case "amount": {
      return row.amount ?? null;
    }

    case "created_at": {
      return row.created_at ?? null;
    }

    case "status": {
      return row.status ?? null;
    }

    case "payment_method": {
      return row.payment_method ?? null;
    }

    case "source": {
      return row.source ?? null;
    }

    case "gift_date": {
      return row.gift_date ?? null;
    }

    default: {
      return row.gift_date ?? null;
    }
  }
}

function compareSortValues(left: string | number, right: string | number) {
  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
}

function withinBounds(
  row: ListedRow,
  args: z.infer<typeof contributionListArgs>,
) {
  const amount = row.amount ?? 0;
  const giftDate = row.gift_date ?? "";

  return (
    (!args.p_gift_date_from || giftDate >= args.p_gift_date_from) &&
    (!args.p_gift_date_to || giftDate <= args.p_gift_date_to) &&
    (args.p_amount_min === null ||
      args.p_amount_min === undefined ||
      amount >= args.p_amount_min) &&
    (args.p_amount_max === null ||
      args.p_amount_max === undefined ||
      amount <= args.p_amount_max)
  );
}

function searchMatches(
  row: ListedRow,
  args: z.infer<typeof contributionListArgs>,
) {
  const pattern = args.p_search_pattern;

  if (!pattern) {
    return true;
  }

  return (
    likeMatches(row.stripe_payment_intent_id, pattern) ||
    likeMatches(row.stripe_charge_id, pattern) ||
    (row.giver_withheld !== true &&
      row.donor_id !== null &&
      row.donor_id !== undefined &&
      (args.p_search_donor_ids ?? []).includes(row.donor_id))
  );
}

export function contributionListRows(
  donations: readonly Row[],
  params: Row = {},
): Row[] {
  const args = contributionListArgs.parse(params);
  const sortColumn = args.p_sort ?? "gift_date";
  const direction = args.p_descending === false ? 1 : -1;

  const rows = donations.flatMap((source) => {
    const row = listedRow.parse(source);

    const listed =
      (!args.p_donation_ids || args.p_donation_ids.includes(row.id)) &&
      inList(args.p_statuses, row.status) &&
      inList(args.p_donation_types, row.donation_type) &&
      inList(args.p_payment_methods, row.payment_method) &&
      inList(args.p_sources, row.source) &&
      withinBounds(row, args) &&
      (args.p_anonymous_only !== true || row.is_anonymous === true) &&
      searchMatches(row, args);

    return listed ? [{ row, source }] : [];
  });

  const order = (
    left: { id: string; value: SortValue },
    right: { id: string; value: SortValue },
  ) => {
    if (left.value === null || right.value === null) {
      if (left.value !== right.value) {
        return left.value === null ? 1 : -1;
      }
    } else if (compareSortValues(left.value, right.value) !== 0) {
      return direction * compareSortValues(left.value, right.value);
    }

    return direction * compareSortValues(left.id, right.id);
  };

  const keyOf = ({ row }: { row: ListedRow }) => ({
    id: row.id,
    value: sortValueOf(row, sortColumn),
  });

  const sorted = rows.toSorted((left, right) =>
    order(keyOf(left), keyOf(right)),
  );

  const afterId = args.p_after_id;
  const afterText = args.p_after_value ?? null;

  const after = {
    id: afterId ?? "",
    value:
      sortColumn === "amount" && afterText !== null
        ? Number(afterText)
        : afterText,
  };

  const page = afterId
    ? sorted.filter((entry) => order(keyOf(entry), after) > 0)
    : sorted;

  const limited =
    args.p_limit === null || args.p_limit === undefined
      ? page
      : page.slice(0, args.p_limit);

  return limited.map(({ source: row }) => ({
    ...row,
    is_anonymous: row.is_anonymous ?? false,
    giver_withheld: row.giver_withheld ?? false,
    pledge_linked: row.pledge_linked ?? (row.pledge_id ?? null) !== null,
    intake_first_name: row.intake_first_name ?? null,
    intake_last_name: row.intake_last_name ?? null,
    intake_email: row.intake_email ?? null,
  }));
}

const GIFT_HISTORY_READERS = new Set([
  "staff_gift_command_history",
  "staff_pledge_gift_history",
]);

export function strictReadFetch(
  tables: Record<string, Row[]>,
  onSelect?: (name: string, columns: string) => void,
  rpc?: (name: string, params: Row) => Promise<Response>,
): typeof fetch {
  return async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const table = z.string().parse(pathname.split("/").at(-1));

    if (table === "staff_contribution_list" && tables.donations) {
      const params = z
        .record(z.string(), z.json())
        .parse(await new Request(input, init).json());

      const columns = z.string().parse(searchParams.get("select"));
      onSelect?.(table, columns);

      const query = new StrictTableQuery(
        table,
        contributionListRows(tables.donations, params),
      ).select(columns);

      applyReadFilters(query, searchParams);

      const single =
        new Headers(init?.headers).get("accept") ===
        "application/vnd.pgrst.object+json";

      const { error, data } = single ? await query.single() : await query;

      return Response.json(error ?? data, { status: error ? 400 : 200 });
    }

    if (GIFT_HISTORY_READERS.has(table)) {
      const history = staffGiverRows(
        table,
        tables,
        await new Request(input, init).json(),
      );

      const columns = searchParams.get("select");
      const query = new StrictTableQuery(table, history ?? []);

      if (columns !== null) {
        query.select(columns);
      }

      applyReadFilters(query, searchParams);

      const { error, data } =
        new Headers(init?.headers).get("accept") ===
        "application/vnd.pgrst.object+json"
          ? await query.single()
          : await query;

      return Response.json(error ?? data, { status: error ? 400 : 200 });
    }

    if (pathname.includes("/rpc/") && rpc) {
      return await rpc(
        table,
        z
          .record(z.string(), z.json())
          .parse(await new Request(input, init).json()),
      );
    }

    if (init?.method !== "GET" || !tables[table]) {
      throw new Error(`Unexpected read ${table}`);
    }

    const columns = z.string().parse(searchParams.get("select"));
    onSelect?.(table, columns);
    const query = new StrictTableQuery(table, tables[table]).select(columns);
    applyReadFilters(query, searchParams);

    const single =
      new Headers(init.headers).get("accept") ===
      "application/vnd.pgrst.object+json";

    const { error, data } = single ? await query.single() : await query;

    return Response.json(error ?? data, { status: error ? 400 : 200 });
  };
}

function fund(row: Row) {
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

function donation(row: {
  fund_id: string;
  tenant_id?: string;
  donor_id?: string;
  amount?: number;
}) {
  donationSeq += 1;

  return {
    id: `dddddddd-0000-4000-8000-${String(donationSeq).padStart(12, "0")}`,
    tenant_id: TENANT,
    donor_id: "donor-1",
    missionary_id: null,
    amount: 10_000,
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

export const LEGACY_SPLIT = donation({
  fund_id: ORG_GENERAL,
  donor_id: "donor-1",
});

export const LEGACY_MOVED = donation({
  fund_id: MISSIONARY_FUND,
  donor_id: "donor-2",
});

export const LEGACY_FEE = donation({ fund_id: FEE_COVER, amount: 500 });

export const LEGACY_CLOSED = donation({
  fund_id: ORG_CLOSED,
  amount: 2000,
  donor_id: "donor-3",
});

export const OTHER_TENANT_GIFT = donation({
  tenant_id: OTHER_TENANT,
  fund_id: OTHER_ORG_FUND,
  amount: 99_900,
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

function line(row: Row) {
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

export const POSTED_ORG_GIFT = "eeeeeeee-0000-4000-8000-000000000001";
export const POSTED_ZEROED = "eeeeeeee-0000-4000-8000-000000000002";
export const POSTED_USD_MERCY = "eeeeeeee-0000-4000-8000-000000000003";

export const POSTED_LINES: Row[] = [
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
    effective_amount_cents: 77_700,
  }),
];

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

export const POSTED_DONATION_IDS = {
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

export function givingTables() {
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
