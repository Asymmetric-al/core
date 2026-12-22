import type { PostgrestError } from "@supabase/supabase-js";
import { queryOnce as supabaseQueryOnce } from "@supabase-labs/tanstack-db";
import { Query } from "@tanstack/db";
import type { ExtractContext, InferResultType } from "@tanstack/db";

import type { createClient } from "../supabase/server";
import type { Database, Tables } from "../types";

type ServerSupabaseClient = Awaited<ReturnType<typeof createClient>>;

const COLLECTION_TABLES = [
  "post_comments",
  "donor_feed_preferences",
  "follower_requests",
  "missionary_tasks",
  "pdf_templates",
  "posts",
  "tenants",
] as const satisfies readonly (keyof Database["public"]["Tables"])[];

type CollectionTableName = (typeof COLLECTION_TABLES)[number];

export function isSupportedCollectionTable(
  value: string,
): value is CollectionTableName {
  const tables: readonly string[] = COLLECTION_TABLES;

  return tables.includes(value);
}

type QueryOnceCallback = Parameters<typeof supabaseQueryOnce>[0];

type QueryOnceResult<TCallback extends QueryOnceCallback> = InferResultType<
  ExtractContext<ReturnType<TCallback>>
>;

type ResultCardinality<TResult> = TResult extends readonly unknown[]
  ? "many"
  : "one";

interface CollectionReadBinding<
  TCallback extends QueryOnceCallback,
  TTable extends CollectionTableName,
  TCardinality extends ResultCardinality<QueryOnceResult<TCallback>>,
> {
  callback: TCallback;
  table: TTable;
  cardinality: TCardinality;
}

interface DirectReadResults<TTable extends CollectionTableName> {
  one: Partial<Tables<TTable>> | undefined;
  many: Partial<Tables<TTable>>[];
}

interface QueryOrderBy {
  expression: unknown;
  compareOptions: { direction: "asc" | "desc" };
}

interface QueryIr {
  from: { type: string; collection?: { id: string } };
  where?: readonly unknown[];
  orderBy?: readonly QueryOrderBy[];
  select?: unknown;
  fnSelect?: unknown;
  fnWhere?: unknown;
  fnHaving?: unknown;
  join?: readonly unknown[];
  groupBy?: readonly unknown[];
  having?: readonly unknown[];
  distinct?: boolean;
  limit?: number;
  offset?: number;
  singleResult?: boolean;
}

interface InternalQueryBuilder {
  _getQuery: () => QueryIr;
}

interface QueryRefExpression {
  type: "ref";
  path: readonly string[];
}

interface QueryValueExpression {
  type: "val";
  value: unknown;
}

interface QueryFunctionExpression {
  type: "func";
  name: string;
  args: readonly unknown[];
}

type FilterScalar = string | number | bigint | boolean | Date;

type FilterValue = FilterScalar | null | undefined;

type FilterListItem = FilterScalar | null;

type ComparisonOperator = "eq" | "neq" | "gt" | "gte" | "lt" | "lte";

type SimpleFilterOperator = ComparisonOperator | "isNull" | "in" | "inArray";

interface ComparisonFilter {
  kind: "comparison";
  operator: ComparisonOperator;
  column: string;
  value: FilterValue;
}

interface ListFilter {
  kind: "list";
  column: string;
  values: readonly FilterListItem[];
}

interface NullFilter {
  kind: "null";
  column: string;
}

interface ConjunctionFilter {
  kind: "and";
  filters: readonly CollectionFilter[];
}

type CollectionFilter =
  | ComparisonFilter
  | ConjunctionFilter
  | ListFilter
  | NullFilter;

interface CollectionOrder {
  column: string;
  ascending: boolean;
}

interface CollectionReadPlan {
  table: CollectionTableName;
  filters: readonly CollectionFilter[];
  orders: readonly CollectionOrder[];
  limit: number | undefined;
  offset: number | undefined;
  singleResult: boolean;
}

interface SupabaseReadResponse<TRow> {
  data: TRow[] | null;
  error: PostgrestError | null;
}

interface SupabaseReadQuery<TRow> extends PromiseLike<
  SupabaseReadResponse<TRow>
> {
  eq: (column: string, value: FilterScalar) => SupabaseReadQuery<TRow>;
  neq: (column: string, value: FilterValue) => SupabaseReadQuery<TRow>;
  gt: (column: string, value: FilterValue) => SupabaseReadQuery<TRow>;
  gte: (column: string, value: FilterValue) => SupabaseReadQuery<TRow>;
  lt: (column: string, value: FilterValue) => SupabaseReadQuery<TRow>;
  lte: (column: string, value: FilterValue) => SupabaseReadQuery<TRow>;
  is: (column: string, value: null) => SupabaseReadQuery<TRow>;
  in: (
    column: string,
    values: readonly FilterListItem[],
  ) => SupabaseReadQuery<TRow>;
  order: (
    column: string,
    options: { ascending: boolean },
  ) => SupabaseReadQuery<TRow>;
  limit: (count: number) => SupabaseReadQuery<TRow>;
  range: (from: number, to: number) => SupabaseReadQuery<TRow>;
}

type CollectionReaders = {
  [TTable in CollectionTableName]: (
    supabase: ServerSupabaseClient,
  ) => SupabaseReadQuery<Tables<TTable>>;
};

const collectionReaders: CollectionReaders = {
  post_comments: (supabase) => supabase.from("post_comments").select("*"),
  donor_feed_preferences: (supabase) =>
    supabase.from("donor_feed_preferences").select("*"),
  follower_requests: (supabase) =>
    supabase.from("follower_requests").select("*"),
  missionary_tasks: (supabase) => supabase.from("missionary_tasks").select("*"),
  pdf_templates: (supabase) => supabase.from("pdf_templates").select("*"),
  posts: (supabase) => supabase.from("posts").select("*"),
  tenants: (supabase) => supabase.from("tenants").select("*"),
};

type ComparisonApplier = <TRow>(
  query: SupabaseReadQuery<TRow>,
  column: string,
  value: FilterValue,
) => SupabaseReadQuery<TRow>;

const comparisonAppliers: Record<ComparisonOperator, ComparisonApplier> = {
  eq: (query, column, value) => {
    if (value === null) {
      return query.is(column, null);
    }

    if (value === undefined) {
      throw new Error("queryOnce eq filter requires a defined value.");
    }

    return query.eq(column, value);
  },
  neq: (query, column, value) => query.neq(column, value),
  gt: (query, column, value) => query.gt(column, value),
  gte: (query, column, value) => query.gte(column, value),
  lt: (query, column, value) => query.lt(column, value),
  lte: (query, column, value) => query.lte(column, value),
};

function isInternalQueryBuilder(
  builder: ReturnType<QueryOnceCallback>,
): builder is ReturnType<QueryOnceCallback> & InternalQueryBuilder {
  return "_getQuery" in builder && typeof builder._getQuery === "function";
}

function readQueryIr(queryBuilder: QueryOnceCallback): QueryIr {
  const builder = queryBuilder(new Query());

  if (!isInternalQueryBuilder(builder)) {
    throw new TypeError("queryOnce requires a TanStack DB query builder.");
  }

  return builder._getQuery();
}

function isPathSegment(segment: unknown): segment is string {
  return typeof segment === "string";
}

function isSupportedColumnRef(
  expression: unknown,
): expression is QueryRefExpression {
  if (
    typeof expression !== "object" ||
    expression === null ||
    !("type" in expression) ||
    expression.type !== "ref" ||
    !("path" in expression) ||
    !Array.isArray(expression.path) ||
    !expression.path.every(isPathSegment)
  ) {
    return false;
  }

  const columnSegment = expression.path[1];

  return (
    typeof columnSegment === "string" &&
    columnSegment.length > 0 &&
    !columnSegment.startsWith("$")
  );
}

function columnNameOf(expression: QueryRefExpression): string {
  return expression.path.slice(1).join(".");
}

function isValueExpression(
  expression: unknown,
): expression is QueryValueExpression {
  return (
    typeof expression === "object" &&
    expression !== null &&
    "type" in expression &&
    expression.type === "val" &&
    "value" in expression
  );
}

function isFunctionExpression(
  expression: unknown,
): expression is QueryFunctionExpression {
  return (
    typeof expression === "object" &&
    expression !== null &&
    "type" in expression &&
    expression.type === "func" &&
    "name" in expression &&
    typeof expression.name === "string" &&
    "args" in expression &&
    Array.isArray(expression.args)
  );
}

function isFilterScalar(value: unknown): value is FilterScalar {
  return (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "boolean" ||
    value instanceof Date
  );
}

function isFilterValue(value: unknown): value is FilterValue {
  return value === null || value === undefined || isFilterScalar(value);
}

function isFilterListItem(value: unknown): value is FilterListItem {
  return value === null || isFilterScalar(value);
}

function isFilterList(value: unknown): value is readonly FilterListItem[] {
  return Array.isArray(value) && value.every(isFilterListItem);
}

function isSimpleFilterOperator(
  operator: string,
): operator is SimpleFilterOperator {
  return [
    "eq",
    "neq",
    "gt",
    "gte",
    "lt",
    "lte",
    "isNull",
    "in",
    "inArray",
  ].includes(operator);
}

function parseSimpleFilter(
  expression: QueryFunctionExpression,
): CollectionFilter | null {
  const operator = expression.name;

  if (!isSimpleFilterOperator(operator)) {
    return null;
  }

  const [columnRef, literal] = expression.args;

  if (!isSupportedColumnRef(columnRef)) {
    return null;
  }

  const column = columnNameOf(columnRef);

  if (operator === "isNull") {
    return expression.args.length === 1 ? { kind: "null", column } : null;
  }

  if (expression.args.length !== 2 || !isValueExpression(literal)) {
    return null;
  }

  if (operator === "in" || operator === "inArray") {
    return isFilterList(literal.value)
      ? { kind: "list", column, values: literal.value }
      : null;
  }

  return isFilterValue(literal.value)
    ? { kind: "comparison", operator, column, value: literal.value }
    : null;
}

function parseFilters(clauses: readonly unknown[]): CollectionFilter[] | null {
  const filters: CollectionFilter[] = [];

  for (const clause of clauses) {
    if (!isFunctionExpression(clause)) {
      return null;
    }

    if (clause.name === "and") {
      const nestedFilters = parseFilters(clause.args);

      if (nestedFilters === null) {
        return null;
      }

      filters.push({ kind: "and", filters: nestedFilters });
      continue;
    }

    const filter = parseSimpleFilter(clause);

    if (filter === null) {
      return null;
    }

    filters.push(filter);
  }

  return filters;
}

function parseOrders(
  orderBy: readonly QueryOrderBy[],
): CollectionOrder[] | null {
  const orders: CollectionOrder[] = [];

  for (const order of orderBy) {
    if (!isSupportedColumnRef(order.expression)) {
      return null;
    }

    orders.push({
      column: columnNameOf(order.expression),
      ascending: order.compareOptions.direction === "asc",
    });
  }

  return orders;
}

function hasServerOnlyFeatures(query: QueryIr): boolean {
  return (
    query.fnSelect !== undefined ||
    query.fnWhere !== undefined ||
    query.fnHaving !== undefined ||
    (query.groupBy?.length ?? 0) > 0 ||
    (query.having?.length ?? 0) > 0
  );
}

function isNonAggregateCollectionRead(query: QueryIr): boolean {
  return (
    query.from.type === "collectionRef" &&
    query.select === undefined &&
    parseFilters(query.where ?? []) !== null &&
    (query.join?.length ?? 0) === 0 &&
    query.distinct !== true &&
    !hasServerOnlyFeatures(query)
  );
}

function hasUnsupportedOrderBy(query: QueryIr): boolean {
  return (query.orderBy ?? []).some(
    (order) => !isSupportedColumnRef(order.expression),
  );
}

function getSourceTableName(query: QueryIr): string {
  const source = query.from;

  if (source.type !== "collectionRef" || !source.collection) {
    throw new Error("queryOnce only supports collection-backed source tables.");
  }

  return source.collection.id;
}

function planCollectionRead(query: QueryIr): CollectionReadPlan | null {
  if (!isNonAggregateCollectionRead(query)) {
    return null;
  }

  const table = getSourceTableName(query);
  const filters = parseFilters(query.where ?? []);
  const orders = parseOrders(query.orderBy ?? []);
  const hasOffset = query.offset !== undefined;

  if (
    !isSupportedCollectionTable(table) ||
    filters === null ||
    orders === null ||
    (hasOffset && (query.limit === undefined || orders.length === 0))
  ) {
    return null;
  }

  return {
    table,
    filters,
    orders,
    limit: query.limit,
    offset: query.offset,
    singleResult: query.singleResult === true,
  };
}

function applyFilter<TRow>(
  query: SupabaseReadQuery<TRow>,
  filter: CollectionFilter,
): SupabaseReadQuery<TRow> {
  if (filter.kind === "and") {
    let filteredQuery = query;

    for (const childFilter of filter.filters) {
      filteredQuery = applyFilter(filteredQuery, childFilter);
    }

    return filteredQuery;
  }

  if (filter.kind === "null") {
    return query.is(filter.column, null);
  }

  if (filter.kind === "list") {
    return query.in(filter.column, filter.values);
  }

  return comparisonAppliers[filter.operator](
    query,
    filter.column,
    filter.value,
  );
}

async function runCollectionRead<TRow>(
  initialQuery: SupabaseReadQuery<TRow>,
  plan: CollectionReadPlan,
): Promise<SupabaseReadResponse<TRow>> {
  let supabaseQuery = initialQuery;

  for (const filter of plan.filters) {
    supabaseQuery = applyFilter(supabaseQuery, filter);
  }

  for (const order of plan.orders) {
    supabaseQuery = supabaseQuery.order(order.column, {
      ascending: order.ascending,
    });
  }

  if (plan.limit !== undefined) {
    supabaseQuery = supabaseQuery.limit(plan.limit);
  } else if (plan.singleResult) {
    supabaseQuery = supabaseQuery.limit(1);
  }

  if (plan.offset !== undefined && plan.limit !== undefined) {
    const end = plan.offset + plan.limit - 1;
    supabaseQuery = supabaseQuery.range(plan.offset, end);
  }

  return await supabaseQuery;
}

async function readCollectionRows<TRow>(
  initialQuery: SupabaseReadQuery<TRow>,
  plan: CollectionReadPlan,
): Promise<TRow[]> {
  const { data, error } = await runCollectionRead(initialQuery, plan);

  if (error !== null) {
    throw error;
  }

  return data ?? [];
}

/**
 * Runs a collection query once on the server, on `supabase`: a session client
 * the caller opened with the request's resolved scope (`createClient` from
 * `@asym/database/supabase/server`), so that the read names its tenant and
 * assignment (plan 5.4; WP2b, AL-2675). There is no default client: an
 * unscoped read on the caller's token returns nothing once the second
 * release of WP2b repoints the database helper.
 */
export async function querySupabaseCollectionOnce<
  TCallback extends QueryOnceCallback,
  TTable extends CollectionTableName,
  TCardinality extends ResultCardinality<QueryOnceResult<TCallback>>,
>(
  binding: CollectionReadBinding<TCallback, TTable, TCardinality>,
  supabase: Awaited<ReturnType<typeof createClient>>,
): Promise<
  DirectReadResults<TTable>[TCardinality] | QueryOnceResult<TCallback>
> {
  const query = readQueryIr(binding.callback);

  if (isNonAggregateCollectionRead(query) && hasUnsupportedOrderBy(query)) {
    throw new Error(
      "queryOnce orderBy must use physical table column references.",
    );
  }

  const plan = planCollectionRead(query);
  const source = query.from;

  const table =
    plan?.table ??
    (source.type === "collectionRef" ? source.collection?.id : undefined);

  if (table !== undefined && table !== binding.table) {
    throw new Error(
      `queryOnce reads ${table}, not the bound table ${binding.table}.`,
    );
  }

  const single = plan?.singleResult ?? query.singleResult === true;

  if (single !== (binding.cardinality === "one")) {
    throw new Error(
      `queryOnce result cardinality does not match the bound ${binding.cardinality} read.`,
    );
  }

  if (plan === null) {
    return await supabaseQueryOnce(binding.callback, supabase);
  }

  const rows = await readCollectionRows(
    collectionReaders[binding.table](supabase),
    plan,
  );

  const results: DirectReadResults<TTable> = { one: rows[0], many: rows };

  return results[binding.cardinality];
}
