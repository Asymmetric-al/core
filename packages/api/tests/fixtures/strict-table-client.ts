/**
 * Strict flat-row Supabase reads for both test trees (a `packages/api` test
 * cannot import root `tests/fixtures`: TS6059). Rows hold only the selected
 * columns (an unseeded one is null), and a NULL cell never matches `eq`, `neq`
 * or `in`. Throws, naming the syntax, on an unknown table, an embed, alias,
 * cast or JSON path, select options but count exact (with optional head), a dotted column (embed),
 * null given to `eq`, `neq` or `in` (use `is`) and `is` with anything but
 * null, true or false. `gt`, `gte`, `lt` and `lte` compare a number, a date or
 * an instant with an offset with a cell of the same kind, and refuse anything
 * else. Embeds and `or()` belong to query-shape tests and the real stack.
 * Missing methods (`or`) are TypeErrors.
 */
type Row = Record<string, unknown>;

type Failure = { code?: string; message: string };

type Result = { data: unknown; error: Failure | null; count?: number };

type Sort = { column: string; ascending: boolean; nullsFirst: boolean };

type OrderOptions = { ascending?: boolean; nullsFirst?: boolean };

const NOT_ONE_ROW = { code: "PGRST116", message: "not exactly one row" };

const ELSEWHERE =
  "is not modelled: assert the query shape or use the real stack";

function refuse(table: string, what: string): never {
  throw new Error(`strict table fake: ${what} on "${table}" ${ELSEWHERE}`);
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

const INSTANT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function microseconds(fraction = "0") {
  const value = Number(fraction) * 1_000_000;
  const lower = Math.floor(value);

  return value - lower === 0.5 && lower % 2 === 0 ? lower : Math.round(value);
}

function rank(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return { kind: "number", at: value };
  }

  if (typeof value !== "string") {
    return null;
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

const compareValues = (a: unknown, b: unknown) =>
  typeof a === "number" && typeof b === "number"
    ? a - b
    : String(a).localeCompare(String(b));

export class StrictTableQuery implements PromiseLike<Result> {
  private readonly filters: Array<(row: Row) => boolean> = [];
  private readonly sorts: Sort[] = [];
  private bounds: [number, number] = [0, Infinity];
  private max = Infinity;
  private mode: "many" | "single" | "maybe" = "many";
  private columns: string[] | null = null;
  private counted = false;
  private headOnly = false;

  constructor(
    private readonly table: string,
    private readonly rows: readonly Row[],
    private readonly options: { cap?: number | null; failure?: Failure } = {},
  ) {}

  private column(method: string, column: string) {
    if (/\.|->/.test(column)) {
      refuse(this.table, `${method}("${column}")`);
    }

    return column;
  }
  private where(method: string, column: string, keep: (v: unknown) => boolean) {
    const key = this.column(method, column);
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

    const limit = rank(
      typeof value === "string" && DECIMAL.test(value.trim())
        ? Number(value)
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

      return keep(at.at < limit.at ? -1 : at.at > limit.at ? 1 : 0);
    });
  }

  select(columns = "*", options?: Record<string, unknown>) {
    if (options) {
      const allowedKeys = Object.keys(options).every(
        (key) => key === "count" || key === "head",
      );

      const exactCount = options.count === "exact";

      const validHead =
        options.head === undefined || typeof options.head === "boolean";

      if (!allowedKeys || !exactCount || !validHead) {
        refuse(this.table, `select(…, ${JSON.stringify(options)})`);
      }

      this.counted = true;
      this.headOnly = options.head === true;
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
    if (value !== null && typeof value !== "boolean") {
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

  private result(): Result {
    if (this.options.failure) {
      return { data: null, error: this.options.failure };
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

  then<A = Result, B = never>(
    resolve?: ((value: Result) => A | PromiseLike<A>) | null,
    reject?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return Promise.resolve(this.result()).then(resolve, reject);
  }
}

/** `cap` cuts every response; a table in `failures` answers with its error. */
export function strictTableClient(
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
