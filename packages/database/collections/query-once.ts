import { queryOnce as supabaseQueryOnce } from "@supabase-labs/tanstack-db";
import { Query } from "@tanstack/db";

import type { createClient } from "../supabase/server";
import type { Database } from "../types";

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
  return (COLLECTION_TABLES as readonly string[]).includes(value);
}

type QueryOnceCallback = Parameters<typeof supabaseQueryOnce>[0];

type QueryOnceSupabaseClient = Parameters<typeof supabaseQueryOnce>[1];

type InternalQueryBuilder = ReturnType<QueryOnceCallback> & {
  _getQuery(): QueryIr;
};

interface QueryRefExpression {
  type: "ref";
  path: string[];
}

interface QueryValueExpression {
  type: "val";
  value: unknown;
}

interface QueryFunctionExpression {
  type: "func";
  name: string;
  args: QueryExpression[];
}

type QueryExpression =
  | QueryFunctionExpression
  | QueryRefExpression
  | QueryValueExpression
  | { type: string; [key: string]: unknown };

type SimpleFilterOperator =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "isNull"
  | "in"
  | "inArray";

interface QueryIr {
  from:
    | {
        type: "collectionRef";
        collection: { id: string };
      }
    | { type: string };
  where?: QueryExpression[];
  orderBy?: {
    expression: QueryExpression;
    compareOptions: { direction: "asc" | "desc" };
  }[];
  select?: Record<string, QueryExpression>;
  fnSelect?: unknown;
  fnWhere?: unknown;
  fnHaving?: unknown;
  join?: unknown[];
  groupBy?: unknown[];
  having?: unknown[];
  distinct?: boolean;
  limit?: number;
  offset?: number;
  singleResult?: boolean;
}

interface SupabaseReadResult {
  data: unknown[] | null;
  error: unknown;
}

interface SupabaseReadQuery extends PromiseLike<SupabaseReadResult> {
  eq(column: string, value: NonNullable<unknown>): SupabaseReadQuery;
  neq(column: string, value: unknown): SupabaseReadQuery;
  gt(column: string, value: unknown): SupabaseReadQuery;
  gte(column: string, value: unknown): SupabaseReadQuery;
  lt(column: string, value: unknown): SupabaseReadQuery;
  lte(column: string, value: unknown): SupabaseReadQuery;
  is(column: string, value: null): SupabaseReadQuery;
  in(column: string, value: readonly unknown[]): SupabaseReadQuery;
  order(column: string, options: { ascending: boolean }): SupabaseReadQuery;
  limit(value: number): SupabaseReadQuery;
  range(from: number, to: number): SupabaseReadQuery;
}

function getSourceTableName(query: QueryIr): string {
  const source = query.from as {
    type: string;
    collection?: { id: string };
  };

  if (source.type !== "collectionRef" || !source.collection) {
    throw new Error("queryOnce only supports collection-backed source tables.");
  }

  return source.collection.id;
}

function getQuery(callback: QueryOnceCallback): QueryIr {
  return (callback(new Query()) as InternalQueryBuilder)._getQuery();
}

function getColumnName(expression: unknown): string {
  if (!isColumnRefExpression(expression)) {
    throw new Error("queryOnce filters must use table column references.");
  }

  return getResolvedColumnName(expression);
}

function getValue(expression: unknown): unknown {
  if (
    typeof expression !== "object" ||
    expression === null ||
    !("type" in expression) ||
    expression.type !== "val" ||
    !("value" in expression)
  ) {
    throw new Error("queryOnce filters must compare against literal values.");
  }

  return expression.value;
}

function isColumnRefExpression(
  expression: unknown,
): expression is QueryRefExpression {
  return (
    typeof expression === "object" &&
    expression !== null &&
    "type" in expression &&
    expression.type === "ref" &&
    "path" in expression &&
    Array.isArray(expression.path)
  );
}

function getResolvedColumnName(expression: QueryRefExpression): string {
  return expression.path.slice(1).join(".");
}

function isSupportedColumnRefExpression(
  expression: unknown,
): expression is QueryRefExpression {
  if (!isColumnRefExpression(expression)) {
    return false;
  }

  const columnSegment = expression.path[1];

  return (
    typeof columnSegment === "string" &&
    columnSegment.length > 0 &&
    !columnSegment.startsWith("$")
  );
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
  expression: QueryExpression,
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

function canApplyWhere(expression: QueryExpression): boolean {
  if (!isFunctionExpression(expression)) {
    return false;
  }

  if (expression.name === "and") {
    return expression.args.every(canApplyWhere);
  }

  if (!isSimpleFilterOperator(expression.name)) {
    return false;
  }

  const [columnRef, literalValue] = expression.args;

  if (!isSupportedColumnRefExpression(columnRef)) {
    return false;
  }

  if (expression.name === "isNull") {
    return expression.args.length === 1;
  }

  if (expression.args.length !== 2) {
    return false;
  }

  if (!isValueExpression(literalValue)) {
    return false;
  }

  if (expression.name === "in" || expression.name === "inArray") {
    return Array.isArray(literalValue.value);
  }

  return true;
}

function applyWhere(
  query: SupabaseReadQuery,
  expression: QueryExpression,
): SupabaseReadQuery {
  if (
    typeof expression !== "object" ||
    expression === null ||
    !("type" in expression) ||
    expression.type !== "func" ||
    !("name" in expression) ||
    !("args" in expression) ||
    !Array.isArray(expression.args)
  ) {
    throw new Error("queryOnce only supports simple function filters.");
  }

  if (expression.name === "and") {
    return expression.args.reduce(
      (currentQuery: SupabaseReadQuery, childExpression: QueryExpression) =>
        applyWhere(currentQuery, childExpression),
      query,
    );
  }

  const [columnRef, literalValue] = expression.args;
  const columnName = getColumnName(columnRef);

  if (expression.name === "isNull") {
    return query.is(columnName, null);
  }

  const value = getValue(literalValue);

  switch (expression.name) {
    case "eq": {
      if (value === null) {
        return query.is(columnName, null);
      }

      if (value === undefined) {
        throw new Error("queryOnce eq filter requires a defined value.");
      }

      return query.eq(columnName, value);
    }

    case "neq": {
      return query.neq(columnName, value);
    }

    case "gt": {
      return query.gt(columnName, value);
    }

    case "gte": {
      return query.gte(columnName, value);
    }

    case "lt": {
      return query.lt(columnName, value);
    }

    case "lte": {
      return query.lte(columnName, value);
    }

    case "in": {
      return query.in(columnName, value as readonly unknown[]);
    }

    case "inArray": {
      return query.in(columnName, value as readonly unknown[]);
    }

    default: {
      throw new Error(
        `queryOnce does not support filter operator "${String(expression.name)}".`,
      );
    }
  }
}

function hasServerOnlyFeatures(query: QueryIr): boolean {
  return Boolean(
    query.fnSelect !== undefined ||
    query.fnWhere !== undefined ||
    query.fnHaving !== undefined ||
    query.groupBy?.length ||
    query.having?.length ||
    Object.values(query.select ?? {}).some(
      (value) =>
        typeof value === "object" &&
        value !== null &&
        "type" in value &&
        value.type === "agg",
    ),
  );
}

function isSimpleSupabaseRead(query: QueryIr): boolean {
  const orderBy = query.orderBy ?? [];
  const hasOrderBy = orderBy.length > 0;
  const hasOffset = query.offset !== undefined;

  return Boolean(
    isNonAggregateCollectionReadShape(query) &&
    isSupportedCollectionTable(getSourceTableName(query)) &&
    orderBy.every((order) =>
      isSupportedColumnRefExpression(order.expression),
    ) &&
    (!hasOffset || (query.limit !== undefined && hasOrderBy)),
  );
}

function isNonAggregateCollectionReadShape(query: QueryIr): boolean {
  return Boolean(
    query.from.type === "collectionRef" &&
    query.select === undefined &&
    (query.where ?? []).every(canApplyWhere) &&
    !query.join?.length &&
    !query.distinct &&
    !hasServerOnlyFeatures(query),
  );
}

function hasUnsupportedOrderBy(query: QueryIr): boolean {
  return (query.orderBy ?? []).some(
    (order) => !isSupportedColumnRefExpression(order.expression),
  );
}

async function runSimpleCollectionQuery(
  initialQuery: SupabaseReadQuery,
  query: QueryIr,
): Promise<SupabaseReadResult> {
  let supabaseQuery = initialQuery;

  for (const whereExpression of query.where ?? []) {
    supabaseQuery = applyWhere(supabaseQuery, whereExpression);
  }

  for (const order of query.orderBy ?? []) {
    const columnName = getColumnName(order.expression);
    supabaseQuery = supabaseQuery.order(columnName, {
      ascending: order.compareOptions.direction === "asc",
    });
  }

  if (query.limit !== undefined) {
    supabaseQuery = supabaseQuery.limit(query.limit);
  } else if (query.singleResult) {
    supabaseQuery = supabaseQuery.limit(1);
  }

  if (query.offset !== undefined && query.limit !== undefined) {
    const end = query.offset + query.limit - 1;
    supabaseQuery = supabaseQuery.range(query.offset, end);
  }

  return await supabaseQuery;
}

function selectCollectionRows(
  supabase: ServerSupabaseClient,
  tableName: CollectionTableName,
  query: QueryIr,
): Promise<SupabaseReadResult> {
  switch (tableName) {
    case "post_comments": {
      return runSimpleCollectionQuery(
        supabase.from("post_comments").select("*"),
        query,
      );
    }

    case "donor_feed_preferences": {
      return runSimpleCollectionQuery(
        supabase.from("donor_feed_preferences").select("*"),
        query,
      );
    }

    case "follower_requests": {
      return runSimpleCollectionQuery(
        supabase.from("follower_requests").select("*"),
        query,
      );
    }

    case "missionary_tasks": {
      return runSimpleCollectionQuery(
        supabase.from("missionary_tasks").select("*"),
        query,
      );
    }

    case "pdf_templates": {
      return runSimpleCollectionQuery(
        supabase.from("pdf_templates").select("*"),
        query,
      );
    }

    case "posts": {
      return runSimpleCollectionQuery(
        supabase.from("posts").select("*"),
        query,
      );
    }

    case "tenants": {
      return runSimpleCollectionQuery(
        supabase.from("tenants").select("*"),
        query,
      );
    }
  }
}

async function executeSimpleSupabaseRead<TCallback extends QueryOnceCallback>(
  query: QueryIr,
  supabase: ServerSupabaseClient,
): Promise<Awaited<ReturnType<typeof supabaseQueryOnce<TCallback>>>> {
  const tableName = getSourceTableName(query);

  if (!isSupportedCollectionTable(tableName)) {
    throw new Error(`queryOnce does not support table "${tableName}".`);
  }

  const { data, error } = await selectCollectionRows(
    supabase,
    tableName,
    query,
  );

  if (error) {
    throw error;
  }

  if (query.singleResult) {
    return data?.[0] as Awaited<
      ReturnType<typeof supabaseQueryOnce<TCallback>>
    >;
  }

  return (data ?? []) as Awaited<
    ReturnType<typeof supabaseQueryOnce<TCallback>>
  >;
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
>(
  callback: TCallback,
  supabase: Awaited<ReturnType<typeof createClient>>,
): Promise<Awaited<ReturnType<typeof supabaseQueryOnce<TCallback>>>> {
  const client = supabase;
  const query = getQuery(callback);

  if (
    isNonAggregateCollectionReadShape(query) &&
    hasUnsupportedOrderBy(query)
  ) {
    throw new Error(
      "queryOnce orderBy must use physical table column references.",
    );
  }

  if (!isSimpleSupabaseRead(query)) {
    return await (supabaseQueryOnce(
      callback,
      client as QueryOnceSupabaseClient,
    ) as Promise<Awaited<ReturnType<typeof supabaseQueryOnce<TCallback>>>>);
  }

  return await executeSimpleSupabaseRead<TCallback>(query, client);
}
