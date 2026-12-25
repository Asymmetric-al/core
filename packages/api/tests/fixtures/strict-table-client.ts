/**
 * Strict flat-row Supabase reads for both test trees (a `packages/api` test
 * cannot import root `tests/fixtures`: TS6059). Rows hold only the selected
 * columns (an unseeded one is null), and a NULL cell never matches `eq`, `neq`
 * or `in`. Throws, naming the syntax, on an unknown table, an embed, alias,
 * cast or JSON path, select options but count exact (with optional head), a dotted column (embed),
 * null given to `eq`, `neq` or `in` (use `is`) and `is` with anything but
 * null, true or false. `gt`, `gte`, `lt` and `lte` compare a number, a date, an
 * instant with an offset or a lowercase UUID (by its bytes, as Postgres does)
 * with a cell of the same kind, and refuse anything else. With `functionCall`, a sort by a column neither selected nor filtered
 * answers 42703, as PostgREST v16.4 does. Embeds and `or()` belong to query-shape tests and the real stack.
 * Missing methods (`or`) are TypeErrors.
 */
import { z } from "zod";

import { SupabaseQuery } from "./supabase-query";

import type { Json } from "@asym/database/types";

type Failure = { code?: string; message: string };

type Result = { data: unknown; error: Failure | null; count?: number };

type Sort = { column: string; ascending: boolean; nullsFirst: boolean };

type QueryOptions = {
  cap?: number | null;
  failure?: Failure;
  functionCall?: boolean;
};

type OrderOptions = { ascending?: boolean; nullsFirst?: boolean };

type SelectOptions = { readonly [option: string]: Json | undefined };

const finiteNumber = z.number();

const text = z.string();

const nullOrBoolean = z.union([z.null(), z.boolean()]);

const exactCount = z.strictObject({
  count: z.literal("exact"),
  head: z.boolean().optional(),
});

const NOT_ONE_ROW = { code: "PGRST116", message: "not exactly one row" };

const ELSEWHERE =
  "is not modelled: assert the query shape or use the real stack";

function refuse(table: string, what: string): never {
  throw new Error(`strict table fake: ${what} on "${table}" ${ELSEWHERE}`);
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

const INSTANT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;

const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function microseconds(fraction = "0") {
  const value = Number(fraction) * 1_000_000;
  const lower = Math.floor(value);

  return value - lower === 0.5 && lower % 2 === 0 ? lower : Math.round(value);
}

function rank(cell: unknown) {
  const number = finiteNumber.safeParse(cell);

  if (number.success) {
    return { kind: "number", at: number.data };
  }

  const written = text.safeParse(cell);

  if (!written.success) {
    return null;
  }

  const value = written.data;

  if (UUID.test(value)) {
    return { kind: "uuid", at: BigInt(`0x${value.replaceAll("-", "")}`) };
  }

  const instant = INSTANT.exec(value);

  if (!instant && !DATE.test(value)) {
    return null;
  }

  const day = value.slice(0, 10);
  const midnight = Date.parse(day);

  if (
    !Number.isFinite(midnight) ||
    new Date(midnight).toISOString().slice(0, 10) !== day
  ) {
    return null;
  }

  if (!instant) {
    return { kind: "date", at: midnight };
  }

  const milliseconds = Date.parse(value);

  if (!Number.isFinite(milliseconds)) {
    return null;
  }

  const seconds = BigInt(Math.floor(milliseconds / 1000));

  return {
    kind: "instant",
    at: seconds * 1_000_000n + BigInt(microseconds(instant[1])),
  };
}

function compareValues(a: unknown, b: unknown) {
  const left = finiteNumber.safeParse(a);
  const right = finiteNumber.safeParse(b);

  return left.success && right.success
    ? left.data - right.data
    : String(a).localeCompare(String(b));
}

function orderOf(left: number | bigint, right: number | bigint) {
  if (left < right) {
    return -1;
  }

  return left > right ? 1 : 0;
}

type StrictTableCell = Json | undefined;

type StrictTableRow = Readonly<Record<string, StrictTableCell>>;

export class StrictTableQuery<
  Row extends Record<string, unknown> = StrictTableRow,
> extends SupabaseQuery<Result> {
  private readonly table: string;
  private readonly rows: readonly Row[];
  private readonly options: QueryOptions;
  private readonly filters: ((row: Row) => boolean)[] = [];
  private readonly filtered = new Set<string>();
  private readonly sorts: Sort[] = [];
  private bounds: [number, number] = [0, Infinity];
  private max = Infinity;
  private mode: "many" | "single" | "maybe" = "many";
  private columns: string[] | null = null;
  private counted = false;
  private headOnly = false;

  constructor(table: string, rows: readonly Row[], options: QueryOptions = {}) {
    super();
    this.table = table;
    this.rows = rows;
    this.options = options;
  }

  private column(method: string, column: string) {
    if (/\.|->/.test(column)) {
      refuse(this.table, `${method}("${column}")`);
    }

    return column;
  }
  private where(method: string, column: string, keep: (v: unknown) => boolean) {
    const key = this.column(method, column);
    this.filtered.add(key);
    this.filters.push((row) => keep(row[key] ?? null));

    return this;
  }
  private compare(
    method: string,
    column: string,
    value: unknown,
    keep: (v: unknown) => boolean,
  ) {
    if ([value].flat().includes(null)) {
      refuse(this.table, `${method}("${column}", ${JSON.stringify(value)})`);
    }

    return this.where(method, column, (cell) => cell !== null && keep(cell));
  }

  private bound(
    method: string,
    column: string,
    value: unknown,
    keep: (order: number) => boolean,
  ) {
    const what = `${method}("${column}", ${JSON.stringify(value)})`;

    const written = text.safeParse(value);

    const limit = rank(
      written.success && DECIMAL.test(written.data.trim())
        ? Number(written.data)
        : value,
    );

    if (!limit) {
      refuse(this.table, what);
    }

    return this.where(method, column, (cell) => {
      if (cell === null) {
        return false;
      }

      const at = rank(cell);

      if (!at || at.kind !== limit.kind) {
        refuse(this.table, what);
      }

      return keep(orderOf(at.at, limit.at));
    });
  }

  select(columns = "*", options?: SelectOptions) {
    if (options) {
      const counting = exactCount.safeParse(options);

      if (!counting.success) {
        refuse(this.table, `select(…, ${JSON.stringify(options)})`);
      }

      this.counted = true;
      this.headOnly = counting.data.head === true;
    } else {
      this.counted = false;
      this.headOnly = false;
    }

    const parts = columns.split(/,(?![^(]*\))/).map((name) => name.trim());

    for (const part of parts) {
      if (/[().!:]|->/.test(part)) {
        refuse(this.table, `select "${part}"`);
      }
    }

    this.columns = parts.includes("*") ? null : parts.filter(Boolean);

    return this;
  }
  eq(column: string, value: unknown) {
    return this.compare("eq", column, value, (cell) => cell === value);
  }
  neq(column: string, value: unknown) {
    return this.compare("neq", column, value, (cell) => cell !== value);
  }
  in(column: string, values: readonly unknown[]) {
    return this.compare("in", column, values, (cell) => values.includes(cell));
  }
  gt(column: string, value: unknown) {
    return this.bound("gt", column, value, (order) => order > 0);
  }
  gte(column: string, value: unknown) {
    return this.bound("gte", column, value, (order) => order >= 0);
  }
  lt(column: string, value: unknown) {
    return this.bound("lt", column, value, (order) => order < 0);
  }
  lte(column: string, value: unknown) {
    return this.bound("lte", column, value, (order) => order <= 0);
  }
  is(column: string, value: unknown) {
    if (!nullOrBoolean.safeParse(value).success) {
      refuse(this.table, `is("${column}", ${JSON.stringify(value)})`);
    }

    return this.where("is", column, (cell) => cell === value);
  }
  not(column: string, operator: string, value: unknown) {
    if (operator !== "is" || value !== null) {
      refuse(this.table, `not("${column}", "${operator}", …)`);
    }

    return this.where("not", column, (cell) => cell !== null);
  }
  order(column: string, options: OrderOptions = {}) {
    const key = this.column("order", column);
    const ascending = options.ascending ?? true;
    const nullsFirst = options.nullsFirst ?? !ascending;
    this.sorts.push({ column: key, ascending, nullsFirst });

    return this;
  }
  range(from: number, to: number) {
    this.bounds = [from, to + 1];

    return this;
  }
  limit(count: number) {
    this.max = count;

    return this;
  }
  single() {
    this.mode = "single";

    return this;
  }
  maybeSingle() {
    this.mode = "maybe";

    return this;
  }

  private compareRows(a: Row, b: Row) {
    for (const { column, ascending, nullsFirst } of this.sorts) {
      const left = a[column] ?? null;
      const right = b[column] ?? null;

      if (left === right) {
        continue;
      }

      if (left === null || right === null) {
        return (left === null) === nullsFirst ? -1 : 1;
      }

      const order = compareValues(left, right) * (ascending ? 1 : -1);

      if (order !== 0) {
        return order;
      }
    }

    return 0;
  }

  protected async result(): Promise<Result> {
    if (this.options.failure) {
      return { data: null, error: this.options.failure };
    }

    const missing = this.options.functionCall
      ? this.sorts.find(
          ({ column }) =>
            this.columns &&
            !this.columns.includes(column) &&
            !this.filtered.has(column),
        )
      : undefined;

    if (missing) {
      return {
        data: null,
        error: {
          code: "42703",
          message: `column ${this.table}.${missing.column} does not exist`,
        },
      };
    }

    const matching = this.rows.filter((row) =>
      this.filters.every((keep) => keep(row)),
    );

    const rows = matching
      .sort((a, b) => this.compareRows(a, b))
      .slice(...this.bounds)
      .slice(0, Math.min(this.max, this.options.cap ?? Infinity))
      .map((row) =>
        this.columns
          ? Object.fromEntries(this.columns.map((c) => [c, row[c] ?? null]))
          : row,
      );

    if (this.mode === "many") {
      return this.counted
        ? {
            data: this.headOnly ? null : rows,
            error: null,
            count: matching.length,
          }
        : { data: rows, error: null };
    }

    if (rows.length === 1) {
      return { data: rows[0], error: null };
    }

    if (this.mode === "maybe" && !rows.length) {
      return { data: null, error: null };
    }

    return { data: null, error: NOT_ONE_ROW };
  }
}

/** `cap` cuts every response; a table in `failures` answers with its error. */
export function strictTableClient<Row extends Record<string, unknown>>(
  tables: Record<string, readonly Row[]>,
  options: { cap?: number | null; failures?: Record<string, Failure> } = {},
) {
  const calls: string[] = [];

  return {
    calls,
    from(table: string) {
      calls.push(`from:${table}`);
      const failure = options.failures?.[table];

      if (!tables[table] && !failure) {
        throw new Error(`strict table fake: unknown table "${table}"; seed it`);
      }

      const query = { cap: options.cap ?? null, ...(failure && { failure }) };

      return new StrictTableQuery(table, tables[table] ?? [], query);
    },
  };
}
